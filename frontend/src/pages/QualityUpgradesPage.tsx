import { useCallback, useEffect, useMemo, useState, useRef, useLayoutEffect, useId, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { QualityProfilesEditor } from '../components/QualityProfilesEditor'
import { QualitySearchLimits } from '../components/QualitySearchLimits'
import { useMobileBrowse, MobileMoreMenu, MobileActionList, type BrowseAction } from '../components/MobileBrowseActions'
import '../styles/quality-upgrades.css'
import '../styles/quality-library-reconciliation.css'
import '../styles/quality-profiles.css'
import '../styles/quality-upgrades-phase2.css'
import '../styles/quality-upgrades-queue-fix.css'
import '../styles/quality-history.css'
import '../styles/mobile-quality.css'

type Quality = { codec: string; bitrate: number; sample_rate: number; bit_depth: number }
type Job = { id: string; title: string; artist: string; album: string; art_url?: string; status: string; attempts: number; best_match_score: number; last_error: string; last_search_at?: string | null; next_search_at?: string | null; upgraded_at?: string | null; reverted_at?: string | null; completion_source: string; original: Quality; current: Quality }
type Event = { id: string; event: string; message: string; data_json: string; created_at: string }
type Audit = { job: Job; provenance: string; fingerprinted: boolean; active_search_id: string; events: Event[] }
type Tab = 'overview' | 'profiles' | 'search' | 'history'
type ScanReport = { status: string; scanned_at?: string; files_examined?: number; existing_upgrade_jobs?: number; newly_enrolled?: number; below_target?: number; target_satisfied?: number; reactivated?: number; upgrade_deferred?: number; ownership_unverified?: number; untracked_library_files?: number; unmatched_import_intents?: number; ambiguous_imports?: number; scan_truncated?: boolean; message?: string }
type Target = { label: string; profile_name: string }
type BadReport = { job_id: string; reason: string; reported_at: string }
type HistoricalRecord = { kind: 'legacy' | 'profile' | 'not_recorded'; profile: string | null; original: Quality | null; result: Quality | null; completed_at?: string | null }
const filters = ['all', 'pending', 'searching', 'waiting_search', 'waiting_peer', 'no_match', 'upgraded', 'satisfied', 'reverting', 'failed', 'dormant', 'externally_modified', 'reverted']
const busyStatuses = new Set(['searching', 'waiting_search', 'waiting_peer', 'downloading', 'validating', 'tagging', 'replacing', 'reverting'])
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'include', ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } })
  const text = await response.text()
  if (!response.ok) { let detail = text; try { detail = JSON.parse(text).detail ?? text } catch { /* plain text */ } throw new Error(detail || `HTTP ${response.status}`) }
  return text ? JSON.parse(text) as T : undefined as T
}
function dateTime(value?: string | null) { if (!value) return '—'; const date = new Date(/Z$|[+-]\d\d:?\d\d$/.test(value) ? value : value + 'Z'); return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString() }
function quality(value: Quality) { if (!value?.codec) return 'Waiting for library copy'; const bits = [value.codec.toUpperCase()]; if (value.bit_depth) bits.push(`${value.bit_depth}-bit`); if (value.sample_rate) bits.push(`${value.sample_rate / 1000} kHz`); if (value.bitrate && !['flac', 'alac', 'wav', 'aiff', 'aif'].includes(value.codec.toLowerCase())) bits.push(`${Math.round(value.bitrate / 1000)} kbps`); return bits.join(' · ') }
function label(value: string) { return value.replaceAll('_', ' ') }

