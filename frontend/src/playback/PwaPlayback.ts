import { api } from '../api/client'
import type { AudioIntent, PlayerState } from '../api/types'
import type { AudioRunMode } from '../hooks/usePlayer'
import { traceMedia } from '../hooks/mediaDiagnostics'
import { silentWavUrl } from './silentHold'
import * as media from './mediaSession'

type Action = () => Promise<PlayerState>
type Prepared = { id: string; source: string; url: string; abort: AbortController; ready: boolean; bytes: number }

type Snapshot = {
  player: PlayerState | null; loading: boolean; error: string; transportBusy: boolean
  audioIntent: AudioIntent; wantsPlay: boolean; playing: boolean
  currentTime: number; duration: number; volume: number; repeat: boolean
}
const read = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* optional */ } }
const positionKey = (id: string) => `helix.playback.position.${id}`
const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max))
const message = (e: unknown) => e instanceof Error ? e.message : String(e)
const initialVolume = () => { const v = read('helix.volume'); return v !== null && Number.isFinite(Number(v)) ? clamp(Number(v), 1) : 0.85 }
const initial = (): Snapshot => ({ player: null, loading: true, error: '', transportBusy: false,
  audioIntent: { id: 0, action: 'pause' }, wantsPlay: false, playing: false, currentTime: 0, duration: 0,
  volume: initialVolume(), repeat: read('helix.repeatTrack') === '1' })

/** Document-lifetime playback owner. React only subscribes to its snapshots. */
export class PwaPlayback {
  private state = initial()
  private listeners = new Set<() => void>()
  private audio: HTMLAudioElement | null = null
  private holding = false
  private holdTimer?: number
  private holdGeneration = 0
  private lastPositionPublish = 0
  // Android keeps a bounded in-memory current-track buffer and up to two
  // adjacent prepared/retained tracks. No persistent cache or transcoding.
  private bufferUrl = ''
  private waitingSince = 0
  // At most 128 MiB of standby data, plus the current track (64 MiB).
  private readonly cacheLimit = 128 * 1024 * 1024
  private readonly trackLimit = 64 * 1024 * 1024
  private cache = new Map<string, Prepared>()
  private retryAfter = new Map<string, number>()
  private earlyAdvance = false
  private currentBytes = 0
  private currentSource = ''
  private sourceAssignedAt = 0
  private playRequestedAt = 0
  private commandAt = 0
  private timing() {
    const now = performance.now()
    return { id: this.itemId, sourceMs: this.sourceAssignedAt ? Math.round(now - this.sourceAssignedAt) : undefined,
      playMs: this.playRequestedAt ? Math.round(now - this.playRequestedAt) : undefined,
      commandMs: this.commandAt ? Math.round(now - this.commandAt) : undefined, ...this.bufferDetails() }
  }
  private assignSource(audio: HTMLAudioElement, url: string) {
    this.sourceAssignedAt = performance.now(); this.playRequestedAt = 0
    audio.src = url
    this.log('source-assigned', { id: this.itemId, cached: url.startsWith('blob:') })
  }

