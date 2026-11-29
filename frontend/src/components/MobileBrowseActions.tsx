import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import type { Playlist, QueueItem, SearchSong } from '../api/types'
import type { usePlayer } from '../hooks/usePlayer'
import { Artwork } from './Artwork'
import { ArtistLink } from './ArtistLink'
import { AlbumLink } from './AlbumLink'
import { configFromProvider, providerForCapabilities } from './stations/stationUtils'
import '../styles/mobile-browse.css'

type PlayerContext = ReturnType<typeof usePlayer>
const MOBILE_QUERY = '(max-width: 700px)'
export function useMobileBrowse() {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches)
  useEffect(() => {
    const media = window.matchMedia(MOBILE_QUERY)
    const update = () => setMobile(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return mobile
}

export function MobileBackButton({ searchReturn }: { searchReturn?: unknown }) {
  const navigate = useNavigate()
  return <button className="mobile-browse-back" type="button" onClick={() => {
    // BrowserRouter's idx is zero for an initial/deep-linked route.
    if (typeof window.history.state?.idx === 'number' && window.history.state.idx > 0) navigate(-1)
    else navigate('/search', { replace: true, state: searchReturn ? { searchReturn } : undefined })
  }}><span aria-hidden="true">‹</span> Back</button>
}

const normalize = (s?: string | null) => (s || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ')
const videoId = (song: SearchSong) => song.yt_video_id || song.video_id || song.videoId || ''
export function samePlayingTrack(song: SearchSong, current?: QueueItem | null) {
  if (!current) return false
  if (song.subsonic_song_id && current.subsonic_song_id) return song.subsonic_song_id === current.subsonic_song_id
  if (videoId(song) && current.yt_video_id) return videoId(song) === current.yt_video_id
  return Boolean(song.album && current.album && normalize(song.title) === normalize(current.title) && normalize(song.artist) === normalize(current.artist) && normalize(song.album) === normalize(current.album))
}

export type BrowseAction = { label: string; icon: string; run: () => void | Promise<unknown>; disabled?: boolean; danger?: boolean }

type SheetProps = { title: string; subtitle?: string; artwork?: string; children: (close: () => void) => ReactNode; onOpen?: () => void; onClose?: () => void; className?: string }
export function MobileMoreMenu({ title, subtitle, artwork, children, onOpen, onClose, className = '' }: SheetProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useId()
  const location = useLocation()
  const [open, setOpen] = useState(false)
  const openRef = useRef(false)
  function close() {
    if (dialog.current?.open) dialog.current.close()
    openRef.current = false
    setOpen(false)
    onClose?.()
  }
  useEffect(() => {
    if (openRef.current) close()
  }, [location.key])
  useLayoutEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [open])
  function show(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (openRef.current) return
    openRef.current = true
    setOpen(true)
    onOpen?.()
  }
  return <>
    <button ref={trigger} type="button" className={`mobile-browse-more ${className}`} aria-label={`More options for ${title}`} aria-haspopup="dialog" aria-expanded={open} onClick={show}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>
    </button>
    {open ? createPortal(<dialog ref={dialog} className="mobile-browse-sheet" aria-labelledby={heading} onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) close() }} onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); close() }} onClose={() => { if (openRef.current) { openRef.current = false; setOpen(false); onClose?.() } }}>
      <div className="mobile-browse-sheet-inner">
        <header className="mobile-browse-sheet-header">
          {artwork ? <Artwork src={artwork} alt={title} size="sm"/> : null}
          <div><strong id={heading}>{title}</strong>{subtitle ? <small>{subtitle}</small> : null}</div>
          <button type="button" aria-label="Close options" className="mobile-browse-close" onClick={close}>×</button>
        </header>
        <div className="mobile-browse-sheet-body">{children(close)}</div>
      </div>
    </dialog>, document.getElementById('root') || document.body) : null}
  </>
}

export function MobileActionList({ actions, close, onError }: { actions: BrowseAction[]; close: () => void; onError?: (message: string) => void }) {
  return <>{actions.map(action => <button key={action.label} type="button" disabled={action.disabled} className={`mobile-browse-action${action.danger ? ' mobile-browse-danger' : ''}`} onClick={() => {
    close()
    try { void Promise.resolve(action.run()).catch(err => onError?.(err instanceof Error ? err.message : 'Action failed')) }
    catch (err) { onError?.(err instanceof Error ? err.message : 'Action failed') }
  }}><span aria-hidden="true" className="mobile-browse-action-icon">{action.icon}</span><span>{action.label}</span></button>)}</>
}

