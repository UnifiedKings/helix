import { api } from '../api/client'
import type { AudioIntent, PlayerState } from '../api/types'
import type { AudioRunMode } from '../hooks/usePlayer'
import { traceMedia } from '../hooks/mediaDiagnostics'
import { silentWavUrl } from './silentHold'
import * as media from './mediaSession'

type Action = () => Promise<PlayerState>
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
  private retainedAudio: HTMLAudioElement | null = null
  private holding = false
  private holdTimer?: number
  private holdGeneration = 0
  private lastPositionPublish = 0
  // Buffer only the currently selected Subsonic track on Android. No library
  // changes, persistent cache, speculative streams or transcoding.
  private bufferWanted = false
  private bufferUrl = ''
  private bufferRequest: AbortController | null = null
  private bufferAttempted = false
  private waitingSince = 0

  private streamUrl() { return `/api/stream/${encodeURIComponent(this.itemId)}` }
  private clearBuffer() {
    this.bufferRequest?.abort(); this.bufferRequest = null
    if (this.bufferUrl) URL.revokeObjectURL(this.bufferUrl)
    this.bufferUrl = ''; this.bufferAttempted = false; this.bufferWanted = false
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
  private async prepareBuffer() {
    if (!this.bufferWanted || this.bufferAttempted || this.bufferRequest) return
    const controller = new AbortController(), id = this.itemId, epoch = this.epoch
    this.bufferRequest = controller; this.bufferAttempted = true
    const limit = 64 * 1024 * 1024
    const timer = window.setTimeout(() => controller.abort(), 25000)
    const current = () => this.active && epoch === this.epoch && id === this.itemId && this.bufferRequest === controller
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    this.log('buffer-start', { id })
    try {
      const response = await fetch(this.streamUrl(), { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      const declared = Number(response.headers.get('content-length') || 0)
      this.log('buffer-response', { status: response.status, type, length: declared, ranges: response.headers.get('accept-ranges'), contentRange: response.headers.get('content-range') })
      if (response.status !== 200 || response.headers.get('content-range') || !response.body || declared > limit || !(type.startsWith('audio/') || type === 'application/octet-stream' || type === 'video/mp4' || type === 'application/ogg')) throw new Error('Stream unsuitable for complete buffering')
      reader = response.body.getReader()
      const chunks: BlobPart[] = []; let bytes = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!current() || controller.signal.aborted) throw new Error('Buffer cancelled')
        bytes += value.byteLength
        if (bytes > limit) throw new Error('Track exceeds temporary buffer limit')
        chunks.push(new Uint8Array(value))
      }
      if (!bytes || (declared > 0 && !response.headers.get('content-encoding') && bytes !== declared)) throw new Error('Incomplete audio response')
      if (!current() || controller.signal.aborted) return
      this.bufferUrl = URL.createObjectURL(new Blob(chunks, { type }))
      this.log('buffer-ready', { bytes, type })
    } catch (error) {
      if (current()) this.log('buffer-fallback', { message: message(error) })
    } finally {
      window.clearTimeout(timer)
      if (reader) void reader.cancel().catch(() => undefined)
      controller.abort()
      if (current()) {
        this.bufferRequest = null
        // A pause or a new transport command during the download must win.
        if (this.state.wantsPlay && !this.transportPending) this.tryPlay()
      }
    }
  }

  // The same element alternates between the actual stream and digital silence.
  private hold(reason: string) {
    const audio = this.audio
    if (!audio || !this.itemId || !this.hasActivated) { audio?.pause(); return }
    // Android retains the existing music source during pauses and transitions.
    // Pause synchronously; loadTrack switches directly to the next music URL
    // once the backend responds. Keep the single-element silent hold on iOS.
    if (/Android/i.test(navigator.userAgent)) {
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
      // Source replacement interrupts the song synchronously, without native pause.
      this.log('hold-enter', { reason, position: this.pendingPosition })
    }
    const token = ++this.holdGeneration
    window.clearTimeout(this.holdTimer)
    this.holdTimer = window.setTimeout(() => {
      if (token !== this.holdGeneration || !this.holding) return
      audio.pause(); this.log('hold-timeout'); this.publishPosition(true)
    }, 5 * 60 * 1000)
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
    audio.src = this.bufferUrl || this.streamUrl()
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

  // Only the active element owns playback events. The previous element is
  // retained paused until the new stream starts, never used for silence.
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
    on('timeupdate', () => { this.syncTime(); this.save(false) })
    on('seeked', () => { this.syncTime(); this.save(true) })
    on('playing', () => {
      if (this.holding) { this.log('hold-audio-playing'); media.playbackState(this.state.wantsPlay ? 'playing' : 'paused'); this.publishPosition(true); return }
      if (audio.readyState === 0) return
      if (!this.state.wantsPlay || (this.transportPending && !this.optimisticResume) || !this.itemId) { audio.pause(); return }
      this.waitingSince = 0; this.releaseRetainedAudio(); this.starting = false; this.update({ playing: true, error: '' }); this.interrupted = false
      media.configureAudioSession(); media.metadata(this.server?.now_playing ?? null); media.playbackState('playing'); this.syncTime(); this.publishPosition(true)
      this.startWatchdog(); this.log('playing'); this.audioInventory('playing')
    })
    on('waiting', () => { if (!this.holding) { if (!this.waitingSince) this.waitingSince = Date.now(); this.log('waiting', this.bufferDetails()) } })
    on('stalled', () => this.log('stalled', this.bufferDetails()))
    for (const event of ['loadstart', 'loadedmetadata', 'canplay', 'emptied', 'abort', 'suspend', 'seeked']) {
      on(event, () => this.log(event))
    }
    on('canplay', () => {
      if (this.holding) return
      if (this.pendingPosition !== null) { try { audio.currentTime = this.pendingPosition; this.pendingPosition = null } catch { /* leave for recovery */ } }
      if (this.state.wantsPlay && !this.transportPending && audio.paused && !this.starting && !this.recoveryCleanup) this.tryPlay()
    })
    on('pause', () => {
      if (this.holding) return
      if (!audio.paused || audio.readyState === 0) return
      this.update({ playing: false }); this.save(true)
      if (this.state.wantsPlay && !this.transportPending && !audio.ended) {
        this.interrupted = true
        this.startWatchdog()
      } else if (!this.state.wantsPlay) media.playbackState('paused')
      this.log('pause-event')
    })
    on('ended', () => {
      if (this.holding || !audio.ended || !this.state.wantsPlay || this.transportPending || !this.itemId) return
      write(positionKey(this.itemId), '0')
      this.log('ended'); const endedId = this.itemId
      void this.transition(api.ended, true, 'ended').catch(() => undefined)
      write(positionKey(endedId), '0')
    })
    on('error', () => {
      if (this.holding || !this.itemId || this.transportPending || !audio.error) return
      this.log('audio-error', { code: audio.error.code, ...this.bufferDetails() })
      this.update({ playing: false }); if (this.state.wantsPlay) this.recover('media-error')
    })
    return audio
  }
  private disposeAudio(audio: HTMLAudioElement) {
    audio.pause(); audio.removeAttribute('src'); audio.load(); audio.remove()
  }
  private releaseRetainedAudio() {
    const retained = this.retainedAudio
    this.retainedAudio = null
    if (retained) { this.disposeAudio(retained); this.log('retained-release') }
  }
  private switchAudioForTransition() {
    const old = this.audio
    if (!old || this.retainedAudio) return old
    // The old track is already paused by beginTransport; detach its listeners
    // before the new element becomes authoritative. No queue stream is opened
    // before the backend makes that item current.
    old.pause()
    for (const [name, fn] of this.boundEvents) old.removeEventListener(name, fn)
    this.boundEvents = []
    this.retainedAudio = old
    const audio = this.createAudio()
    this.log('retained-handoff')
    return audio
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
    this.releaseRetainedAudio()
    this.clearBuffer(); this.boundEvents = []; this.audio = null; this.itemId = ''; this.server = null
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
    if (this.state.wantsPlay && !this.transportPending && (this.holding || this.audio?.paused)) this.tryPlay()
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
      if (this.state.wantsPlay && next.is_playing && this.hasActivated && this.itemId) this.hold('external-transition')
      this.loadTrack(next, first)
    }
    else media.metadata(next.now_playing)
    if (this.state.wantsPlay && next.is_playing && trackChanged) this.tryPlay()
    this.publishPlayer(); this.update({ loading: false })
  }
  private loadTrack(next: PlayerState, restore = false) {
    let audio = this.audio; if (!audio) return
    const id = next.now_playing?.id || ''
    if (id === this.itemId) { media.metadata(next.now_playing); return }
    this.save(true); this.sourceGeneration++; this.cancelRecovery(); this.starting = false; this.stopWatchdog()
    if (!this.holding) audio.pause()
    if (id && this.itemId && this.hasActivated && this.state.wantsPlay && next.is_playing && /Android/i.test(navigator.userAgent)) {
      audio = this.switchAudioForTransition() || audio
    } else if (!id || !this.state.wantsPlay || !next.is_playing) this.releaseRetainedAudio()
    this.clearBuffer(); this.itemId = id; this.bufferWanted = !!id && /Android/i.test(navigator.userAgent) && next.now_playing?.source === 'subsonic'; this.recoveries = 0; this.interrupted = false; this.lastSaved = 0
    const saved = restore && id ? Number(read(positionKey(id)) || 0) : 0
    this.pendingPosition = saved > 0 && Number.isFinite(saved) ? saved : null
    this.update({ playing: false, currentTime: this.pendingPosition || 0, duration: (next.now_playing?.duration_ms || 0) / 1000 })
    media.metadata(next.now_playing); media.clearPosition(); this.lastPositionPublish = 0
    this.log('source-change', { hasTrack: !!id }); this.audioInventory('source-change')
    if (id && this.holding) { this.pendingPosition = this.pendingPosition ?? 0; this.publishPosition(true); return }
    if (id && !this.bufferWanted) audio.src = this.streamUrl()
    else { this.clearHold(); audio.pause(); audio.removeAttribute('src'); if (!id) media.playbackState('none') }
    audio.load()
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
    const generation = ++this.generation; this.reconcilingGeneration = null; this.refreshId++
    this.optimisticResume = immediateResume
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
  private enqueue(action: Action, generation: number | null, kind: string): Promise<PlayerState> {
    const epoch = this.epoch; const previousId = this.itemId; const wanted = this.state.wantsPlay; this.pending++
    if (generation !== null) this.transportPending++
    this.refreshId++
    const execute = async () => {
      if (!this.active || epoch !== this.epoch) throw new Error('Playback session closed')
      const next = await action()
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
        this.optimisticResume = false
        const changed = this.itemId !== (next.now_playing?.id || '')
        if (changed) this.loadTrack(next)
        else media.metadata(next.now_playing)
        if (!next.now_playing || !next.is_playing) {
          this.intent(false); this.localPause(false)
          if (!next.now_playing || kind === 'ended' || kind === 'stop') { this.restoreStream(); this.audio?.pause() } else if (this.hasActivated && this.itemId && kind !== 'stop') this.hold('paused-response')
          if (kind === 'stop') { media.metadata(null); media.clearPosition(); media.playbackState('none') }
        } else if (this.state.wantsPlay) {
          if (kind === 'ended' && !changed && this.audio) { if (this.holding) this.pendingPosition = 0; else this.audio.currentTime = 0 }
          if (this.holding || this.audio?.paused || changed || !this.state.playing) this.tryPlay()
          else { media.playbackState('playing'); this.startWatchdog() }
        } else {
          this.localPause(kind !== 'stop')
        }
        this.update({ transportBusy: false, loading: false }); this.publishPlayer()
      }
      this.log('response', { kind, generation }); this.audioInventory(`response-${kind}`)
      return next
    }, error => {
      if (this.active && epoch === this.epoch) {
        this.pending--; if (generation !== null) this.transportPending--
        if ((generation === null && !this.transportPending) || generation === this.generation) {
          const uncertain = generation !== null && wanted && ['ended', 'next', 'previous', 'selection'].includes(kind) && (error instanceof TypeError || /failed to fetch|network error|load failed/i.test(message(error)))
          this.optimisticResume = false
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
        if (this.itemId !== previousId && this.state.playing) { this.update({ transportBusy: false, error: '' }); return }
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
    this.restoreStream(); this.releaseRetainedAudio(); const gen = this.beginTransport(false, 'stop')
    return this.enqueue(api.pause, gen, 'stop')
  }
  next = () => this.transition(api.next, this.state.wantsPlay, 'next')
  previous = () => this.transition(api.previous, this.state.wantsPlay, 'previous')
  private transition(action: Action, wantsPlay: boolean, kind: string) {
    if (wantsPlay) this.hasActivated = true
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
    if (this.bufferWanted && !this.bufferAttempted) { void this.prepareBuffer(); return }
    if (this.bufferRequest) return
    this.restoreStream()
    if (!audio.getAttribute('src') || (this.bufferUrl && audio.getAttribute('src') !== this.bufferUrl)) { audio.src = this.bufferUrl || this.streamUrl(); audio.load() }
    const gen = this.generation; const source = this.sourceGeneration
    this.starting = true; this.waitingSince = Date.now(); this.startWatchdog(); media.configureAudioSession()
    this.log('play-attempt')
    void audio.play().then(() => {
      if (gen !== this.generation || source !== this.sourceGeneration) return
      this.starting = false
      if (!this.state.wantsPlay) { audio.pause(); return }
      if (!this.transportPending) { this.update({ playing: true }); media.playbackState('playing') }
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
  setRepeat = (repeat: boolean) => { if (this.audio && !this.holding) this.audio.loop = repeat; write('helix.repeatTrack', repeat ? '1' : '0'); this.update({ repeat }) }
  private startWatchdog() {
    if (this.watchdog !== undefined) return
    this.lastMoveAt = Date.now(); this.lastMovePos = this.audio?.currentTime || 0
    this.watchdog = window.setInterval(() => this.checkProgress(), 2000)
  }
  private stopWatchdog() { window.clearInterval(this.watchdog); this.watchdog = undefined }
  private checkProgress() {
    const audio = this.audio
    if (!audio || this.holding || !this.state.wantsPlay || this.transportPending || this.recoveryCleanup || audio.ended) return
    if (Math.abs(audio.currentTime - this.lastMovePos) > 0.2) { this.lastMovePos = audio.currentTime; this.lastMoveAt = Date.now(); this.waitingSince = 0; this.recoveries = 0; return }
    // Unlike Refaudio's local blobs, Helix streams can legitimately stall.
    if (audio.seeking) { this.lastMoveAt = Date.now(); return }
    if (!audio.paused && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
      if (!this.waitingSince) this.waitingSince = Date.now()
      if (Date.now() - this.waitingSince >= 30000) { this.waitingSince = 0; this.recover('buffer-timeout') }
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
    this.recoveries++; this.waitingSince = 0; this.log('recover', { reason, attempt: this.recoveries, ...this.bufferDetails() })
    this.starting = false; this.stopWatchdog()
    const gen = this.generation; const source = ++this.sourceGeneration
    this.pendingPosition = audio.currentTime > 0.25 ? audio.currentTime : this.pendingPosition
    media.configureAudioSession(); audio.pause(); this.update({ playing: false })
    let timeout: number | undefined
    const cleanup = () => { window.clearTimeout(timeout); audio.removeEventListener('loadedmetadata', ready); audio.removeEventListener('error', failed) }
    const ready = () => { this.cancelRecovery(); if (gen === this.generation && source === this.sourceGeneration && this.state.wantsPlay) this.tryPlay() }
    const failed = () => { this.cancelRecovery(); if (gen === this.generation && source === this.sourceGeneration) this.recover('reload-error') }
    this.recoveryCleanup = cleanup
    audio.addEventListener('loadedmetadata', ready); audio.addEventListener('error', failed)
    if (this.bufferUrl && (reason === 'media-error' || reason === 'play-rejected' || reason === 'reload-error' || reason === 'buffer-timeout')) {
      const url = this.bufferUrl; this.bufferUrl = ''; audio.src = this.streamUrl(); URL.revokeObjectURL(url)
      this.log('buffer-decode-fallback', { reason })
    }
    // Recovery-only timeout: streams may legitimately need longer than local blobs.
    timeout = window.setTimeout(failed, 15000)
    audio.load()
  }
}
export const pwaPlayback = new PwaPlayback()
