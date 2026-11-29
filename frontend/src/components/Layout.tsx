import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { PlaybackBar } from './PlaybackBar'
import { QueuePanel } from './QueuePanel'
import { MobileQueueSheet } from './MobileQueueSheet'
import { Sidebar } from './navigation/Sidebar'
import { NavIcon, type IconName } from './navigation/NavIcon'
import { usePlayer } from '../hooks/usePlayer'
import { useAuth } from '../auth'
import { ImportQueuedToast } from './ImportQueuedToast'
import { MediaDiagnosticsSettings } from '../hooks/mediaDiagnostics'
import '../styles/mobile-shell.css'
import { useMobilePlaylistTouch } from './useMobilePlaylistTouch'

const COMPACT_SHELL_QUERY = '(max-width: 1180px)'
function initialPanelVisibility() {
  if (typeof window === 'undefined') return true
  return !window.matchMedia(COMPACT_SHELL_QUERY).matches
}

export function Layout() {
  const player = usePlayer()
  const auth = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const path = location.pathname.replace(/\/$/, '') || '/'
  const isBigPicture = path === '/big-picture'
  const home = path === '/'
  const adminSettings = path === '/admin/settings'
  const settingsPage = path === '/settings' || adminSettings
  const library = path === '/stations' || path === '/history' || path === '/playlists' || path.startsWith('/playlists/')
  const [navOpen, setNavOpen] = useState(initialPanelVisibility)
  const [queueOpen, setQueueOpen] = useState(initialPanelVisibility)
  const [queueOffset, setQueueOffset] = useState<number | null>(null)
  const queueGesture = useRef<{ pointer: number; y: number; height: number; open: boolean; moved: boolean } | null>(null)
  const suppressQueueClick = useRef(0)
  const [settingsDetail, setSettingsDetail] = useState(false)
  const [historyFilters, setHistoryFilters] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [lastLibrary, setLastLibrary] = useState('/stations')
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 700px)').matches)
  useMobilePlaylistTouch(mobile, path)

  useEffect(() => {
    const media = window.matchMedia(COMPACT_SHELL_QUERY)
    const handleChange = (event: MediaQueryListEvent) => { setNavOpen(!event.matches); setQueueOpen(!event.matches) }
    media.addEventListener('change', handleChange)
    return () => media.removeEventListener('change', handleChange)
  }, [])
  useEffect(() => {
    const media = window.matchMedia('(max-width: 700px)')
    const handleChange = () => setMobile(media.matches)
    media.addEventListener('change', handleChange)
    return () => media.removeEventListener('change', handleChange)
  }, [])
  useEffect(() => {
    if (window.matchMedia(COMPACT_SHELL_QUERY).matches) { setNavOpen(false); setQueueOpen(false) }
    setQueueOffset(null); queueGesture.current = null
    setSettingsDetail(false)
    setHistoryFilters(false)
    if (mobile && scrollRef.current) scrollRef.current.scrollTop = 0
    if (library) setLastLibrary(path.startsWith('/playlists') ? '/playlists' : path)
  }, [location.pathname, library, path])

  useEffect(() => {
    if (mobile && settingsPage && scrollRef.current) scrollRef.current.scrollTop = 0
  }, [settingsDetail, mobile, path])

  async function logout() { await auth.logout(); navigate('/login', { replace: true }) }
  const closeShellDrawers = () => { setNavOpen(false); setQueueOpen(false); setQueueOffset(null); queueGesture.current = null }
  const toggleMobileQueue = (open: boolean) => { setNavOpen(false); setQueueOpen(open); setQueueOffset(null) }
  function queueHandle(open: boolean) {
    const finish = (event: ReactPointerEvent<HTMLButtonElement>, cancelled = false) => {
      const g = queueGesture.current
      if (!g || g.pointer !== event.pointerId) return
      queueGesture.current = null
      if (g.moved) {
        suppressQueueClick.current = Date.now() + 400
        const delta = event.clientY - g.y
        toggleMobileQueue(cancelled ? g.open : g.open ? delta < 48 : delta < -48)
      } else setQueueOffset(null)
    }
    return <button type="button" className={open ? 'mq-close-handle' : 'mobile-queue-handle'} aria-label={open ? 'Close queue' : 'Open queue'} aria-expanded={open} aria-controls="mobile-queue-sheet"
      onClick={() => { if (Date.now() >= suppressQueueClick.current) toggleMobileQueue(!open) }}
      onPointerDown={event => {
        if (event.button !== 0 || queueGesture.current) return
        event.currentTarget.setPointerCapture(event.pointerId)
        const height = document.getElementById('mobile-queue-sheet')?.getBoundingClientRect().height || window.innerHeight
        queueGesture.current = {pointer:event.pointerId, y:event.clientY, height, open, moved:false}
      }}
      onPointerMove={event => {
        const g = queueGesture.current
        if (!g || g.pointer !== event.pointerId) return
        const delta = event.clientY-g.y
        if (!g.moved && Math.abs(delta)<7) return
        g.moved=true; setQueueOffset(Math.max(0,Math.min(g.height,(g.open?0:g.height)+delta)))
      }}
      onPointerUp={event => finish(event)} onPointerCancel={event => finish(event,true)} onLostPointerCapture={event => finish(event,true)}>
      <svg viewBox="0 0 24 12" aria-hidden="true"><path d={open ? 'M5 3l7 6 7-6' : 'M5 9l7-6 7 6'} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
      {!open ? <span>Queue · {player.player?.queue?.length ?? 0} songs</span> : null}
    </button>
  }
  const hasTrack = Boolean(player.player?.now_playing)
  const mobileHome = mobile && home && !isBigPicture
  const primary: { to: string; label: string; icon: IconName; active: boolean }[] = [
    { to: '/', label: 'Home', icon: 'home', active: home },
    { to: lastLibrary, label: 'Library', icon: 'playlists', active: library },
    { to: '/search', label: 'Search', icon: 'search', active: path === '/search' || path.startsWith('/artists/') || path.startsWith('/albums/') },
    { to: '/settings', label: 'Settings', icon: 'settings', active: path === '/settings' },
  ]
  return (
    <div className={[
      'app-shell', isBigPicture ? 'app-shell-big-picture' : 'app-shell-with-sidebar',
      navOpen ? 'shell-nav-open' : 'shell-nav-closed', queueOpen ? 'shell-queue-open' : 'shell-queue-closed',
      mobile && !isBigPicture ? 'helix-mobile-shell' : '', mobileHome ? 'helix-mobile-home' : '',
      mobile && path === '/search' ? 'mobile-page-search' : '', mobile && settingsPage ? 'mobile-page-settings' : '',
      mobile && adminSettings ? 'mobile-page-admin-settings' : '',
      mobile && settingsPage ? (settingsDetail ? 'mobile-settings-detail' : 'mobile-settings-index') : '',
      hasTrack ? 'helix-mobile-has-track' : '', library ? 'helix-mobile-library' : '',
      mobile && path === '/history' && !historyFilters ? 'mobile-history-collapsed' : '',
      mobileHome && location.state?.mobileExpand ? 'helix-mobile-expand' : '',
      mobile && queueOpen ? 'mobile-queue-open' : '', mobile && queueOffset !== null ? 'mobile-queue-gesture' : '',
    ].join(' ')}>
      {!isBigPicture ? <Sidebar user={auth.user} onLogout={() => void logout()} mobile={mobile} onNavigate={mobile ? closeShellDrawers : undefined} /> : null}
      {!isBigPicture ? <>
        <div className="shell-responsive-controls" aria-label="Layout controls">
          <button type="button" className="shell-panel-toggle shell-nav-toggle" aria-label={navOpen ? 'Close navigation' : 'Open navigation'} title={navOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={navOpen} onClick={() => { setNavOpen(open => !open); if (window.matchMedia(COMPACT_SHELL_QUERY).matches) setQueueOpen(false) }}><span aria-hidden="true">☰</span></button>
          {!mobileHome || !hasTrack ? <button type="button" className="shell-panel-toggle shell-queue-toggle" aria-label={queueOpen ? 'Close queue' : 'Open queue'} title={queueOpen ? 'Close queue' : 'Open queue'} aria-expanded={queueOpen} onClick={() => { setQueueOpen(open => !open); if (window.matchMedia(COMPACT_SHELL_QUERY).matches) setNavOpen(false) }}><span className="shell-queue-toggle-glyph" aria-hidden="true"><i/><i/><i/></span></button> : null}
        </div>
        {navOpen || (queueOpen && !mobile) ? <button type="button" className="shell-drawer-scrim" aria-label="Close navigation and queue panels" onClick={closeShellDrawers}/> : null}
      </> : null}
      {mobile && !isBigPicture && !home ? <header className="mobile-page-header">
        <h1>{library ? 'Library' : path === '/search' ? 'Search' : adminSettings ? 'Admin Settings' : path === '/settings' ? 'Settings' : ''}</h1>
        {library ? <nav className="mobile-library-tabs" aria-label="Library sections">
          <NavLink to="/stations">Stations</NavLink><NavLink to="/playlists">Playlists</NavLink><NavLink to="/history">History</NavLink>
        </nav> : null}
      </header> : null}
      <div className="app-main-area" ref={scrollRef}>
        {isBigPicture ? <main className="big-picture-route-shell">{player.error ? <div className="error-banner big-picture-layout-error">{player.error}</div> : null}<Outlet context={player}/></main> : (
          <main className="main-grid dashboard-grid">
            <section className="content-card dashboard-content-card" onClickCapture={event => { if (mobile && settingsPage && event.target instanceof Element && event.target.closest('.settings-section-nav button')) { setSettingsDetail(true); } }}>
              {mobile && settingsPage && settingsDetail ? <button className="mobile-settings-back" type="button" onClick={() => setSettingsDetail(false)}>{adminSettings ? '‹ All admin settings' : '‹ All settings'}</button> : null}
              {player.error ? <div className="error-banner">{player.error}</div> : null}
              {mobile && path === '/history' ? <button type="button" className="mobile-history-filter-toggle" aria-expanded={historyFilters} onClick={() => setHistoryFilters(v => !v)}>{historyFilters ? 'Hide filters' : 'Filters'} <span aria-hidden="true">☷</span></button> : null}
              {mobileHome ? (!player.loading && !hasTrack ? <section className="mobile-empty-home">
                <NavIcon name="stations"/><h1>{player.player?.queue?.length ? 'Ready to listen' : 'Your queue is empty'}</h1>
                <p>Find something to play or start a station.</p>
                <Link to="/stations">Start a station <span>›</span></Link><Link to="/search">Search music <span>›</span></Link><Link to="/playlists">Browse playlists <span>›</span></Link>
              </section> : player.loading && !hasTrack ? <p className="mobile-home-loading">Loading playback…</p> : null) : <Outlet context={player}/>}
            </section>
            {!mobile ? <QueuePanel player={player.player} refresh={player.refresh} run={player.run}/> : null}
          </main>
        )}
      </div>
      {path === '/settings' ? <MediaDiagnosticsSettings/> : null}
      <ImportQueuedToast/>
      <PlaybackBar player={player.player} audioIntent={player.audioIntent} run={player.run} setPlayer={player.setPlayer} setError={player.setError} mobileLayout={mobile && !isBigPicture} mobileHome={mobileHome} mobileQueueOpen={mobile && queueOpen} onMobileMiniOpen={mobile && queueOpen && home ? () => toggleMobileQueue(false) : undefined}/>
      {mobileHome && hasTrack ? queueHandle(false) : null}
      {mobile && !isBigPicture ? <MobileQueueSheet player={player.player} refresh={player.refresh} run={player.run} open={queueOpen} offset={queueOffset} handle={queueHandle(true)}/> : null}
      {mobile && !isBigPicture ? <nav className="mobile-bottom-nav" aria-label="Primary navigation">
        {primary.map(item => <Link key={item.label} to={item.to} onClick={closeShellDrawers} aria-current={item.active ? 'page' : undefined} className={item.active ? 'mobile-nav-active' : ''}><NavIcon name={item.icon}/><span>{item.label}</span></Link>)}
      </nav> : null}
    </div>
  )
}