// Native top-layer dialog prevents clipping by the mobile shell's scrolling container.
function QualitySheet({ title, subtitle, artwork, onClose, children }: { title: string; subtitle?: string; artwork?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useLayoutEffect(() => { const dialog = ref.current; if (dialog && !dialog.open) dialog.showModal(); return () => { if (dialog?.open) dialog.close() } }, [])
  return createPortal(<dialog ref={ref} className="mobile-browse-sheet mobile-quality-sheet" aria-labelledby={heading} onCancel={e => { e.preventDefault(); onClose() }} onClick={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className="mobile-browse-sheet-inner"><header className="mobile-browse-sheet-header">{artwork && <img className="mq-sheet-art" src={artwork} alt=""/>}<div><strong id={heading}>{title}</strong>{subtitle && <small>{subtitle}</small>}</div><button type="button" className="mobile-browse-close" aria-label="Close" onClick={onClose}>×</button></header><div className="mobile-browse-sheet-body">{children}</div></div>
  </dialog>, document.getElementById('root') || document.body)
}

export function QualityUpgradesPage() {
  const mobile = useMobileBrowse()
  const [tab, setTab] = useState<Tab>('overview')
  const [jobs, setJobs] = useState<Job[]>([])
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [audit, setAudit] = useState<Audit | null>(null)
  const [targets, setTargets] = useState<Record<string,Target>>({})
  const [badFiles, setBadFiles] = useState<Record<string,BadReport>>({})
  const [historyRecords, setHistoryRecords] = useState<Record<string,HistoricalRecord>>({})
  const [historyFilter, setHistoryFilter] = useState<'all' | 'legacy' | 'profile'>('all')
  const [scanningLibrary, setScanningLibrary] = useState(false)
  const [scanReport, setScanReport] = useState<ScanReport | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const refresh = useCallback(async () => { try {
    const [data, targetData, badData, historyData] = await Promise.all([
      request<{ items: Job[] }>('/api/quality-upgrades?status=all'),
      request<{ targets: Record<string,Target> }>('/api/quality-upgrades/profile-targets'),
      request<{ items: BadReport[] }>('/api/quality-upgrades/bad-files'),
      request<{ records: Record<string,HistoricalRecord> }>('/api/quality-upgrades/history-records'),
    ])
    setJobs(data.items)
    setTargets(targetData.targets)
    setBadFiles(Object.fromEntries(badData.items.map(item => [item.job_id, item])))
    setHistoryRecords(historyData.records)
    setError('')
  } catch(e) { setError(e instanceof Error ? e.message : String(e)) } }, [])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => { request<ScanReport>('/api/quality-upgrades/library/reconcile').then(setScanReport).catch(() => {}) }, [])
  useEffect(() => { if (!mobile) setFilterOpen(false) }, [mobile])
  async function scanHelixLibrary() {
    if (scanningLibrary) return
    setScanningLibrary(true)
    setError('')
    try {
      const result = await request<ScanReport>('/api/quality-upgrades/library/reconcile', { method: 'POST', body: '{}' })
      setScanReport(result)
      await refresh()
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setScanningLibrary(false) }
  }
  useEffect(() => { let ws: WebSocket | undefined; let timeout: number | undefined; let closed = false; const connect = () => { if (closed) return; ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/quality-upgrades`); ws.onmessage = event => { try { if (JSON.parse(event.data).type === 'quality-upgrades.changed') void refresh() } catch { /* ignore */ } }; ws.onclose = () => { if (!closed) timeout = window.setTimeout(connect, 2000) } }; connect(); return () => { closed = true; if (timeout !== undefined) clearTimeout(timeout); ws?.close() } }, [refresh])
  const filtered = useMemo(() => jobs.filter(j => (filter === 'all' || filter === j.status) && (tab !== 'history' || historyFilter === 'all' || historyRecords[j.id]?.kind === historyFilter) && `${j.title} ${j.artist} ${j.album}`.toLowerCase().includes(query.toLowerCase())), [jobs, filter, query, tab, historyFilter, historyRecords])
  const counts = useMemo(() => { const n: Record<string, number> = { all: jobs.length }; jobs.forEach(j => { n[j.status] = (n[j.status] || 0) + 1 }); return n }, [jobs])
  const mobileJobs = useMemo(() => tab === 'history' ? [...filtered].sort((a,b) => {
    const stamp = (job: Job) => { const raw = historyRecords[job.id]?.completed_at || job.upgraded_at || job.last_search_at; if (!raw) return 0; const value = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(raw) ? raw : raw + 'Z'); return Number.isFinite(value) ? value : 0 }
    return stamp(b)-stamp(a)
  }) : filtered, [filtered,tab,historyRecords])
  const visibleFilters = filters.filter(f => f === 'all' || f === filter || (counts[f] || 0) > 0 || ['pending','searching','upgraded','failed'].includes(f))
  async function action(job: Job, operation: 'retry' | 'enable' | 'revert' | 'delete') {
    if (operation === 'revert' && !window.confirm(`Revert ${job.artist} — ${job.title} to a fresh YTMusic copy? This disables automatic upgrades.`)) return
    if (operation === 'delete' && !window.confirm(`Delete upgrade record for ${job.artist} — ${job.title}? This does not delete the music file.`)) return
    setBusy(true)
    try { await request(`/api/quality-upgrades/${encodeURIComponent(job.id)}${operation === 'delete' ? '' : `/${operation}`}`, { method: operation === 'delete' ? 'DELETE' : 'POST', ...(operation === 'delete' ? {} : { body: '{}' }) }); await refresh() } catch(e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  async function toggleBad(job: Job) {
    if (busy) return
    const report = badFiles[job.id]
    if (report && !window.confirm(`Clear the bad-file report for ${job.artist} — ${job.title}?`)) return
    const reason = report ? '' : window.prompt('Why is this file bad? (corrupted, incorrect recording, incomplete, distorted…)')
    if (!report && !reason?.trim()) return
    setBusy(true)
    try {
      const url = `/api/quality-upgrades/${encodeURIComponent(job.id)}/${report ? 'clear-bad' : 'mark-bad'}`
      try {
        await request(url, { method: 'POST', body: JSON.stringify(report ? {} : { reason }) })
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        if (report || !detail.startsWith('LEGACY_CONFIRM_REQUIRED:')) throw error
        const confirmed = window.confirm(
          `${job.artist} — ${job.title}\n\nHelix has an older upgrade record but no historical file fingerprint.\n\nOnly confirm if this exact music file was added by Helix and has not been manually replaced. Helix will record its current fingerprint and queue a validated replacement. Continue?`
        )
        if (!confirmed) return
        await request(url, { method: 'POST', body: JSON.stringify({ reason, confirm_legacy_ownership: true }) })
      }
      await refresh()
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }
  async function openAudit(job: Job) { setBusy(true); try { setAudit(await request<Audit>(`/api/quality-upgrades/${encodeURIComponent(job.id)}/events`)) } catch(e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) } }
  function jobActions(job: Job): BrowseAction[] {
    const options: BrowseAction[] = [{label:'View details',icon:'ⓘ',run:() => openAudit(job),disabled:busy}]
    if (job.status !== 'upgraded' && job.status !== 'reverting') {
      const enable = ['satisfied','reverted','externally_modified'].includes(job.status)
      options.push({label:enable?'Enable upgrades':'Retry search',icon:'↻',run:() => action(job,enable?'enable':'retry'),disabled:busy})
    }
    if (job.status === 'upgraded') options.push({label:'Revert upgrade',icon:'↶',run:() => action(job,'revert'),disabled:busy})
    options.push({label:badFiles[job.id]?'Clear bad-file report':'Mark file as bad',icon:'!',run:() => toggleBad(job),disabled:busy})
    if (job.status !== 'reverting') options.push({label:'Delete upgrade record',icon:'×',run:() => action(job,'delete'),disabled:busy,danger:true})
    return options
  }
  const auditEvents = audit && <div className="quality-audit-events">{audit.events.map(event => <div key={event.id} className="quality-audit-event"><time>{dateTime(event.created_at)}</time><strong>{label(event.event)}</strong><p>{event.message}</p></div>)}</div>
  const auditSummary = audit && <div className="quality-audit-summary"><div><span>Ownership</span><strong>{audit.provenance}</strong></div><div><span>Fingerprint</span><strong>{audit.fingerprinted ? 'Recorded' : 'Pending'}</strong></div><div><span>Active search</span><strong>{audit.active_search_id || 'None'}</strong></div></div>
  const historySelect = <select className="qp-history-filter" aria-label="Historical policy filter" value={historyFilter} onChange={e => setHistoryFilter(e.target.value as typeof historyFilter)}><option value="all">All policies</option><option value="legacy">Legacy upgrades</option><option value="profile">Profile-managed</option></select>
  return <div className={`quality-page qp-page${mobile?' mq-page':''}`}>
    <header className="quality-header quality-header-v2 qp-page-header"><div className="quality-title-block"><span className="eyebrow">Library quality</span><h1>Quality &amp; Upgrades</h1><p>Manage quality profiles, upgrade behavior, and file replacement.</p></div><button className="quality-refresh-button" aria-label="Refresh quality upgrades" onClick={() => void refresh()}>{mobile?'↻':'↻ Refresh'}</button></header>
    <nav className="qp-tabs" aria-label="Quality upgrades sections">{([['overview','Overview'],['profiles',mobile?'Profiles':'Quality Profiles'],['search',mobile?'Limits':'Search & Limits'],['history','History']] as [Tab,string][]).map(([id,name]) => <button type="button" key={id} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{name}</button>)}</nav>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {tab === 'profiles' && <QualityProfilesEditor mobile={mobile} />}
    {tab === 'overview' && <section className="qp-overview" aria-label="Upgrade overview"><div className="qp-summary"><div><small>Upgrade jobs</small><strong>{jobs.length}</strong></div><div><small>Active operations</small><strong>{jobs.filter(j => busyStatuses.has(j.status)).length}</strong></div><div><small>Upgraded</small><strong>{counts.upgraded || 0}</strong></div><div><small>Needs attention</small><strong>{(counts.failed || 0) + (counts.no_match || 0)}</strong></div></div><div className="qp-library-reconciliation">
      <div><strong>Helix library reconciliation</strong><p>Discover missing Helix imports and reevaluate existing verified files against their quality targets. Searches obey your global limits.</p></div>
      <button type="button" onClick={() => void scanHelixLibrary()} disabled={scanningLibrary || busy}>{scanningLibrary ? 'Scanning library…' : 'Scan Helix Library'}</button>
      {scanReport?.status === 'complete' && <p className="qp-reconcile-result" role="status">{scanReport.files_examined ?? 0} files examined · {scanReport.newly_enrolled ?? 0} newly enrolled · {scanReport.below_target ?? 0} below target · {scanReport.target_satisfied ?? 0} target satisfied · {scanReport.reactivated ?? 0} reactivated · {scanReport.upgrade_deferred ?? 0} waiting for cooldown · {scanReport.untracked_library_files ?? 0} untracked · {scanReport.ownership_unverified ?? 0} ownership unverified{scanReport.scan_truncated ? ' · Scan limit reached' : ''}. Unverified files were not automatically adopted.</p>}
      {scanReport?.status === 'failed' && <p className="qp-reconcile-result" role="alert">Last reconciliation failed. Check backend logs.</p>}
    </div></section>}
    {(tab === 'overview' || tab === 'history') && <section className="quality-panel quality-table-panel qp-job-panel"><div className="qp-queue-toolbar"><div className="qp-queue-title"><h2>{tab === 'history' ? 'Upgrade history & records' : 'Upgrade queue'}</h2>{tab === 'overview' ? <p>Tracks follow their quality profiles. Bad-file replacements take priority.</p> : <p>Completed upgrades show the policy recorded at the time, not today's target.</p>}</div>{!mobile && tab === 'history' && historySelect}{mobile ? <div className="mq-search-row"><input value={query} onChange={e => setQuery(e.target.value)} aria-label="Search artist, album, or track" placeholder="Search tracks…" /><button type="button" onClick={() => setFilterOpen(true)} className={filter!=='all'||(tab==='history'&&historyFilter!=='all')?'mq-filter-active':''} aria-label="Filter upgrade jobs"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 6h16M7 12h10m-7 6h4"/></svg></button></div> : <input value={query} onChange={e => setQuery(e.target.value)} aria-label="Search artist, album, or track" placeholder="Search tracks…" />}</div>
    {mobile ? <><div className="mq-list-meta"><span>{filtered.length} jobs</span><span>{filter==='all'?'All statuses':label(filter)}{tab==='history'&&historyFilter!=='all'?` · ${historyFilter}`:''}</span></div><div className="mq-jobs">{filtered.length===0 && <p className="quality-empty">No tracks match this filter.</p>}{mobileJobs.map(job => <article className="mq-job" key={job.id}><button type="button" className="mq-job-main" disabled={busy} onClick={() => void openAudit(job)} aria-label={`View upgrade details for ${job.title}`}><span className="mq-job-art">{job.art_url?<img src={job.art_url} alt="" loading="lazy"/>:<span aria-hidden="true">♪</span>}</span><span className="mq-job-copy"><strong>{job.title}</strong><span>{job.artist}{job.album?` · ${job.album}`:''}</span><span className="mq-format">{quality(tab==='history'?(historyRecords[job.id]?.original||job.original):job.current)}{tab==='history'?` → ${quality(historyRecords[job.id]?.result||job.current)}`:''}</span><span className={`mq-status status-${job.status}`}>{badFiles[job.id]?'Bad file · ':''}{label(job.status)}{tab==='history'&&historyRecords[job.id]?.kind==='legacy'?' · Legacy':tab==='history'&&historyRecords[job.id]?.kind==='profile'?` · ${historyRecords[job.id].profile||'Profile-managed'}`:''}</span></span></button><MobileMoreMenu title={job.title} subtitle={job.artist} artwork={job.art_url}>{close=><MobileActionList actions={jobActions(job)} close={close}/>}</MobileMoreMenu></article>)}</div></> : <><div className="quality-filter-pill-row">{visibleFilters.map(f => <button key={f} type="button" className={`quality-filter-pill ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>{label(f)} <strong>{counts[f] || 0}</strong></button>)}</div><div className="quality-table-head qp-table-head" role="presentation"><div>Track</div><div>Status</div><div>{tab === 'history' ? 'Original → Result' : 'Current → Target'}</div><div>{tab === 'history' ? 'Completed' : 'Next search'}</div><div>Actions</div></div><div className="quality-list quality-list-v2">{filtered.length === 0 && <p className="quality-empty">No tracks match this filter.</p>}{filtered.map(job => <article className="quality-table-row" key={job.id}><div className="quality-cell quality-track-cell" data-label="Track"><div className="quality-main"><div className="quality-art-wrap">{job.art_url ? <img className="quality-art" src={job.art_url} alt="" loading="lazy" /> : <div className="quality-art quality-art-placeholder">♪</div>}</div><div className="quality-track"><strong>{job.title}</strong><span>{job.artist}{job.album ? ` · ${job.album}` : ''}</span>{tab === 'history' && historyRecords[job.id]?.kind === 'legacy' && <span className="qp-legacy-label">Legacy · Previous upgrade rules</span>}{tab === 'history' && historyRecords[job.id]?.kind === 'profile' && <span className="qp-managed-label">Profile · {historyRecords[job.id].profile}</span>}</div></div></div><div className="quality-cell quality-status-cell" data-label="Status"><span className={`quality-status status-${job.status}`}>{badFiles[job.id] ? "Bad file · " : ""}{label(job.status)}</span>{job.last_error && <small className="qp-job-error" title={job.last_error}>{job.last_error}</small>}</div><div className="quality-cell quality-change-cell" data-label="Current → Target"><div className="quality-change-pair qp-quality-values"><span className="qp-current-quality" title={quality(tab === 'history' ? (historyRecords[job.id]?.original || job.original) : job.current)}>{quality(tab === 'history' ? (historyRecords[job.id]?.original || job.original) : job.current)}</span><span className="quality-arrow" aria-hidden="true">→</span><span className="qp-target-quality" title={tab === 'history' ? 'Quality recorded at completion (or latest known for legacy records)' : (targets[job.id]?.profile_name ? `${targets[job.id].profile_name}: ${targets[job.id].label}` : 'Assigned profile')}>{tab === 'history' ? quality(historyRecords[job.id]?.result || job.current) : (targets[job.id]?.label || 'No target configured')}</span></div></div><div className="quality-cell qp-next-search" data-label="Next search">{dateTime(tab === 'history' ? (historyRecords[job.id]?.completed_at || job.upgraded_at) : job.next_search_at)}</div><div className="quality-cell quality-actions-cell" data-label="Actions">
              <div className="qp-row-actions">
                <button type="button" className="qp-details-button" disabled={busy} onClick={() => void openAudit(job)}>Details</button>
                <details className="qp-action-menu">
                  <summary aria-label={`More actions for ${job.title}`} title={`More actions for ${job.title}`}>•••</summary>
                  <div className="qp-action-popover" onClick={e => { const detail = (e.target as HTMLElement).closest('details'); if (detail) detail.open = false }}>
                    {job.status !== 'upgraded' && job.status !== 'reverting' && <button type="button" disabled={busy} onClick={() => void action(job, ['satisfied','reverted','externally_modified'].includes(job.status) ? 'enable' : 'retry')}>{['satisfied','reverted','externally_modified'].includes(job.status) ? 'Enable upgrades' : 'Retry search'}</button>}
                    {job.status === 'upgraded' && <button type="button" disabled={busy} onClick={() => void action(job, 'revert')}>Revert upgrade</button>}
                    <button type="button" disabled={busy} onClick={() => void toggleBad(job)}>{badFiles[job.id] ? 'Clear bad-file report' : 'Mark file as bad'}</button>
                    {job.status !== 'reverting' && <button type="button" className="qp-destructive" disabled={busy} onClick={() => void action(job, 'delete')}>Delete upgrade record</button>}
                  </div>
                </details>
              </div>
            </div></article>)}</div></> }</section>}
    {tab === 'search' && <QualitySearchLimits />}
    {mobile && filterOpen && <QualitySheet title="Filter upgrade jobs" onClose={() => setFilterOpen(false)}><div className="mq-filter-sheet">{tab==='history' && <label>Historical policy{historySelect}</label>}<span className="mq-field-label">Status</span>{visibleFilters.map(f => <button type="button" key={f} aria-pressed={filter===f} onClick={() => setFilter(f)}><span>{label(f)}</span><span>{counts[f]||0}{filter===f?'  ✓':''}</span></button>)}<button type="button" className="mq-filter-done primary" onClick={() => setFilterOpen(false)}>Done</button></div></QualitySheet>}
    {audit && (mobile ? <QualitySheet title={audit.job.title} subtitle={audit.job.artist} artwork={audit.job.art_url} onClose={() => setAudit(null)}><div className="mq-audit"><div className={`mq-status status-${audit.job.status}`}>{badFiles[audit.job.id]?'Bad file · ':''}{label(audit.job.status)}</div><dl><div><dt>Current quality</dt><dd>{quality(audit.job.current)}</dd></div><div><dt>Target quality</dt><dd>{targets[audit.job.id]?.profile_name || 'Assigned profile'}<small>{targets[audit.job.id]?.label || 'No target configured'}</small></dd></div>{tab==='history' && <><div><dt>Original quality</dt><dd>{quality(historyRecords[audit.job.id]?.original||audit.job.original)}</dd></div><div><dt>Recorded result</dt><dd>{quality(historyRecords[audit.job.id]?.result||audit.job.current)}</dd></div><div><dt>Historical policy</dt><dd>{historyRecords[audit.job.id]?.profile||label(historyRecords[audit.job.id]?.kind||'not_recorded')}</dd></div></>}<div><dt>Last search</dt><dd>{dateTime(audit.job.last_search_at)}</dd></div><div><dt>Next search</dt><dd>{dateTime(audit.job.next_search_at)}</dd></div><div><dt>Completed</dt><dd>{dateTime(historyRecords[audit.job.id]?.completed_at||audit.job.upgraded_at)}</dd></div><div><dt>Attempts</dt><dd>{audit.job.attempts}</dd></div>{audit.job.last_error&&<div><dt>Last error</dt><dd>{audit.job.last_error}</dd></div>}{badFiles[audit.job.id]&&<div><dt>Bad-file report</dt><dd>{badFiles[audit.job.id].reason}<small>{dateTime(badFiles[audit.job.id].reported_at)}</small></dd></div>}</dl><h3>Job information</h3>{auditSummary}<h3>Operation history</h3>{auditEvents}{!audit.events.length&&<p className="muted">No recorded events.</p>}</div></QualitySheet> : <div className="quality-audit-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setAudit(null) }}><aside className="quality-audit-panel" role="dialog" aria-modal="true" aria-label={`Upgrade details for ${audit.job.title}`}><div className="quality-audit-header"><div><h2>{audit.job.title}</h2><p>{audit.job.artist}</p></div><button className="quality-action-button" onClick={() => setAudit(null)}>Close</button></div>{auditSummary}{auditEvents}</aside></div>)}
  </div>
}