  private disposePrepared(slot: Prepared) {
    slot.abort.abort()
    if (slot.url) URL.revokeObjectURL(slot.url)
  }
  private evict(id: string) {
    const slot = this.cache.get(id)
    if (slot) { this.cache.delete(id); this.disposePrepared(slot) }
  }
  private clearPrepared() {
    for (const id of this.cache.keys()) this.evict(id)
    this.retryAfter.clear()
  }
  private cacheBytes() { return [...this.cache.values()].reduce((sum, slot) => sum + slot.bytes, 0) }
  private windowItems(state: PlayerState, id: string) {
    const i = state.queue.findIndex(item => item.id === id)
    if (i < 0) return []
    // Immediate successor first, then previous, then two-away neighbors.
    return [state.queue[i+1], state.queue[i-1], state.queue[i+2], state.queue[i-2]].filter(Boolean)
  }
  private pruneCache(state: PlayerState, id: string) {
    const items = this.windowItems(state, id)
    for (const [key, slot] of this.cache) {
      // Let an in-flight fetch for the now-selected direct stream finish; it
      // becomes reusable for a subsequent visit, never replaces live audio.
      const item = key === id ? state.now_playing : items.find(item => item.id === key)
      if (!item || (item.source || '') !== slot.source) this.evict(key)
    }
    for (const key of this.retryAfter.keys()) if (!items.some(item => item.id === key) && key !== id) this.retryAfter.delete(key)
    while (this.cacheBytes() > this.cacheLimit) {
      const victim = [...items].reverse().find(item => this.cache.has(item.id))?.id || this.cache.keys().next().value
      if (!victim) break
      this.evict(victim)
    }
  }
  private suspendPrefetch(reason: string) {
    for (const [id, slot] of this.cache) {
      if (slot.ready) continue
      this.evict(id)
      this.log('prepare-suspended', { id, reason })
    }
  }
  private prepareNext() {
    if (!/Android/i.test(navigator.userAgent) || !this.active || !this.server || !this.itemId) return
    this.pruneCache(this.server, this.itemId)
    const audio = this.audio
    if (this.state.repeat || !this.state.wantsPlay || !this.state.playing || this.pending || this.holding || this.starting || this.waitingSince || !audio || audio.paused || audio.ended || audio.seeking || [...this.cache.values()].some(s => !s.ready)) return
    // Only use spare bandwidth. A short remaining track can be fully buffered.
    const remaining = Number.isFinite(audio.duration) ? Math.max(0, audio.duration - audio.currentTime) : 12
    if (!this.bufferUrl && (audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA || this.bufferDetails().bufferedAhead < Math.min(12, remaining))) return
    const next = this.windowItems(this.server, this.itemId).find(item =>
      (item.source === 'subsonic' || item.is_final === true) && !this.cache.has(item.id) && (this.retryAfter.get(item.id) || 0) <= Date.now())
    if (!next) return
    const limit = Math.min(this.trackLimit, this.cacheLimit - this.cacheBytes())
    if (limit < 1024 * 1024) return
    const slot: Prepared = { id: next.id, source: next.source || '', url: '', abort: new AbortController(), ready: false, bytes: 0 }
    this.cache.set(slot.id, slot)
    const current = () => this.active && this.cache.get(slot.id) === slot && !slot.abort.signal.aborted
    const failed = () => { if (current()) { this.retryAfter.set(slot.id, Date.now()+15000); this.evict(slot.id); this.log('prepare-failed', { id: slot.id }) } }
    const started = performance.now()
    this.log('prepare-start', { id: slot.id, source: slot.source })
    void (async () => {
      const timeout = window.setTimeout(failed, 25000)
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      try {
        const response = await fetch(`/api/stream/${encodeURIComponent(slot.id)}`, { credentials: 'same-origin', cache: 'no-store', signal: slot.abort.signal })
        const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
        const declared = Number(response.headers.get('content-length') || 0)
        // Inbound progressive downloads have no length. Do not cache an
        // ambiguous partial file; retry once the server has finalized it.
        if (response.status !== 200 || response.headers.get('content-range') || !response.body || declared > limit || (slot.source !== 'subsonic' && !declared) || !(type.startsWith('audio/') || ['application/octet-stream','video/mp4','application/ogg'].includes(type))) throw new Error('Unsuitable standby stream')
        reader = response.body.getReader(); const chunks: BlobPart[] = []
        for (;;) {
          const {done,value} = await reader.read(); if (done) break
          if (!current()) return
          slot.bytes += value.byteLength
          if (slot.bytes > limit || this.cacheBytes() > this.cacheLimit) throw new Error('Standby exceeds limit')
          chunks.push(new Uint8Array(value))
        }
        if (!current()) return
        if (!slot.bytes || (declared > 0 && !response.headers.get('content-encoding') && declared !== slot.bytes)) throw new Error('Incomplete standby')
        slot.url = URL.createObjectURL(new Blob(chunks, {type})); slot.ready = true; this.retryAfter.delete(slot.id)
        this.log('prepare-ready', { id: slot.id, bytes: slot.bytes, type, elapsedMs: Math.round(performance.now() - started) })
      } catch { failed() }
      finally { window.clearTimeout(timeout); if (reader) void reader.cancel().catch(() => undefined); this.prepareNext() }
    })()
  }
  private retainCurrent() {
    if (!this.itemId || !this.bufferUrl) return
    this.evict(this.itemId)
    this.cache.set(this.itemId, { id: this.itemId, source: this.currentSource, url: this.bufferUrl, abort: new AbortController(), ready: true, bytes: this.currentBytes })
    this.bufferUrl = ''; this.currentBytes = 0
  }
  private takePrepared(next: PlayerState, immediate = false): boolean {
    const id = next.now_playing?.id, source = next.now_playing?.source || ''
    const cached = id ? this.cache.get(id) : undefined
    const slot = cached?.ready && cached.url && cached.source === source ? cached : undefined
    const audio = this.audio
    if (!audio || !id || (!slot && !immediate)) return false
    if (slot) this.cache.delete(id)
    this.save(true); this.cancelRecovery(); this.stopWatchdog(); this.clearHold(); this.sourceGeneration++
    this.retainCurrent(); this.clearBuffer()
    this.itemId = id; this.currentSource = source; this.bufferUrl = slot?.url || ''; this.currentBytes = slot?.bytes || 0
    this.pruneCache(next, id)
    this.pendingPosition = null; this.starting = false; this.recoveries = 0; this.interrupted = false; this.lastSaved = 0
    audio.loop = this.state.repeat
    // Do not explicitly pause/load or clear the OS session between tracks.
    // A source assignment already begins a new resource selection.
    if (immediate) { media.configureAudioSession(); media.playbackState('playing') }
    if (!slot) this.suspendPrefetch('uncached-handoff')
    this.assignSource(audio, this.bufferUrl || this.streamUrl())
    if (immediate) this.requestImmediatePlay(audio)
    this.update({ playing: false, currentTime: 0, duration: (next.now_playing?.duration_ms || 0) / 1000 })
    media.metadata(next.now_playing); this.lastPositionPublish = 0
    this.publishPosition(true)
    if (immediate) media.playbackState('playing')
    this.log('same-element-handoff', { id, buffered: !!slot, immediate, sessionPreserved: true }); return true
  }

  private requestImmediatePlay(audio: HTMLAudioElement) {
    const gen = this.generation, source = this.sourceGeneration
    this.starting = true; this.waitingSince = Date.now()
    // Deliberately issue the native play request in the same event task as src.
    this.playRequestedAt = performance.now()
    const request = audio.play()
    this.log('synchronous-play-request', this.timing())
    this.startWatchdog()
    void request.then(() => {
      if (gen !== this.generation || source !== this.sourceGeneration) return
      this.starting = false
      if (!this.state.wantsPlay) { audio.pause(); return }
      this.update({ playing: true }); media.playbackState('playing')
    }).catch(error => {
      if (gen !== this.generation || source !== this.sourceGeneration) return
      this.starting = false; this.log('synchronous-play-rejected', { message: message(error) })
      this.update({ playing: false })
      // The pending backend response may retry. If it has already arrived,
      // use the existing recovery path instead of repeating advancement.
      if (this.state.wantsPlay && !this.transportPending) this.tryPlay()
    })
  }

