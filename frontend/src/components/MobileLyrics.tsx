import { useEffect, useMemo, useRef, useState } from 'react'
import type { QueueItem } from '../api/types'
type LyricsResponse = { found: boolean; instrumental: boolean; plain_lyrics: string; lines: {time_ms: number; text: string}[] }
export function MobileLyrics({track, position}: {track: QueueItem; position: number}) {
  const [payload, setPayload] = useState<LyricsResponse | null>(null)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'synced' | 'plain'>('synced')
  const scroller = useRef<HTMLDivElement>(null)
  const activeLine = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({title: track.title, artist: track.artist})
    if (track.album) params.set('album', track.album)
    if (track.duration_ms && track.duration_ms > 0) params.set('duration_ms', String(Math.round(track.duration_ms)))
    setPayload(null); setError('')
    void fetch(`/api/lyrics?${params}`, {credentials: 'include', signal: controller.signal}).then(async response => {
      if (!response.ok) throw new Error('Could not load lyrics')
      return await response.json() as LyricsResponse
    }).then(data => { if (!controller.signal.aborted) {setPayload(data); setMode(data.lines?.length ? 'synced' : 'plain')} }).catch(() => {if (!controller.signal.aborted) setError('Could not load lyrics')})
    return () => controller.abort()
  }, [track.id, track.title, track.artist, track.album, track.duration_ms])
  const lines = useMemo(() => (payload?.lines ?? []).filter(line => line.text.trim()).sort((a,b) => a.time_ms-b.time_ms), [payload])
  let active = -1
  for (let i=0;i<lines.length;i++) { if (lines[i].time_ms <= position*1000+120) active=i; else break }
  useEffect(() => {
    const box = scroller.current, line = activeLine.current
    if (mode !== 'synced' || !box || !line) return
    const top = line.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - (box.clientHeight-line.offsetHeight)/2
    box.scrollTo({top: Math.max(0,top), behavior: 'auto'})
  }, [active, mode, lines])
  return <section className="mobile-lyrics-stage" aria-label="Lyrics">
    <header className="mobile-lyrics-header"><div className="mobile-lyrics-track"><strong>{track.title}</strong><span>{track.artist}</span></div><div className="mobile-lyrics-tabs">{lines.length > 0 && <button type="button" aria-pressed={mode==='synced'} onClick={()=>setMode('synced')}>Synced</button>}{payload?.plain_lyrics?.trim() && <button type="button" aria-pressed={mode==='plain'} onClick={()=>setMode('plain')}>Plain</button>}</div></header>
    <div className={`mobile-lyrics-scroll${mode === 'synced' && lines.length ? ' is-synced' : ''}`} ref={scroller}>
      {error ? <p>{error}</p> : !payload ? <p>Finding lyrics…</p> : payload.instrumental ? <p>Instrumental track</p> : !payload.found ? <p>No lyrics found for this track.</p> : mode==='synced' ? lines.map((line,i)=><p key={`${line.time_ms}-${i}`} ref={i===active ? activeLine : undefined} className={i===active?'active':''}>{line.text}</p>) : <div className="mobile-lyrics-plain">{payload.plain_lyrics}</div>}
    </div>
    {payload?.found && <small>Lyrics from LRCLIB</small>}
  </section>
}
