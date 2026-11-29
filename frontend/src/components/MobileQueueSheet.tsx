import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../api/client'
import type { PlayerState, QueueItem, UserSettingsPayload } from '../api/types'
import { Artwork } from './Artwork'

type Props = {
  player: PlayerState | null
  refresh: () => Promise<void>
  run: (action: () => Promise<PlayerState>, audioMode?: 'play' | 'pause' | 'none') => Promise<PlayerState>
  open: boolean
  offset: number | null
  handle: ReactNode
}
const EMPTY: QueueItem[] = []
const ids = (items: QueueItem[]) => items.map(item => item.id).join('|')
function move(items: QueueItem[], from: number, to: number) {
  const result = [...items]
  result.splice(to, 0, result.splice(from, 1)[0])
  return result
}

export function MobileQueueSheet({ player, refresh, run, open, offset, handle }: Props) {
  const queue = player?.queue ?? EMPTY
  const currentId = player?.now_playing?.id ?? queue[player?.current_index ?? -1]?.id
  const [renderRows, setRenderRows] = useState(open || offset !== null)
  const [draft, setDraft] = useState<QueueItem[] | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showPlayingIndicator, setShowPlayingIndicator] = useState(true)
  const [reduceMotion, setReduceMotion] = useState(false)
  useEffect(() => {
    let cancelled = false, updated = false
    const apply = (payload: UserSettingsPayload) => {
      setShowPlayingIndicator(payload.settings.queue_show_playing_indicator !== false)
      setReduceMotion(Boolean(payload.settings.appearance_reduce_motion))
    }
    const listener = (event: Event) => { updated = true; apply((event as CustomEvent<UserSettingsPayload>).detail) }
    window.addEventListener('helix-user-settings-updated', listener)
    void api.userSettings().then(payload => { if (!cancelled && !updated) apply(payload) }).catch(() => {})
    return () => { cancelled = true; window.removeEventListener('helix-user-settings-updated', listener) }
  }, [])
  const list = useRef<HTMLDivElement>(null)
  const nowAnchor = useRef<HTMLElement>(null)
  const positioned = useRef(false)
  const latest = useRef(queue); latest.current = queue
  const latestCurrent = useRef(currentId); latestCurrent.current = currentId
  const pending = useRef(false)
  const drag = useRef<{ id: string; pointer: number; original: string; current?: string; items: QueueItem[]; x: number; y: number } | null>(null)
  const frame = useRef<number>(0)
  const items = draft ?? queue
  const currentIndex = items.findIndex(item => item.id === currentId)
  const current = items[currentIndex]
  const upcoming = items.slice(currentIndex + 1)
  const earlier = currentIndex > 0 ? items.slice(0, currentIndex) : []
  const station = player?.active_station
  const stationActive = Boolean(player?.active_station_id || station)
  const totalMinutes = Math.round(queue.reduce((total, item) => total + (item.duration_ms ?? 0), 0) / 60000)

  // Position only on opening, not on every track update: browsing earlier
  // tracks must not be interrupted by playback or queue refreshes.
  useLayoutEffect(() => {
    if (!open && offset === null) { positioned.current = false; return }
    if (!renderRows || positioned.current || !list.current) return
    const el = list.current
    const anchor = nowAnchor.current
    if (!anchor && currentId) return
    el.scrollTop = anchor ? el.scrollTop + anchor.getBoundingClientRect().top - el.getBoundingClientRect().top : 0
    positioned.current = true
  }, [open, offset, renderRows, currentId])

  function stopFrame() { if (frame.current) cancelAnimationFrame(frame.current); frame.current = 0 }
  function cancelDrag() { stopFrame(); drag.current = null; setDragging(null); if (!pending.current) setDraft(null) }
  useEffect(() => { if (!open) { cancelDrag(); setError('') } }, [open])
  useEffect(() => {
    if (open || offset !== null) { setRenderRows(true); return }
    const timer = window.setTimeout(() => setRenderRows(false), 280)
    return () => window.clearTimeout(timer)
  }, [open, offset !== null])
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current) }, [])

  async function commit(next: QueueItem[], original: string, originalCurrent?: string) {
    if (pending.current || original === ids(next)) { setDraft(null); return }
    if (ids(latest.current) !== original || latestCurrent.current !== originalCurrent) {
      setDraft(null); setError('The queue changed while reordering. Please try again.'); return
    }
    pending.current = true; setBusy(true); setError(''); setDraft(next)
    try { await run(() => api.reorderQueue(next.map(item => item.id)), 'none') }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not reorder queue'); try { await refresh() } catch { /* retain error */ } }
    finally { pending.current = false; setBusy(false); setDraft(null) }
  }
  function moveTarget() {
    const d = drag.current
    if (!d) return
    const target = document.elementFromPoint(d.x, d.y)?.closest<HTMLElement>('[data-mobile-queue-id]')
    const from = d.items.findIndex(item => item.id === d.id)
    const to = d.items.findIndex(item => item.id === target?.dataset.mobileQueueId)
    const current = d.items.findIndex(item => item.id === d.current)
    if (from < 0 || to < 0 || from === to || to === current || (from < current) !== (to < current)) return
    const rect = target!.getBoundingClientRect()
    if (from < to ? d.y < rect.top + rect.height / 2 : d.y > rect.top + rect.height / 2) return
    d.items = move(d.items, from, to); setDraft(d.items)
  }
  function scrollFrame() {
    const d = drag.current, el = list.current
    if (!d || !el) { frame.current = 0; return }
    const rect = el.getBoundingClientRect()
    const speed = d.y < rect.top + 44 ? -Math.min(12, (rect.top + 44 - d.y) / 3) : d.y > rect.bottom - 44 ? Math.min(12, (d.y - rect.bottom + 44) / 3) : 0
    if (speed) { el.scrollTop += speed; moveTarget() }
    frame.current = requestAnimationFrame(scrollFrame)
  }
  function startDrag(event: ReactPointerEvent<HTMLButtonElement>, id: string) {
    if (event.button !== 0 || pending.current || drag.current || busy) return
    list.current?.setPointerCapture(event.pointerId)
    drag.current = { id, pointer: event.pointerId, original: ids(queue), current: currentId, items: [...queue], x: event.clientX, y: event.clientY }
    setDragging(id); setError(''); frame.current = requestAnimationFrame(scrollFrame)
  }
  function finishDrag(event: ReactPointerEvent<HTMLDivElement>, cancelled = false) {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId) return
    stopFrame(); drag.current = null; setDragging(null)
    if (cancelled) setDraft(null); else void commit(d.items, d.original, d.current)
  }
  async function remove(id: string) {
    if (busy || drag.current || pending.current) return
    setBusy(true); setError('')
    try { await api.removeQueueItem(id); await refresh() }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not remove track'); try { await refresh() } catch { /* retain error */ } }
    finally { setBusy(false) }
  }
  async function clear() {
    if (busy || drag.current || pending.current) return
    setBusy(true); setError('')
    try { await run(() => api.clearQueue(), 'pause') }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not clear queue') }
    finally { setBusy(false) }
  }
  function jump(id: string) {
    if (busy || drag.current || pending.current) return
    const index = latest.current.findIndex(item => item.id === id)
    if (index >= 0) void run(() => api.jump(index), 'play').catch(err => setError(String(err)))
  }
  function row(item: QueueItem, active = false) {
    return <div key={item.id} data-mobile-queue-id={item.id} className={`mq-row${active ? ' mq-current' : ''}${dragging === item.id ? ' mq-dragging' : ''}`}>
      <button className="mq-track" type="button" aria-current={active ? "true" : undefined} onClick={() => jump(item.id)} disabled={busy || Boolean(dragging)} aria-label={`Play ${item.title}`}>
        <Artwork src={item.art_url} alt={item.title} size="sm" {...(active ? {trackId:item.id, artist:item.artist, album:item.album, subsonicSongId:item.subsonic_song_id} : {})}/>
        <span className="mq-copy"><strong>{item.title}</strong><small>{item.artist}</small></span>
      </button>
      {active ? <span className={`mq-playing ${player?.is_playing ? 'is-playing' : 'is-paused'}${reduceMotion ? ' is-reduced-motion' : ''}`} hidden={!showPlayingIndicator} role="img" aria-label={player?.is_playing ? 'Playing' : 'Current track, paused'}><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /></span> : null}
      <button type="button" className="mq-remove" aria-label={`Remove ${item.title}`} disabled={busy || Boolean(dragging)} onClick={() => void remove(item.id)}>×</button>
      {!active ? <button type="button" className="mq-grip" aria-label={`Reorder ${item.title}; drag or use up and down arrows`} disabled={busy} onPointerDown={e => startDrag(e,item.id)} onKeyDown={e => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault(); if (busy || drag.current) return
        const from=queue.findIndex(q=>q.id===item.id), to=from+(e.key==='ArrowUp'?-1:1), c=queue.findIndex(q=>q.id===currentId)
        if(from>=0 && to>=0 && to<queue.length && to!==c && (from<c)===(to<c)) void commit(move(queue,from,to),ids(queue),currentId)
      }}>⠿</button> : null}
    </div>
  }
  return <aside id="mobile-queue-sheet" className={`mobile-queue-sheet${open ? ' mq-open' : ''}${offset !== null ? ' mq-gesture' : ''}`} style={offset !== null ? {transform:`translateY(${offset}px)`} : undefined} aria-label="Playback queue" aria-hidden={!open}>
    <header className="mq-header">{handle}<div className="mq-heading"><h2>Queue</h2><button type="button" className="mq-clear" disabled={busy || Boolean(dragging) || (!queue.length && !stationActive)} onClick={() => void clear()}>Clear</button></div></header>
    {stationActive ? <div className="mq-station">Station radio <strong>{station?.name || 'Station radio'}</strong></div> : null}
    {error ? <div className="mq-error" role="alert">{error}</div> : null}
    <div className="mq-list" ref={list} onPointerMove={e => { const d=drag.current; if(d?.pointer===e.pointerId){d.x=e.clientX;d.y=e.clientY;moveTarget()} }} onPointerUp={e => finishDrag(e)} onPointerCancel={e => finishDrag(e,true)} onLostPointerCapture={e => finishDrag(e,true)}>
      {renderRows && earlier.length ? <section className="mq-earlier"><div className="mq-section-heading"><h3>Earlier in queue</h3><span>{earlier.length} songs</span></div>{earlier.map(item => row(item))}</section> : null}
      {renderRows && current ? <section ref={nowAnchor} className="mq-now"><h3>Now playing</h3>{row(current,true)}</section> : null}
      <div className="mq-section-heading"><h3>Up next</h3><span>{upcoming.length} songs</span></div>
      {renderRows ? upcoming.map(item => row(item)) : null}
      {!upcoming.length ? <p className="mq-empty">{queue.length ? 'No upcoming tracks.' : 'Nothing queued right now.'}</p> : null}
    </div>
    <footer className="mq-summary">{queue.length} songs · {totalMinutes >= 60 ? `${Math.floor(totalMinutes/60)} hr ${totalMinutes%60} min` : `${totalMinutes} min`}</footer>
  </aside>
}
