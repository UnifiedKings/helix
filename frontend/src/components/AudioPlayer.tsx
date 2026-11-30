import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { AudioIntent, PlayerState } from '../api/types'
import type { AudioRunMode } from '../hooks/usePlayer'
import { useMediaSession, publishPlaybackState, publishPosition } from '../hooks/useMediaSession'
import { MediaDiagnostics, traceMedia } from '../hooks/mediaDiagnostics'

type Props = {
  player: PlayerState | null
  audioIntent: AudioIntent
  onStateChange: (player: PlayerState) => void
  repeatTrack?: boolean
  onLocalPlayingChange?: (playing: boolean) => void
  onError?: (message: string) => void
  run?: (action: () => Promise<PlayerState>, audioMode?: AudioRunMode) => Promise<PlayerState>
}

function streamUrl(queueItemId: string) { return `/api/stream/${encodeURIComponent(queueItemId)}` }
function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`
}
function positionKey(id: string) { return `helix.playback.position.${id}` }
function readSavedPosition(id: string) {
  const parsed = Number(window.localStorage.getItem(positionKey(id)))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}
function savePosition(id: string, seconds: number) {
  if (id && Number.isFinite(seconds) && seconds >= 0) window.localStorage.setItem(positionKey(id), String(seconds))
}
function clearPosition(id: string) { if (id) window.localStorage.removeItem(positionKey(id)) }

export function AudioPlayer({ player, audioIntent, onStateChange, repeatTrack = false, onLocalPlayingChange, onError, run }: Props) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const currentItemIdRef = useRef('')
  const pendingRestoreRef = useRef(0)
  const lastIntentIdRef = useRef(0)
  const continueAfterEndedRef = useRef(false)
  const playAttemptRef = useRef(0)
  const retryCleanupRef = useRef<(() => void) | null>(null)
  const endedItemRef = useRef('')
  const fallbackAdvanceRef = useRef<{ id: string; intent: number } | null>(null)
  const latestIntentRef = useRef(audioIntent)
  latestIntentRef.current = audioIntent
  const [audioError, setAudioError] = useState('')
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(() => {
    const saved = window.localStorage.getItem('helix.volume')
    const parsed = saved === null ? Number.NaN : Number(saved)
    return Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0.85
  })
  useEffect(() => {
    if (window.localStorage.getItem('helix.volume') !== null) return
    let cancelled = false
    void api.userSettings().then(prefs => {
      if (!cancelled) setVolume(Math.max(0, Math.min(1, prefs.settings.playback_default_volume)))
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [])
  const now = player?.now_playing ?? null
  const nowId = now?.id ?? ''

  function cancelPlayAttempt() {
    playAttemptRef.current += 1
    retryCleanupRef.current?.()
    retryCleanupRef.current = null
  }
  function attemptPlayback(audio: HTMLAudioElement, itemId: string) {
    cancelPlayAttempt()
    const attemptId = playAttemptRef.current
    const current = () => attemptId === playAttemptRef.current && currentItemIdRef.current === itemId && audioRef.current === audio
    let retried = false
    let timer: number | null = null
    let waiting = false
    const cleanup = () => {
      if (timer !== null) window.clearTimeout(timer)
      timer = null
      audio.removeEventListener('canplay', retryReady)
      if (retryCleanupRef.current === cleanup) retryCleanupRef.current = null
    }
    function retryReady() { if (waiting) retry('readiness') }
    function retry(reason: 'readiness' | 'timer') {
      if (!current() || retried || !waiting) return
      retried = true; waiting = false; cleanup(); start(reason)
    }
    function start(reason: 'immediate' | 'readiness' | 'timer') {
      if (!current()) return
      traceMedia('engine-play-attempt', audio, { readiness: reason === 'readiness', fallback: reason === 'timer' })
      void audio.play().then(() => {
        if (!current()) return
        cleanup()
        continueAfterEndedRef.current = true
        endedItemRef.current = ''
        onLocalPlayingChange?.(true)
        if (run) { publishPlaybackState(true); publishPosition(audio) }
      }).catch((err: unknown) => {
        if (!current()) return
        const name = err instanceof DOMException ? err.name : ''
        if (!retried && (name === 'AbortError' || name === 'NotAllowedError')) {
          waiting = true; retryCleanupRef.current = cleanup
          audio.addEventListener('canplay', retryReady)
          timer = window.setTimeout(() => retry('timer'), 250)
          return
        }
        cleanup(); continueAfterEndedRef.current = false
        const message = err instanceof Error ? err.message : 'Browser blocked audio playback'
        setAudioError(message); onError?.(message)
        onLocalPlayingChange?.(false)
        if (run) publishPlaybackState(false)
      })
    }
    start('immediate')
  }
  useEffect(() => () => { cancelPlayAttempt() }, [])

  // Select the source and consume the playback intent in the same effect.
  // An automatic advance uses exactly the same path as a manual selection.
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    const freshIntent = audioIntent.id !== 0 && audioIntent.id !== lastIntentIdRef.current
    const fallback = fallbackAdvanceRef.current
    const fallbackPlay = !freshIntent && fallback?.id === nowId && fallback.intent === audioIntent.id
    if (freshIntent || fallbackPlay) fallbackAdvanceRef.current = null
    if (!nowId) {
      currentItemIdRef.current = ''; cancelPlayAttempt(); audio.pause()
      continueAfterEndedRef.current = false; endedItemRef.current = ''
      audio.removeAttribute('src'); audio.load(); setCurrentTime(0); setDuration(0)
      onLocalPlayingChange?.(false)
      if (freshIntent) lastIntentIdRef.current = audioIntent.id
      return
    }
    if (currentItemIdRef.current !== nowId) {
      currentItemIdRef.current = nowId; cancelPlayAttempt()
      // A source-change pause must not cancel a new explicit play intent.
      continueAfterEndedRef.current = false
      audio.pause(); audio.src = streamUrl(nowId)
      pendingRestoreRef.current = freshIntent || fallbackPlay ? 0 : readSavedPosition(nowId)
      audio.load(); setCurrentTime(pendingRestoreRef.current); setDuration(0)
      onLocalPlayingChange?.(false)
    }
    if (!freshIntent && !fallbackPlay) return
    if (freshIntent) lastIntentIdRef.current = audioIntent.id
    if (freshIntent && audioIntent.action === 'pause') {
      cancelPlayAttempt(); continueAfterEndedRef.current = false; audio.pause()
      onLocalPlayingChange?.(false); if (run) publishPlaybackState(false)
      return
    }
    if (fallbackPlay || audioIntent.action === 'play') {
      setAudioError(''); attemptPlayback(audio, nowId)
    }
  }, [audioIntent, nowId, onError, onLocalPlayingChange])
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    audio.volume = volume; window.localStorage.setItem('helix.volume', String(volume))
  }, [volume])

  async function handleEnded() {
    const audio = audioRef.current
    const endedItemId = currentItemIdRef.current
    if (!audio?.ended || !endedItemId || endedItemRef.current === endedItemId) return
    endedItemRef.current = endedItemId
    const shouldContinue = continueAfterEndedRef.current
    const endedIntentId = latestIntentRef.current.id
    clearPosition(endedItemId); onLocalPlayingChange?.(false)
    try {
      setAudioError('')
      traceMedia('engine-ended', audio, { shouldContinue })
      if (run) {
        // The shared desktop command path suppresses socket updates while the
        // HTTP request is pending and emits a fresh, accepted playback intent.
        // Never manually load a second source or retry this non-idempotent POST.
        await run(api.ended, shouldContinue ? 'play' : 'pause')
        return
      }
      const next = await api.ended()
      if (!audioRef.current || latestIntentRef.current.id !== endedIntentId) return
      if (currentItemIdRef.current !== endedItemId && currentItemIdRef.current !== next.now_playing?.id) return
      if (shouldContinue && next.is_playing && next.now_playing && next.now_playing.id !== endedItemId) {
        fallbackAdvanceRef.current = { id: next.now_playing.id, intent: endedIntentId }
      } else {
        continueAfterEndedRef.current = false; audioRef.current.pause()
      }
      onStateChange(next)
    } catch (err) {
      if (!audioRef.current || latestIntentRef.current.id !== endedIntentId) return
      const message = err instanceof Error ? err.message : 'Could not advance playback'
      setAudioError(message); onError?.(message)
    }
  }
  function handleError() {
    const audio = audioRef.current
    if (!audio || !currentItemIdRef.current || !audio.currentSrc || !audio.error) return
    cancelPlayAttempt(); continueAfterEndedRef.current = false
    const message = `Audio playback error ${audio.error.code}`
    setAudioError(message); onError?.(message); onLocalPlayingChange?.(false)
    if (run) publishPlaybackState(false)
  }
  function seek(seconds: number) {
    const audio = audioRef.current
    if (!audio || !Number.isFinite(seconds)) return
    audio.currentTime = seconds; setCurrentTime(seconds); savePosition(currentItemIdRef.current, seconds)
    if (run) publishPosition(audio)
  }
  useMediaSession({
    enabled: Boolean(run), track: now, audio: () => audioRef.current,
    onSeek: seconds => {
      const audio = audioRef.current
      if (audio && Number.isFinite(audio.duration) && audio.duration > 0) seek(Math.max(0, Math.min(audio.duration, seconds)))
    },
    onTransport: action => {
      if (!run || !nowId) return
      const cmd = action === 'pause' || action === 'stop' ? api.pause : action === 'play' ? api.resume : action === 'nexttrack' ? api.next : api.previous
      const mode = action === 'pause' || action === 'stop' ? 'pause' : action === 'play' || player?.is_playing || (audioRef.current && !audioRef.current.paused) ? 'play' : 'pause'
      void run(cmd, mode).catch(error => traceMedia('os-command-error', audioRef.current, { message: String(error) }))
    },
  })
  return (
    <div className="audio-player">
      {run ? <MediaDiagnostics audioRef={audioRef} /> : null}
      <audio ref={audioRef} preload="auto" loop={repeatTrack} onEnded={handleEnded} onError={handleError}
        onPause={event => {
          // Pause events are asynchronous: ignore stale events after play()
          // and the browser's own end-of-track pause. Explicit pause is
          // already handled by the intent effect above.
          if (!event.currentTarget.paused || event.currentTarget.ended) return
          onLocalPlayingChange?.(false)
          if (run) publishPlaybackState(false)
        }}
        onPlay={event => {
          if (event.currentTarget.paused) return
          continueAfterEndedRef.current = true; onLocalPlayingChange?.(true)
          if (run) publishPlaybackState(true)
        }}
        onLoadedMetadata={event => {
          const audio = event.currentTarget
          const mediaDuration = audio.duration || 0
          setDuration(mediaDuration)
          const savedPosition = pendingRestoreRef.current
          const safePosition = mediaDuration > 0 ? Math.min(savedPosition, Math.max(0, mediaDuration - 3)) : savedPosition
          if (safePosition > 0) { audio.currentTime = safePosition; setCurrentTime(safePosition) }
          pendingRestoreRef.current = 0
          if (run) publishPosition(audio)
        }}
        onTimeUpdate={event => {
          const seconds = event.currentTarget.currentTime || 0
          setCurrentTime(seconds); savePosition(currentItemIdRef.current, seconds)
          if (run) publishPosition(event.currentTarget)
        }} />
      <div className="scrub-row">
        <span>{formatTime(currentTime)}</span>
        <input aria-label="Playback position" className="scrub-input" type="range" min="0" max={duration || 0} step="1" value={Math.min(currentTime, duration || currentTime)} disabled={!nowId || !duration} onChange={event => seek(Number(event.target.value))} />
        <span>{formatTime(duration)}</span>
      </div>
      <div className="volume-row">
        <span>Volume</span>
        <input aria-label="Volume" className="volume-input" type="range" min="0" max="1" step="0.01" value={volume} onChange={event => setVolume(Number(event.target.value))} />
      </div>
      {audioError ? <div className="audio-error">{audioError}</div> : null}
    </div>
  )
}
