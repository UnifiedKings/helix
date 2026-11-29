import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import type { QueueItem } from '../api/types'

export function MobileTrackDetails({ track, stationName }: { track: QueueItem; stationName?: string }) {
  // A keyed child isolates asynchronous status changes from subsequent tracks.
  return <TrackDetails key={track.id} track={track} stationName={stationName}/>
}
function TrackDetails({ track, stationName }: { track: QueueItem; stationName?: string }) {
  const local = Boolean(track.subsonic_song_id || track.source?.toLowerCase() === 'subsonic')
  const [status, setStatus] = useState<'unknown' | 'available' | 'missing' | 'queued'>(local ? 'available' : 'unknown')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    if (local) { setStatus('available'); return }
    void api.resolveSubsonicSongs([{key: track.id, title: track.title, artist: track.artist, album: track.album, duration_ms: track.duration_ms, yt_video_id: track.yt_video_id}]).then(payload => {
      if (active) setStatus(previous => previous === 'queued' ? previous : payload.songs[track.id]?.available ? 'available' : 'missing')
    }).catch(() => { /* Unknown is not evidence of absence. */ })
    return () => { active = false }
  }, [local, track.id, track.title, track.artist, track.album, track.duration_ms, track.yt_video_id])
  async function add() {
    if (busy || status !== 'missing') return
    setBusy(true); setError('')
    try { await api.addSongToSubsonic(track); setStatus('queued') }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not add song') }
    finally { setBusy(false) }
  }
  return <div className="mobile-track-details">
    {status === 'available' ? <span className="mobile-library-status">✓ In Subsonic</span> : status === 'missing' ? <button className="mobile-subsonic-action" type="button" onClick={() => void add()} disabled={busy}>{busy ? 'Adding…' : '＋ Add to Subsonic'}</button> : status === 'queued' ? <span>Queued for Subsonic</span> : null}
    {error ? <span role="alert">{error}</span> : null}
    {stationName ? <div className="mobile-track-queue"><Link to="/stations">{stationName}</Link></div> : null}
  </div>
}