  private streamUrl() { return `/api/stream/${encodeURIComponent(this.itemId)}` }
  private clearBuffer() {
    if (this.bufferUrl) URL.revokeObjectURL(this.bufferUrl)
    this.bufferUrl = ''; this.currentBytes = 0
    this.waitingSince = 0
  }
  private bufferDetails() {
    const a = this.audio
    let ahead = 0
    if (a) for (let i = 0; i < a.buffered.length; i++) {
      if (a.buffered.start(i) <= a.currentTime && a.buffered.end(i) >= a.currentTime) {
        ahead = a.buffered.end(i) - a.currentTime; break
      }
    }
    return { source: this.server?.now_playing?.source, bufferedAhead: Math.round(ahead * 10) / 10,
      bufferedRanges: a?.buffered.length ?? 0, mediaError: a?.error?.message, cached: !!this.bufferUrl }
  }
  // The same element alternates between the actual stream and digital silence.
  private hold(reason: string) {
    const audio = this.audio
    if (!audio || !this.itemId || !this.hasActivated) { audio?.pause(); return }
    // Keep a short, bounded bridge only while a playing transition has to
    // wait for the server. Cached synchronous handoffs bypass hold entirely.
    // Explicit pause/stop must never keep a playing Android bridge alive.
    const android = /Android/i.test(navigator.userAgent)
    const transitionHold = android && this.state.wantsPlay && ['ended', 'next', 'previous', 'selection'].includes(reason)
    if (android && !transitionHold) {
      // Defensive cleanup if a silent hold was already active.
      this.restoreStream()
      audio.pause()
      this.save(true)
      this.update({ playing: false })
      media.playbackState(this.state.wantsPlay ? 'playing' : 'paused')
      this.publishPosition(true)
      this.log('native-pause', { reason })
      return
    }
    const entering = !this.holding
    if (entering) {
      this.save(true)
      const pos = reason === 'ended' ? 0 : this.pendingPosition ?? (audio.readyState > 0 ? audio.currentTime : this.state.currentTime)
      this.pendingPosition = Math.max(0, pos || 0)
      this.holding = true; this.sourceGeneration++
      this.update({ playing: false, currentTime: this.pendingPosition })
      audio.loop = true
      audio.src = silentWavUrl()
      if (transitionHold) this.log('transition-bridge', { reason, hidden: document.hidden })
      // Source replacement interrupts the song synchronously, without native pause.
      this.log('hold-enter', { reason, position: this.pendingPosition })
    }
    const token = ++this.holdGeneration
    window.clearTimeout(this.holdTimer)
    this.holdTimer = window.setTimeout(() => {
      if (token !== this.holdGeneration || !this.holding) return
      audio.pause(); this.log('hold-timeout'); this.publishPosition(true)
    }, transitionHold ? 45000 : 5 * 60 * 1000)
    media.playbackState(this.state.wantsPlay ? 'playing' : 'paused')
    this.publishPosition(true)
    if (entering || audio.paused) void audio.play().then(() => {
      if (token !== this.holdGeneration || !this.holding) return
      this.log('hold-playing'); media.playbackState(this.state.wantsPlay ? 'playing' : 'paused'); this.publishPosition(true)
    }).catch(error => {
      if (token !== this.holdGeneration || !this.holding) return
      audio.pause(); this.log('hold-rejected', { message: message(error) })
    })
  }
  private clearHold() {
    window.clearTimeout(this.holdTimer); this.holdTimer = undefined; this.holdGeneration++
    this.holding = false
  }
  private restoreStream() {
    const audio = this.audio
    if (!audio || !this.holding || !this.itemId) return
    this.clearHold(); this.sourceGeneration++
    audio.loop = this.state.repeat
    this.assignSource(audio, this.bufferUrl || this.streamUrl())
    if (this.pendingPosition !== null) {
      try { audio.currentTime = this.pendingPosition } catch { /* metadata event restores position */ }
    }
    this.log('hold-exit', { position: this.pendingPosition })
  }
  private publishPosition(force = false) {
    // Android diagnostic: avoid periodic Media Session position writes during playback.
    // Keep explicit play/pause/seek updates and the existing iOS behavior.
    if (!force && /Android/i.test(navigator.userAgent)) return
    if (!force && Date.now() - this.lastPositionPublish < 1000) return
    this.lastPositionPublish = Date.now()
    media.trackPosition(this.state.duration, this.pendingPosition ?? this.state.currentTime, this.audio?.playbackRate || 1)
  }
  private server: PlayerState | null = null
  private itemId = ''
  private pendingPosition: number | null = null
  private active = false
  private owner = ''
  private epoch = 0
  private generation = 0
  private sourceGeneration = 0
  private pending = 0
  private transportPending = 0
  private tail: Promise<unknown> = Promise.resolve()
  private socket: WebSocket | null = null
  private socketSeq = 0
  private reconnect?: number
  private ping?: number
  private watchdog?: number
  private lastMoveAt = 0
  private lastMovePos = 0
  private recoveries = 0
  private starting = false
  private optimisticResume = false
  private recoveryCleanup: (() => void) | null = null
  private interrupted = false
  private refreshId = 0
  private reconcilingGeneration: number | null = null
  private hasActivated = false
  private lastSaved = 0
  private boundEvents: Array<[string, EventListener]> = []

  getSnapshot = () => this.state
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  private update(patch: Partial<Snapshot>) {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }
  private log(event: string, extra?: Record<string, unknown>) { traceMedia(`pwa-${event}`, this.audio, extra) }
  private audioInventory(reason: string) {
    try {
      const elements = Array.from(document.querySelectorAll('audio,video'))
      this.log('audio-inventory', { reason, count: elements.length, elements: elements.map((element, index) => {
        const a = element as HTMLMediaElement
        const src = a.currentSrc || a.getAttribute('src') || ''
        return { index, role: a.getAttribute('data-helix-audio') || 'unclassified', real: a === this.audio,
          sourceKind: src.startsWith('blob:') ? 'blob' : src.includes('/api/stream/') ? 'helix-stream' : src ? 'other' : 'none',
          paused: a.paused, ended: a.ended, muted: a.muted, volume: a.volume, position: a.currentTime, ready: a.readyState }
      }) })
    } catch { /* diagnostics must not affect playback */ }
  }
  setError = (error: string | ((old: string) => string)) => this.update({ error: typeof error === 'function' ? error(this.state.error) : error })
  private publishPlayer() {
    this.update({ player: this.server ? { ...this.server, is_playing: this.state.wantsPlay } : null })
  }
  private intent(wantsPlay: boolean) {
    this.update({ wantsPlay, audioIntent: { id: this.state.audioIntent.id + 1, action: wantsPlay ? 'play' : 'pause' } })
    this.publishPlayer()
  }

  start(owner: string) {
    if (this.active && this.owner === owner) return
    if (this.active) this.shutdown()
    this.owner = owner; this.active = true; this.epoch++
    this.state = initial(); this.update({})
    this.createAudio()
    this.bindMediaActions('startup')
    document.addEventListener('visibilitychange', this.visibility)
    window.addEventListener('pageshow', this.onPageShow)
    window.addEventListener('online', this.onPageShow)
    window.addEventListener('pagehide', this.onPageHide)
    media.configureAudioSession()
    this.connect(); void this.refresh()
    if (read('helix.volume') === null) {
      const epoch = this.epoch
      void api.userSettings().then(prefs => {
        if (this.active && epoch === this.epoch && read('helix.volume') === null) this.setVolume(prefs.settings.playback_default_volume)
      }).catch(() => undefined)
    }
    this.log('started')
  }

