import { useSyncExternalStore } from 'react'
import { pwaPlayback } from '../playback/PwaPlayback'

// No audio elements, effects, or backend callbacks are owned by React.
export function usePwaPlayer() {
  const state = useSyncExternalStore(pwaPlayback.subscribe, pwaPlayback.getSnapshot)
  return {
    player: state.player, loading: state.loading, error: state.error,
    audioIntent: state.audioIntent, transportBusy: state.transportBusy,
    refresh: pwaPlayback.refresh, run: pwaPlayback.run,
    setPlayer: pwaPlayback.setPlayer, setError: pwaPlayback.setError,
  }
}
