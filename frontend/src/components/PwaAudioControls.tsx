import { useSyncExternalStore } from 'react'
import { pwaPlayback } from '../playback/PwaPlayback'

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`
}

export function usePwaAudioState() {
  return useSyncExternalStore(pwaPlayback.subscribe, pwaPlayback.getSnapshot)
}

export function PwaAudioControls() {
  const state = usePwaAudioState()
  return <div className="audio-player">
    <div className="scrub-row">
      <span>{formatTime(state.currentTime)}</span>
      <input aria-label="Playback position" className="scrub-input" type="range" min="0" max={state.duration || 0} step="1"
        value={Math.min(state.currentTime, state.duration || state.currentTime)} disabled={!state.player?.now_playing || !state.duration}
        onChange={event => pwaPlayback.seek(Number(event.currentTarget.value))} />
      <span>{formatTime(state.duration)}</span>
    </div>
    <div className="volume-row">
      <span>Volume</span>
      <input aria-label="Volume" className="volume-input" type="range" min="0" max="1" step="0.01" value={state.volume}
        onChange={event => pwaPlayback.setVolume(Number(event.currentTarget.value))} />
    </div>
    {state.error ? <div className="audio-error">{state.error}</div> : null}
  </div>
}