  // Exactly one media element for the document lifetime.
  private createAudio() {
    const audio = new Audio()
    audio.preload = 'auto'; audio.volume = this.state.volume; audio.loop = this.state.repeat
    audio.setAttribute('data-helix-audio', 'pwa-real'); audio.setAttribute('playsinline', ''); audio.setAttribute('aria-hidden', 'true'); audio.tabIndex = -1
    audio.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none;'
    document.body.append(audio); this.audio = audio
    const on = (name: string, fn: EventListener) => { const guarded: EventListener = event => { if (this.audio === audio && this.active) fn(event) }; audio.addEventListener(name, guarded); this.boundEvents.push([name, guarded]) }
    on('loadedmetadata', () => {
      if (this.holding || audio.readyState === 0) return
      if (this.pendingPosition !== null) {
        try { audio.currentTime = Number.isFinite(audio.duration) ? clamp(this.pendingPosition, Math.max(0, audio.duration - 0.1)) : this.pendingPosition; this.pendingPosition = null } catch { /* retry on canplay */ }
      }
      this.syncTime()
    })
    on('durationchange', () => this.syncTime())
    on('timeupdate', () => { this.syncTime(); this.save(false); this.prepareNext() })
    on('seeked', () => { this.syncTime(); this.save(true) })
    on('playing', () => {
      if (this.holding) { this.log('hold-audio-playing'); media.playbackState(this.state.wantsPlay ? 'playing' : 'paused'); this.publishPosition(true); return }
      if (audio.readyState === 0) return
      if (!this.state.wantsPlay || (this.transportPending && !this.optimisticResume) || !this.itemId) { audio.pause(); return }
      this.waitingSince = 0; this.starting = false; this.update({ playing: true, error: '' }); this.interrupted = false
      media.configureAudioSession(); media.metadata(this.server?.now_playing ?? null); media.playbackState('playing'); this.syncTime(); this.publishPosition(true)
      this.startWatchdog(); this.log('playing', this.timing()); this.audioInventory('playing'); this.prepareNext()
    })
    on('waiting', () => { if (!this.holding && this.state.wantsPlay) { if (!this.waitingSince) this.waitingSince = Date.now(); this.suspendPrefetch('waiting'); this.log('waiting', this.timing()) } })
    on('stalled', () => { if (!this.holding && this.state.wantsPlay && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) this.suspendPrefetch('stalled'); this.log('stalled', this.timing()) })
    for (const event of ['loadstart', 'loadedmetadata', 'canplay', 'emptied', 'abort', 'suspend', 'seeked']) {
      on(event, () => this.log(event, this.timing()))
    }
    on('canplay', () => {
      if (this.holding) return
      if (this.pendingPosition !== null) { try { audio.currentTime = this.pendingPosition; this.pendingPosition = null } catch { /* leave for recovery */ } }
      if (this.state.wantsPlay && !this.transportPending && audio.paused && !this.starting && !this.recoveryCleanup) this.tryPlay()
    })
    on('pause', () => {
      if (this.holding) return
      if (!audio.paused || audio.readyState === 0 || this.starting || this.transportPending) return
      // Some browsers dispatch pause at the natural end before ended. Start
      // the bridge in that first event if possible, while the session is alive.
      if (audio.ended && document.hidden && /Android/i.test(navigator.userAgent) && this.advanceEnded('pause')) return
      this.update({ playing: false }); this.save(true)
      if (this.state.wantsPlay && !this.transportPending && !audio.ended) {
        this.interrupted = true
        this.startWatchdog()
      } else if (!this.state.wantsPlay) media.playbackState('paused')
      this.log('pause-event')
    })
    on('ended', () => { this.advanceEnded('ended') })
    on('error', () => {
      if (this.holding || !this.itemId || this.transportPending || !audio.error) return
      this.log('audio-error', { code: audio.error.code, ...this.bufferDetails() })
      this.update({ playing: false }); if (this.state.wantsPlay) this.recover('media-error')
    })
    return audio
  }
  private advanceEnded(trigger: string): boolean {
    const audio = this.audio
    if (!this.active || !audio || this.holding || !audio.ended || !this.state.wantsPlay || this.transportPending || this.reconcilingGeneration === this.generation || !this.itemId) return false
    // beginTransport + enqueue synchronously establish the pending guard.
    // The ended event, pause event and watchdog must never advance twice.
    const endedId = this.itemId
    write(positionKey(endedId), '0')
    this.log('ended', { trigger, hidden: document.hidden })
    // Natural completion can start a locally prepared successor immediately.
    // Keep the server command serialized; its response remains authoritative.
    const state = this.server
    const index = state?.queue.findIndex(item => item.id === endedId) ?? -1
    const next = index >= 0 ? state?.queue[index + 1] : undefined
    if (/Android/i.test(navigator.userAgent) && !this.state.repeat && !this.pending && state?.is_playing && next) {
      const candidate: PlayerState = { ...state, current_index: index + 1, now_playing: next, is_playing: true }
      const gen = this.beginTransport(true, 'ended', true)
      if (this.takePrepared(candidate, true)) {
        this.earlyAdvance = true; this.server = candidate; this.publishPlayer()
        void this.enqueue(api.ended, gen, 'ended', endedId).catch(() => undefined)
        return true
      }
      // Standby became unavailable; preserve ordinary advancement behavior.
      this.optimisticResume = false; this.hold('ended')
      void this.enqueue(api.ended, gen, 'ended', endedId).catch(() => undefined)
    } else void this.transition(api.ended, true, 'ended').catch(() => undefined)
    write(positionKey(endedId), '0')
    return true
  }
  private bindMediaActions(reason: string) {
    const audio = this.audio
    if (!audio || !this.active) return
    media.bindActions({
      play: () => { void this.play().catch(() => undefined) },
      pause: () => { void this.pause().catch(() => undefined) },
      nexttrack: () => { void this.next().catch(() => undefined) },
      previoustrack: () => { void this.previous().catch(() => undefined) },
      stop: () => { void this.stop().catch(() => undefined) },
      seekto: d => { if (typeof d.seekTime === 'number') this.seek(d.seekTime) },
      seekforward: d => this.seek(this.state.currentTime + (d.seekOffset ?? 15)),
      seekbackward: d => this.seek(this.state.currentTime - (d.seekOffset ?? 15)),
    }, () => this.audio, reason)
  }