function MobileSongMenuBody({ song, player, close, importAction, extraActions, onStatus, excludePlaylistId, allowArtist = true, allowAlbum = true }: {
  song: SearchSong; player: PlayerContext; close: () => void; importAction?: BrowseAction; extraActions?: BrowseAction[];
  onStatus: (message: string) => void; excludePlaylistId?: string; allowArtist?: boolean; allowAlbum?: boolean
}) {
  const [stage, setStage] = useState<'actions' | 'playlists' | 'radio'>('actions')
  const [playlists, setPlaylists] = useState<Playlist[]>([])
  const [radioSeeds, setRadioSeeds] = useState<SearchSong[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [radioStation, setRadioStation] = useState<{id: string; name: string} | null>(null)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const fail = (err: unknown) => { if (live.current) setError(err instanceof Error ? err.message : 'Action failed') }
  async function choosePlaylist() {
    setStage('playlists'); setBusy(true); setError('')
    try { const items = await api.playlists(); if (live.current) setPlaylists(items.filter(p => !p.system_key && p.id !== excludePlaylistId)) }
    catch (err) { fail(err) }
    finally { if (live.current) setBusy(false) }
  }
  async function addToPlaylist(item: Playlist) {
    if (busy) return
    setBusy(true); setError('')
    try { await api.addSongToPlaylist(item.id, song); if (live.current) { onStatus(`Added ${song.title} to ${item.name}`); close() } }
    catch (err) { fail(err) }
    finally { if (live.current) setBusy(false) }
  }
  async function chooseRadio() {
    setStage('radio'); setBusy(true); setError('')
    if (radioStation) { setBusy(false); return }
    try {
      if (videoId(song)) { setRadioSeeds([song]); return }
      // Local songs can lack a YT identifier. Offer actual discovery results
      // for explicit selection, never silently use an unrelated seed.
      const result = await api.search(`${song.artist} ${song.title}`.trim(), 'ytmusic')
      const seen = new Set<string>()
      const candidates = result.songs.filter(item => { const id = videoId(item); if (!id || seen.has(id)) return false; seen.add(id); return true })
      const exact = candidates.filter(item => normalize(item.title) === normalize(song.title) && normalize(item.artist) === normalize(song.artist))
      if (live.current) setRadioSeeds(exact.length ? exact : candidates)
    } catch (err) { fail(err) }
    finally { if (live.current) setBusy(false) }
  }
  async function startRadio(seed: SearchSong) {
    if (busy || (!radioStation && !videoId(seed))) return
    setBusy(true); setError('')
    try {
      let station = radioStation
      if (!station) {
        const [providers, caps] = await Promise.all([api.stationTypes(), api.capabilities()])
        const provider = providers.find(item => item.station_type === 'song_radio')
        if (!provider || !caps.features.ytmusic_discovery || !caps.features.ytmusic_playback) throw new Error('Song Radio is not available on this server.')
        const config = configFromProvider(providerForCapabilities(provider, caps), { seed_type: 'track', seed_title: seed.title, seed_artist: seed.artist, seed_video_id: videoId(seed), seed_album: seed.album || '' })
        // Create using the same provider defaults/seed format as StationsPage.
        station = await api.createStation({ name: `${seed.title} Radio`, station_type: provider.station_type, config, seed_type: 'track', seed_title: seed.title, seed_artist: seed.artist })
        if (live.current) setRadioStation(station)
      }
      if (!live.current) { onStatus(`Created ${station.name}. Open Stations to play it.`); return }
      await player.run(() => api.playStation(station!.id), 'play')
      if (live.current) { onStatus(`Started ${station.name}`); close() }
    } catch (err) { fail(err) }
    finally { if (live.current) setBusy(false) }
  }
  function back() { setStage('actions'); setError('') }
  // Keep navigation links mounted so their normal React Router handlers can
  // resolve a proper artist/album ID before moving to the detail page.
  return <>
    {stage === 'actions' ? <>
      <MobileActionList close={close} onError={onStatus} actions={[
        { label: 'Play', icon: '▶', run: () => player.run(() => api.playSong(song), 'play') },
        { label: 'Add to queue', icon: '＋', run: () => player.run(() => api.queueSong(song)) },
        ...(importAction ? [importAction] : []),
      ]}/>
      <button type="button" className="mobile-browse-action" onClick={() => void choosePlaylist()}><span className="mobile-browse-action-icon" aria-hidden="true">☷</span><span>Add to playlist</span></button>
      <button type="button" className="mobile-browse-action" onClick={() => void chooseRadio()}><span className="mobile-browse-action-icon" aria-hidden="true">◉</span><span>Start song radio</span></button>
      {allowArtist && song.artist ? <div className="mobile-browse-navigation-action"><span className="mobile-browse-action-icon" aria-hidden="true">♙</span><ArtistLink artist={song.artist} className="mobile-browse-nav-link"/><span className="mobile-browse-nav-caption" aria-hidden="true">Artist</span></div> : null}
      {allowAlbum && song.album ? <div className="mobile-browse-navigation-action"><span className="mobile-browse-action-icon" aria-hidden="true">◎</span><AlbumLink album={song.album} artist={song.artist} source={song.source} mobileResolve className="mobile-browse-nav-link"/><span className="mobile-browse-nav-caption" aria-hidden="true">Album</span></div> : null}
      {extraActions?.length ? <MobileActionList actions={extraActions} close={close} onError={onStatus}/> : null}
    </> : <>
      <button type="button" className="mobile-browse-action mobile-browse-stage-back" onClick={back} disabled={busy}><span className="mobile-browse-action-icon" aria-hidden="true">‹</span><span>{stage === 'playlists' ? 'Choose a playlist' : 'Choose a radio seed'}</span></button>
      {busy ? <p className="mobile-browse-note" role="status">Working…</p> : null}
      {error ? <p className="mobile-browse-note mobile-browse-error" role="alert">{error}</p> : null}
      {stage === 'playlists' ? <>{!busy && !playlists.length && !error ? <p className="mobile-browse-note">No other editable playlists. Create one from Library first.</p> : null}{playlists.map(item => <button type="button" className="mobile-browse-action" key={item.id} disabled={busy} onClick={() => void addToPlaylist(item)}><span className="mobile-browse-action-icon" aria-hidden="true">☷</span><span>{item.name}</span><small>{item.track_count ?? 0} tracks</small></button>)}</> : <>
        {!busy && !radioSeeds.length && !error ? <p className="mobile-browse-note">No discovery track found for this seed.</p> : null}
        <p className="mobile-browse-note">Choose the exact song. Starting radio creates a saved station and replaces the current playback queue.</p>
        {radioStation ? <button type="button" className="mobile-browse-action" disabled={busy} onClick={() => void startRadio(song)}><span className="mobile-browse-action-icon" aria-hidden="true">▶</span><span>Retry {radioStation.name}</span></button> : radioSeeds.map(seed => <button type="button" className="mobile-browse-action" key={videoId(seed)} disabled={busy} onClick={() => void startRadio(seed)}><span className="mobile-browse-action-icon" aria-hidden="true">▶</span><span>{seed.title}<small>{seed.artist}{seed.album ? ` · ${seed.album}` : ''}</small></span></button>)}
      </>}
    </>}
  </>
}

export function MobileSongMenu({ song, player, importAction, extraActions, onStatus, excludePlaylistId, onOpen, allowArtist, allowAlbum }: {
  song: SearchSong; player: PlayerContext; importAction?: BrowseAction; extraActions?: BrowseAction[]; onStatus: (message: string) => void;
  excludePlaylistId?: string; onOpen?: () => void; allowArtist?: boolean; allowAlbum?: boolean
}) {
  return <MobileMoreMenu title={song.title} subtitle={song.artist} artwork={song.art_url || song.thumbnail_url || song.thumbnail} onOpen={onOpen}>
    {close => <MobileSongMenuBody song={song} player={player} close={close} importAction={importAction} extraActions={extraActions} onStatus={onStatus} excludePlaylistId={excludePlaylistId} allowArtist={allowArtist} allowAlbum={allowAlbum}/>}
  </MobileMoreMenu>
}

export function MobileSongRow({ song, player, index, subtitle, showArtwork = true, duration, importAction, onStatus, allowArtist, allowAlbum }: {
  song: SearchSong; player: PlayerContext; index?: number; subtitle?: string; showArtwork?: boolean; duration?: string;
  importAction?: BrowseAction; onStatus: (message: string) => void; allowArtist?: boolean; allowAlbum?: boolean
}) {
  const active = samePlayingTrack(song, player.player?.now_playing)
  const play = () => void player.run(() => api.playSong(song), 'play').catch(err => onStatus(err instanceof Error ? err.message : 'Playback failed'))
  return <article className={`mobile-browse-track-row${active ? ' mobile-browse-current' : ''}`} aria-current={active ? 'true' : undefined}>
    <button type="button" className="mobile-browse-track-main" onClick={play} aria-label={`Play ${song.title}`}>
      {index !== undefined ? <span className="mobile-browse-track-number">{active && player.player?.is_playing ? <span className="mobile-browse-equalizer" aria-hidden="true"><i/><i/><i/></span> : index + 1}</span> : null}
      {showArtwork ? <Artwork src={song.art_url || song.thumbnail_url || song.thumbnail} alt={song.title} size="sm"/> : null}
      <span className="mobile-browse-track-copy"><strong>{song.title}</strong>{subtitle ? <small>{subtitle}</small> : null}</span>
      {duration ? <span className="mobile-browse-duration">{duration}</span> : null}
      {song.subsonic_song_id || song.source === 'subsonic' || song.subsonic_available ? <span className="mobile-browse-library-mark" title="In Subsonic" aria-label="In Subsonic">✓</span> : null}
    </button>
    <MobileSongMenu song={song} player={player} importAction={importAction} onStatus={onStatus} allowArtist={allowArtist} allowAlbum={allowAlbum}/>
  </article>
}