  shutdown = () => {
    if (!this.active) return
    this.save(true); this.active = false; this.epoch++; this.generation++; this.sourceGeneration++
    this.cancelRecovery(); this.stopWatchdog(); this.clearHold()
    window.clearTimeout(this.reconnect); window.clearInterval(this.ping)
    const socket = this.socket; this.socket = null; socket?.close()
    document.removeEventListener('visibilitychange', this.visibility)
    window.removeEventListener('pageshow', this.onPageShow); window.removeEventListener('online', this.onPageShow)
    window.removeEventListener('pagehide', this.onPageHide)
    if (this.audio) {
      for (const [name, fn] of this.boundEvents) this.audio.removeEventListener(name, fn)
      this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); this.audio.remove()
    }
    this.clearPrepared(); this.clearBuffer(); this.earlyAdvance = false; this.boundEvents = []; this.audio = null; this.itemId = ''; this.server = null
    this.pending = 0; this.transportPending = 0; this.tail = Promise.resolve(); this.starting = false
    this.optimisticResume = false; this.pendingPosition = null; this.hasActivated = false; this.interrupted = false; this.recoveries = 0
    media.bindActions(null); media.metadata(null); media.clearPosition(); media.playbackState('none')
    this.state = initial(); this.update({})
  }

  private visibility = () => {
    this.log('visibility')
    if (document.hidden) {
      this.save(true); return
    }
    media.configureAudioSession()
    // A missed background ended event must advance, not replay the old song.
    if (!this.advanceEnded('visibility') && this.state.wantsPlay && !this.transportPending && (this.holding || this.audio?.paused)) this.tryPlay()
    if (this.state.wantsPlay && this.interrupted) this.startWatchdog()
    this.onPageShow()
  }
  private onPageHide = () => this.save(true)
  private onPageShow = () => {
    if (!this.active) return
    media.configureAudioSession(); this.bindMediaActions('pageshow'); if (!this.socket || this.socket.readyState === WebSocket.CLOSED) this.connect()
    void this.refresh()
  }
  private connect() {
    if (!this.active || (this.socket && this.socket.readyState < WebSocket.CLOSING)) return
    window.clearTimeout(this.reconnect)
    let socket: WebSocket
    try { socket = new WebSocket(api.playerSocketUrl()) } catch { this.reconnect = window.setTimeout(() => this.connect(), 1500); return }
    this.socket = socket; this.socketSeq = 0
    socket.onopen = () => {
      if (this.socket !== socket) return
      window.clearInterval(this.ping)
      this.ping = window.setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send('ping') }, 20000)
      void this.refresh()
    }
    socket.onmessage = event => {
      if (this.socket !== socket) return
      try {
        const msg = JSON.parse(event.data) as { type?: string; seq?: number; state?: PlayerState }
        if (msg.type !== 'player.state' || !msg.state) return
        const seq = Number(msg.seq || 0); if (seq && seq <= this.socketSeq) return
        if (seq) this.socketSeq = seq
        if (this.pending) return
        this.refreshId++; this.acceptExternal(msg.state)
      } catch { /* malformed message */ }
    }
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = null; window.clearInterval(this.ping)
      if (this.active) this.reconnect = window.setTimeout(() => this.connect(), 1500)
    }
    socket.onerror = () => socket.close()
  }
  refresh = async () => {
    if (!this.active || this.pending) return
    const epoch = this.epoch; const id = ++this.refreshId
    try {
      const next = await api.playerState()
      if (this.active && this.epoch === epoch && id === this.refreshId && !this.pending) this.acceptExternal(next)
    } catch (e) { if (this.active && this.epoch === epoch && id === this.refreshId) this.update({ loading: false, error: message(e) }) }
  }
  setPlayer = (next: PlayerState | null | ((old: PlayerState | null) => PlayerState | null)) => {
    const value = typeof next === 'function' ? next(this.state.player) : next
    if (value && !this.pending) this.acceptExternal(value)
  }
  private acceptExternal(next: PlayerState) {
    if (this.reconcilingGeneration === this.generation) return
    const first = this.server === null
    const trackChanged = this.itemId !== (next.now_playing?.id || '')
    this.server = next
    if (!next.now_playing || (!first && !next.is_playing && this.state.wantsPlay)) {
      this.generation++; this.intent(false); this.localPause(Boolean(next.now_playing))
    }
    if (trackChanged) {
      if (this.state.wantsPlay && next.is_playing && this.hasActivated && this.itemId && !/Android/i.test(navigator.userAgent)) this.hold('external-transition')
      this.loadTrack(next, first)
    }
    else media.metadata(next.now_playing)
    if (this.state.wantsPlay && next.is_playing && trackChanged) this.tryPlay()
    this.publishPlayer(); this.update({ loading: false }); this.prepareNext()
  }
  private loadTrack(next: PlayerState, restore = false) {
    const audio = this.audio; if (!audio) return
    const id = next.now_playing?.id || ''
    if (id === this.itemId) { media.metadata(next.now_playing); return }
    if (id && !restore && (this.state.wantsPlay && next.is_playing || /Android/i.test(navigator.userAgent))) {
      // The server has already selected the target. On Android, switch and
      // request playback synchronously even if its standby buffer is missing.
      // Preserve the original iOS loading path.
      const immediate = /Android/i.test(navigator.userAgent) && this.hasActivated && this.state.wantsPlay && next.is_playing
      if (this.takePrepared(next, immediate)) return
    }
    this.save(true); this.retainCurrent(); this.pruneCache(next, id); this.sourceGeneration++; this.cancelRecovery(); this.starting = false; this.stopWatchdog()
    if (!this.holding) audio.pause()
    this.clearBuffer(); this.itemId = id; this.currentSource = next.now_playing?.source || ''; this.recoveries = 0; this.interrupted = false; this.lastSaved = 0
    const saved = restore && id ? Number(read(positionKey(id)) || 0) : 0
    this.pendingPosition = saved > 0 && Number.isFinite(saved) ? saved : null
    this.update({ playing: false, currentTime: this.pendingPosition || 0, duration: (next.now_playing?.duration_ms || 0) / 1000 })
    media.metadata(next.now_playing); this.lastPositionPublish = 0
    if (id && this.state.wantsPlay && /Android/i.test(navigator.userAgent)) this.publishPosition(true)
    else media.clearPosition()
    this.log('source-change', { hasTrack: !!id }); this.audioInventory('source-change')
    if (id && this.holding) {
      // Keep the bridge only until the confirmed source can be assigned.
      // tryPlay requests streaming immediately.
      this.pendingPosition = this.pendingPosition ?? 0; this.publishPosition(true); return
    }
    if (id) { this.suspendPrefetch('source-change'); this.assignSource(audio, this.streamUrl()) }
    else { this.clearHold(); audio.pause(); audio.removeAttribute('src'); if (!id) media.playbackState('none') }
    if (!id || !/Android/i.test(navigator.userAgent)) audio.load()
  }
  private localPause(hold: boolean) {
    this.cancelRecovery(); this.starting = false; this.stopWatchdog()
    // Preserve the session across an intentional background pause (Refaudio).
    if (hold && this.hasActivated && this.itemId) this.hold('pause')
    else if (!this.holding) this.audio?.pause()
    this.save(true); this.update({ playing: false })
    media.playbackState(this.itemId ? 'paused' : 'none')
  }
  private beginTransport(wantsPlay: boolean, kind: string, immediateResume = false) {
    this.commandAt = performance.now()
    if (kind !== 'play') this.suspendPrefetch(kind)
    const generation = ++this.generation; this.reconcilingGeneration = null; this.refreshId++; this.earlyAdvance = false
    this.optimisticResume = immediateResume
    if (kind === 'stop' || kind === 'selection') this.clearPrepared()
    this.cancelRecovery(); this.starting = false; this.stopWatchdog(); this.recoveries = 0
    this.intent(wantsPlay); this.update({ error: '', transportBusy: true })
    if (!immediateResume) {
      if (kind !== 'stop' && this.hasActivated && this.itemId) this.hold(kind)
      else { this.clearHold(); this.audio?.pause() }
      this.update({ playing: false })
      media.playbackState(this.itemId ? (wantsPlay ? 'playing' : 'paused') : 'none')
    }
    this.log('command', { kind, generation }); this.audioInventory(`command-${kind}`)
    return generation
  }
  private enqueue(action: Action, generation: number | null, kind: string, endedFrom?: string): Promise<PlayerState> {
    const epoch = this.epoch; const previousId = endedFrom || this.itemId; const wanted = this.state.wantsPlay; this.pending++
    if (generation !== null) this.transportPending++
    this.refreshId++
    const enqueuedAt = performance.now()
    const execute = async () => {
      if (!this.active || epoch !== this.epoch) throw new Error('Playback session closed')
      const started = performance.now()
      const next = await action()
      this.log('backend-confirmed', { kind, queueMs: Math.round(started - enqueuedAt), backendMs: Math.round(performance.now() - started), id: next.now_playing?.id })
      if (!this.active || epoch !== this.epoch) return next
      this.server = next
      return next
    }
    const request = this.tail.then(execute)
    const result = request.then(next => {
      if (!this.active || epoch !== this.epoch) return next
      this.pending--; if (generation !== null) this.transportPending--
      // Older requests must complete on the server, but cannot restart old audio.
      if (generation !== null && generation !== this.generation) return next
      if (!this.transportPending && this.reconcilingGeneration !== this.generation) {
        const early = this.earlyAdvance; this.earlyAdvance = false
        this.optimisticResume = false
        const changed = this.itemId !== (next.now_playing?.id || '')
        if (changed) this.loadTrack(next)
        else media.metadata(next.now_playing)
        if (!next.now_playing || !next.is_playing) {
          this.intent(false); this.localPause(false)
          if (!next.now_playing || kind === 'ended' || kind === 'stop') { this.restoreStream(); this.audio?.pause() } else if (this.hasActivated && this.itemId && kind !== 'stop') this.hold('paused-response')
          if (kind === 'stop') { media.metadata(null); media.clearPosition(); media.playbackState('none') }
        } else if (this.state.wantsPlay) {
          if (kind === 'ended' && !changed && !early && this.audio) { if (this.holding) this.pendingPosition = 0; else this.audio.currentTime = 0 }
          if (this.holding || this.audio?.paused || changed || !this.state.playing) this.tryPlay()
          else { media.playbackState('playing'); this.startWatchdog() }
        } else {
          this.localPause(kind !== 'stop')
        }
        this.update({ transportBusy: false, loading: false }); this.publishPlayer(); this.prepareNext()
      }
      this.log('response', { kind, generation }); this.audioInventory(`response-${kind}`)
      return next
    }, error => {
      if (this.active && epoch === this.epoch) {
        this.pending--; if (generation !== null) this.transportPending--
        if ((generation === null && !this.transportPending) || generation === this.generation) {
          const uncertain = generation !== null && wanted && ['ended', 'next', 'previous', 'selection'].includes(kind) && (error instanceof TypeError || /failed to fetch|network error|load failed/i.test(message(error)))
          this.optimisticResume = false; this.earlyAdvance = false
          if (uncertain && generation !== null) {
            // POST may have committed despite the lost response. Read state, never
            // blindly repeat a non-idempotent next/ended command.
            this.update({ error: message(error), transportBusy: true, loading: false })
            this.reconcilingGeneration = generation
            void this.reconcileTransition(epoch, generation, previousId)
          } else {
            if (generation !== null) { this.intent(false); this.restoreStream(); this.localPause(false) }
            this.update({ error: message(error), transportBusy: this.transportPending > 0, loading: false })
            if (!this.pending) void this.refresh()
          }
        }
        this.log('command-error', { kind, message: message(error) })
      }
      throw error
    })
    this.tail = result.catch(() => undefined)
    return result
  }
  private async reconcileTransition(epoch: number, generation: number, previousId: string) {
    const current = () => this.active && this.epoch === epoch && this.generation === generation && !this.transportPending
    for (const delay of [0, 800, 2000]) {
      if (delay) await new Promise<void>(resolve => window.setTimeout(resolve, delay))
      if (!current()) return
      try {
        const next = await api.playerState()
        if (!current()) return
        const id = next.now_playing?.id || ''
        if (id && id !== previousId && next.is_playing) {
          this.reconcilingGeneration = null
          this.log('transition-reconciled', { id })
          this.server = next; this.intent(true); this.loadTrack(next)
          this.publishPlayer(); this.update({ transportBusy: false, error: '', loading: false }); this.tryPlay()
          return
        }
        // Another state update may already have started the correct track.
        // Local optimistic playback is not proof that the server advanced.
      } catch (error) { this.log('transition-reconcile-error', { message: message(error) }) }
    }
    if (!current()) return
    this.reconcilingGeneration = null
    this.intent(false); this.restoreStream(); this.localPause(false)
    this.update({ transportBusy: false, error: 'Could not confirm track advancement. Press play to resume.' })
    void this.refresh()
  }
  play = () => {
    this.hasActivated = true; media.configureAudioSession()
    const immediate = !this.transportPending && !!this.itemId && !!this.audio?.getAttribute('src')
    const gen = this.beginTransport(true, 'play', immediate)
    // Issue play in the OS action's own task when a source is already loaded.
    // Backend acceptance is reconciled below; a failed request pauses again.
    if (immediate) {
      if (this.interrupted && this.audio?.error) { /* wait for backend reconciliation */ }
      else this.tryPlay(true)
    }
    return this.enqueue(api.resume, gen, 'play')
  }
  pause = () => this.enqueue(api.pause, this.beginTransport(false, 'pause'), 'pause')
  stop = () => {
    this.restoreStream(); const gen = this.beginTransport(false, 'stop')
    return this.enqueue(api.pause, gen, 'stop')
  }
  next = () => this.transition(api.next, this.state.wantsPlay, 'next')
  previous = () => this.transition(api.previous, this.state.wantsPlay, 'previous')
  private transition(action: Action, wantsPlay: boolean, kind: string) {
    if (wantsPlay) this.hasActivated = true
    const state = this.server
    const index = state?.queue.findIndex(item => item.id === this.itemId) ?? -1
    const targetIndex = index + (kind === 'next' ? 1 : -1)
    const target = index >= 0 ? state?.queue[targetIndex] : undefined
    const cached = target ? this.cache.get(target.id) : undefined
    if (/Android/i.test(navigator.userAgent) && wantsPlay && !this.pending && !this.transportPending && (kind === 'next' || kind === 'previous') && state?.is_playing && target && cached?.ready && cached.source === (target.source || '')) {
      const from = this.itemId
      const candidate: PlayerState = { ...state, current_index: targetIndex, now_playing: target, is_playing: true }
      const gen = this.beginTransport(true, kind, true)
      if (this.takePrepared(candidate, true)) {
        this.earlyAdvance = true; this.server = candidate; this.publishPlayer()
        return this.enqueue(action, gen, kind, from)
      }
      this.optimisticResume = false
      return this.enqueue(action, gen, kind, from)
    }
    return this.enqueue(action, this.beginTransport(wantsPlay, kind), kind)
  }
  run = (action: Action, mode: AudioRunMode = 'none'): Promise<PlayerState> => {
    if (action === api.resume) return this.play()
    if (action === api.pause) return this.pause()
    if (action === api.next) return this.next()
    if (action === api.previous) return this.previous()
    if (mode === 'none') return this.enqueue(action, null, 'queue')
    return this.transition(action, mode === 'play', 'selection')
  }
  private tryPlay(allowPending = false) {
    const audio = this.audio
    if (!audio || !this.itemId || !this.state.wantsPlay || this.reconcilingGeneration === this.generation || (this.transportPending && !allowPending) || this.starting || this.recoveryCleanup) return
    const bridged = this.holding
    this.restoreStream()
    if (bridged && /Android/i.test(navigator.userAgent)) { this.bindMediaActions('bridge-exit'); media.playbackState('playing'); this.log('bridge-resume') }
    if (!audio.getAttribute('src') || (this.bufferUrl && audio.getAttribute('src') !== this.bufferUrl)) { this.assignSource(audio, this.bufferUrl || this.streamUrl()); if (!/Android/i.test(navigator.userAgent)) audio.load() }
    const gen = this.generation; const source = this.sourceGeneration
    this.starting = true; this.waitingSince = Date.now(); this.startWatchdog(); media.configureAudioSession()
    this.playRequestedAt = performance.now()
    this.log('play-attempt', this.timing())
    void audio.play().then(() => {
      if (gen !== this.generation || source !== this.sourceGeneration) return
      this.starting = false
      if (!this.state.wantsPlay) { audio.pause(); return }
      if (!this.transportPending || this.optimisticResume) { this.update({ playing: true }); media.playbackState('playing') }
    }).catch(error => {
      if (gen !== this.generation || source !== this.sourceGeneration) return
      this.starting = false; this.update({ playing: false }); this.log('play-rejected', { message: message(error) })
      if (!this.state.wantsPlay || this.transportPending) return
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        this.failPlayback('Browser blocked playback. Press play to resume.')
      } else if (error instanceof DOMException && error.name === 'AbortError') {
        // Readiness event or supplementary watchdog can retry without a timer dependency.
        this.startWatchdog()
      } else this.recover('play-rejected')
    })
  }
  private syncTime() {
    const audio = this.audio; if (!audio || !this.itemId || this.holding || audio.readyState === 0) return
    this.update({ currentTime: this.pendingPosition ?? (audio.currentTime || 0), duration: Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (this.server?.now_playing?.duration_ms || 0) / 1000 })
    this.publishPosition()
  }
  private save(force: boolean) {
    if (this.holding || !this.itemId || !this.audio || (!force && Date.now() - this.lastSaved < 2000)) return
    if (this.pendingPosition !== null || this.audio.readyState === 0) return
    if (Number.isFinite(this.audio.currentTime)) { write(positionKey(this.itemId), String(this.audio.ended ? 0 : this.audio.currentTime)); this.lastSaved = Date.now() }
  }
  seek = (seconds: number) => {
    const audio = this.audio; if (!audio || !this.itemId || !Number.isFinite(seconds)) return
    const max = !this.holding && Number.isFinite(audio.duration) ? audio.duration : this.state.duration
    const value = max > 0 ? clamp(seconds, max) : Math.max(0, seconds)
    if (this.holding) { this.pendingPosition = value; write(positionKey(this.itemId), String(value)) }
    else { try { audio.currentTime = value; this.pendingPosition = null } catch { this.pendingPosition = value } }
    this.update({ currentTime: value }); this.save(true); this.publishPosition(true)
  }
  setVolume = (value: number) => {
    if (!Number.isFinite(value)) return
    const volume = clamp(value, 1); if (this.audio) this.audio.volume = volume
    write('helix.volume', String(volume)); this.update({ volume })
  }
  setRepeat = (repeat: boolean) => { if (this.audio && !this.holding) this.audio.loop = repeat; write('helix.repeatTrack', repeat ? '1' : '0'); this.update({ repeat }); if (repeat) { for (const [id, slot] of this.cache) if (!slot.ready) this.evict(id) } else this.prepareNext() }
  private startWatchdog() {
    if (this.watchdog !== undefined) return
    this.lastMoveAt = Date.now(); this.lastMovePos = this.audio?.currentTime || 0
    this.watchdog = window.setInterval(() => this.checkProgress(), 2000)
  }
  private stopWatchdog() { window.clearInterval(this.watchdog); this.watchdog = undefined }
  private checkProgress() {
    const audio = this.audio
    if (!audio || this.holding || !this.state.wantsPlay || this.transportPending || this.recoveryCleanup) return
    if (audio.ended) { this.advanceEnded('watchdog'); return }
    if (Math.abs(audio.currentTime - this.lastMovePos) > 0.2) { this.lastMovePos = audio.currentTime; this.lastMoveAt = Date.now(); this.waitingSince = 0; this.recoveries = 0; return }
    // Unlike Refaudio's local blobs, Helix streams can legitimately stall.
    if (audio.seeking) { this.lastMoveAt = Date.now(); return }
    if (!audio.paused && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
      if (!this.waitingSince) this.waitingSince = Date.now()
      const startupLimit = !this.bufferUrl && this.currentSource !== 'subsonic' && audio.readyState === 0 ? 20000 : 8000
      if (Date.now() - this.waitingSince >= (audio.currentTime < 0.25 ? startupLimit : 30000)) { this.waitingSince = 0; this.recover('buffer-timeout') }
      else this.lastMoveAt = Date.now()
      return
    }
    if (Date.now() - this.lastMoveAt < 5000) return
    this.lastMoveAt = Date.now(); this.recover(audio.paused ? 'paused-watchdog' : 'frozen-watchdog')
  }
  private failPlayback(error: string) {
    // Stop the backend as well; the next explicit play starts a new intent.
    void this.pause().catch(() => undefined)
    this.update({ error })
  }
  private cancelRecovery() { const cleanup = this.recoveryCleanup; this.recoveryCleanup = null; cleanup?.() }
  private recover(reason: string) {
    const audio = this.audio
    if (!audio || !this.state.wantsPlay || !this.itemId || this.transportPending || this.recoveryCleanup) return
    if (this.recoveries >= 2) {
      this.failPlayback('Playback interrupted. Press play to resume.'); return
    }
    this.suspendPrefetch('recover')
    this.recoveries++; this.waitingSince = 0; this.log('recover', { reason, attempt: this.recoveries, ...this.bufferDetails() })
    this.starting = false; this.stopWatchdog()
    const gen = this.generation; const source = ++this.sourceGeneration
    this.pendingPosition = audio.currentTime > 0.25 ? audio.currentTime : this.pendingPosition
    if (/Android/i.test(navigator.userAgent)) {
      const standby = this.cache.get(this.itemId)
      if (!this.bufferUrl && standby?.ready && standby.source === this.currentSource) {
        this.cache.delete(this.itemId); this.bufferUrl = standby.url; this.currentBytes = standby.bytes
        this.assignSource(audio, standby.url); this.log('recover-from-cache')
      } else if (reason !== 'paused-watchdog' || audio.error) {
        const old = this.bufferUrl; this.bufferUrl = ''; this.currentBytes = 0
        this.assignSource(audio, this.streamUrl())
        if (old) URL.revokeObjectURL(old)
      } else this.pendingPosition = null
      this.update({ playing: false })
      // Same synchronous source/play path. Do not wait for loadedmetadata.
      this.tryPlay()
      return
    }
    const standby = this.cache.get(this.itemId)
    const adopted = !this.bufferUrl && standby?.ready && standby.source === this.currentSource
    if (adopted && standby) {
      this.cache.delete(this.itemId); this.bufferUrl = standby.url; this.currentBytes = standby.bytes; audio.src = standby.url
      this.log('recover-from-cache')
    }
    media.configureAudioSession(); audio.pause(); this.update({ playing: false })
    let timeout: number | undefined
    const cleanup = () => { window.clearTimeout(timeout); audio.removeEventListener('loadedmetadata', ready); audio.removeEventListener('error', failed) }
    const ready = () => { this.cancelRecovery(); if (gen === this.generation && source === this.sourceGeneration && this.state.wantsPlay) this.tryPlay() }
    const failed = () => { this.cancelRecovery(); if (gen === this.generation && source === this.sourceGeneration) this.recover('reload-error') }
    this.recoveryCleanup = cleanup
    audio.addEventListener('loadedmetadata', ready); audio.addEventListener('error', failed)
    if (this.bufferUrl && !adopted && (reason === 'media-error' || reason === 'play-rejected' || reason === 'reload-error' || reason === 'buffer-timeout')) {
      const url = this.bufferUrl; this.bufferUrl = ''; this.currentBytes = 0; audio.src = this.streamUrl(); URL.revokeObjectURL(url)
      this.log('buffer-decode-fallback', { reason })
    }
    // Recovery-only timeout: streams may legitimately need longer than local blobs.
    timeout = window.setTimeout(failed, 15000)
    audio.load()
  }
}
export const pwaPlayback = new PwaPlayback()
