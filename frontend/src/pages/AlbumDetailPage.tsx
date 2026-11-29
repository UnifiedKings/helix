import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useOutletContext, useParams } from 'react-router-dom'
import { api } from '../api/client'
import type { AlbumDetail, SearchAlbum, SearchSong } from '../api/types'
import { Artwork } from '../components/Artwork'
import { ArtistLink } from '../components/ArtistLink'
import { MobileActionList, MobileBackButton, MobileMoreMenu, MobileSongRow, useMobileBrowse } from '../components/MobileBrowseActions'
import type { usePlayer } from '../hooks/usePlayer'

type PlayerContext = ReturnType<typeof usePlayer>

function albumToSearchAlbum(album: AlbumDetail): SearchAlbum {
  return {
    title: album.title,
    artist: album.artist,
    year: album.year,
    art_url: album.art_url,
    thumbnail_url: album.thumbnail_url,
    browse_id: album.browse_id,
    source: album.subsonic_complete ? 'subsonic' : 'ytmusic',
    subsonic_album_id: album.subsonic_album_id ?? undefined,
  }
}

function trackToSong(track: SearchSong, album: AlbumDetail): SearchSong {
  return {
    ...track,
    album: track.album || album.title,
    artist: track.artist || album.artist,
    art_url: track.art_url || album.art_url || album.thumbnail_url || '',
    thumbnail_url: track.thumbnail_url || album.thumbnail_url || album.art_url || '',
    source: track.source || 'ytmusic',
  }
}

function trackDurationSeconds(track: SearchSong) {
  return track.duration_seconds ?? (track.duration_ms ? Math.round(track.duration_ms / 1000) : 0)
}

function durationLabel(track: SearchSong) {
  const seconds = trackDurationSeconds(track)
  if (!seconds) return ''
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, '0')}`
}

function totalDurationLabel(tracks: SearchSong[]) {
  const total = tracks.reduce((sum, track) => sum + trackDurationSeconds(track), 0)
  if (!total) return ''
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours) return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

export function AlbumDetailPage() {
  const { browseId = '' } = useParams()
  const location = useLocation()
  const albumSource = new URLSearchParams(location.search).get('source') || undefined
  const searchReturn = (location.state as { searchReturn?: unknown } | null)?.searchReturn
  const searchReturnState = searchReturn ? { searchReturn } : undefined
  const player = useOutletContext<PlayerContext>()
  const mobile = useMobileBrowse()
  const [album, setAlbum] = useState<AlbumDetail | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState<{ message: string; item: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [albumImportQueued, setAlbumImportQueued] = useState(false)
  const [queuedTrackImports, setQueuedTrackImports] = useState<Set<string>>(() => new Set())
  const [mobileImportAllowed, setMobileImportAllowed] = useState(false)
  const [mobileStatus, setMobileStatus] = useState('')
  const [loadedKey, setLoadedKey] = useState('')
  const albumKey = `${browseId}:${albumSource || ''}`

  useEffect(() => {
    if (!mobile) return
    let cancelled = false
    void api.capabilities().then(c => { if (!cancelled) setMobileImportAllowed(Boolean(c.features.subsonic_import)) }).catch(() => { if (!cancelled) setMobileImportAllowed(false) })
    return () => { cancelled = true }
  }, [mobile])

  useEffect(() => {
    setAlbumImportQueued(false)
    setQueuedTrackImports(new Set())
    setMobileStatus('')
  }, [browseId, albumSource])

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      setError('')
      try {
        const data = await api.album(browseId, albumSource)
        if (!cancelled) { setAlbum(data); setLoadedKey(albumKey) }
      } catch (err) {
        if (!cancelled) { setError(err instanceof Error ? err.message : 'Could not load album'); if (mobile) setAlbum(null); setLoadedKey(albumKey) }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [browseId, albumSource])

  const albumIsInSubsonic = Boolean(album?.subsonic_complete)
  const albumSummary = useMemo(() => {
    if (!album) return ''
    const count = album.tracks.length
    const duration = totalDurationLabel(album.tracks)
    return `${count} ${count === 1 ? 'track' : 'tracks'}${duration ? ` · ${duration}` : ''}`
  }, [album])

  async function addAlbumToSubsonic() {
    if (!album || albumImportQueued) return
    setAlbumImportQueued(true)
    try {
      await api.addAlbumToSubsonic(album)
      setStatus({ message: 'Queued album for Subsonic import', item: album.title })
    } catch (err) {
      setAlbumImportQueued(false)
      setError(err instanceof Error ? err.message : 'Could not queue album for Subsonic import')
    }
  }

  async function addTrackToSubsonic(song: SearchSong, key: string) {
    if (queuedTrackImports.has(key)) return
    setQueuedTrackImports((current) => new Set(current).add(key))
    try {
      await api.addSongToSubsonic(song)
      setStatus({ message: 'Queued track for Subsonic import', item: song.title })
    } catch (err) {
      setQueuedTrackImports((current) => {
        const next = new Set(current)
        next.delete(key)
        return next
      })
      setError(err instanceof Error ? err.message : 'Could not queue track for Subsonic import')
    }
  }

  if (loading || (mobile && loadedKey !== albumKey)) return <div className="page-stack">{mobile ? <MobileBackButton searchReturn={searchReturn}/> : null}<p className="muted">Loading album…</p></div>

  return (
    <div className={`page-stack detail-page album-detail-page${mobile ? ' mobile-browse-page' : ''}`}>
      {mobile ? <MobileBackButton searchReturn={searchReturn}/> : null}
      {error ? <div className="error-banner">{error}</div> : null}
      {mobile && mobileStatus ? <div className="info-banner" role="status">{mobileStatus}</div> : null}
      {status ? (
        <div className="album-import-notice" role="status" aria-live="polite">
          <span className="album-import-notice-icon" aria-hidden="true">✓</span>
          <div className="album-import-notice-copy">
            <span>{status.message}</span>
            <span className="album-import-notice-separator" aria-hidden="true">•</span>
            <strong>{status.item}</strong>
          </div>
          <button className="album-import-notice-close" type="button" aria-label="Dismiss notification" onClick={() => setStatus(null)}>×</button>
        </div>
      ) : null}
      {album ? mobile ? <>
        <section className="mobile-browse-hero mobile-album-hero">
          <Artwork src={album.art_url || album.thumbnail_url} alt={album.title} size="lg"/>
          <div className="mobile-browse-hero-copy">
            <h1>{album.title}</h1>
            <p className="mobile-browse-artist"><ArtistLink artist={album.artist}/></p>
            <p className="mobile-browse-meta">{album.year ? `${album.year} · ` : ''}{albumSummary}</p>
            {albumIsInSubsonic ? <span className="mobile-browse-library-mark">✓ In Subsonic</span> : null}
          </div>
        </section>
        <div className="mobile-browse-primary-actions">
          <button type="button" className="primary" onClick={() => void player.run(() => api.playAlbum(albumToSearchAlbum(album)), 'play').catch(err => setError(err.message))}>▶ Play album</button>
          <button type="button" onClick={() => void player.run(() => api.queueAlbum(albumToSearchAlbum(album))).catch(err => setError(err.message))}>＋ Queue</button>
          <MobileMoreMenu title={album.title} subtitle={album.artist} artwork={album.art_url || album.thumbnail_url}>{close => <MobileActionList close={close} onError={setError} actions={[
            { label: 'Play album', icon: '▶', run: () => player.run(() => api.playAlbum(albumToSearchAlbum(album)), 'play') },
            { label: 'Queue album', icon: '＋', run: () => player.run(() => api.queueAlbum(albumToSearchAlbum(album))) },
            ...(!albumIsInSubsonic && mobileImportAllowed ? [{ label: albumImportQueued ? 'Queued for Subsonic' : 'Add album to Subsonic', icon: '⇩', disabled: albumImportQueued, run: addAlbumToSubsonic }] : []),
          ]}/>}</MobileMoreMenu>
        </div>
        <section className="mobile-browse-section" aria-labelledby="album-tracks-heading">
          <div className="mobile-browse-section-heading"><h2 id="album-tracks-heading">Tracks</h2><span>{albumSummary}</span></div>
          <div className="mobile-browse-track-list">
            {album.tracks.map((track, index) => {
              const song = trackToSong(track, album)
              const inLibrary = Boolean(song.subsonic_song_id || song.source === 'subsonic' || song.subsonic_available)
              const importKey = song.yt_video_id || song.video_id || song.subsonic_song_id || `${song.artist}-${song.title}-${index}`
              const queued = queuedTrackImports.has(importKey)
              return <MobileSongRow key={`${importKey}-${index}`} song={song} player={player} index={index} showArtwork={false} duration={durationLabel(song)} subtitle={song.artist !== album.artist ? song.artist : undefined} onStatus={setMobileStatus} allowAlbum={false} importAction={!inLibrary && mobileImportAllowed ? {label: queued ? 'Queued for Subsonic' : 'Add to Subsonic', icon: '⇩', disabled: queued, run: () => addTrackToSubsonic(song, importKey)} : undefined}/>
            })}
          </div>
        </section>
      </> : (
        <>
          <section className="album-detail-hero">
            <Artwork src={album.art_url || album.thumbnail_url} alt={album.title} size="lg" />
            <div className="album-detail-copy">
              <span className="eyebrow">Album</span>
              <h1>{album.title}</h1>
              <p className="album-detail-meta"><ArtistLink artist={album.artist} />{album.year ? ` · ${album.year}` : ''}</p>

              {albumIsInSubsonic ? (
                <div className="album-library-status"><span aria-hidden="true">✓</span> In Subsonic</div>
              ) : null}

              <div className="album-detail-actions">
                <button className="primary" onClick={() => player.run(() => api.playAlbum(albumToSearchAlbum(album)), 'play')}>▶ <span>Play album</span></button>
                <button onClick={() => player.run(() => api.queueAlbum(albumToSearchAlbum(album)))}>＋ <span>Queue album</span></button>
                {!albumIsInSubsonic ? (
                  <button className="album-subsonic-action" disabled={albumImportQueued} onClick={() => void addAlbumToSubsonic()}>S+ <span>{albumImportQueued ? 'Queued' : 'Add to Subsonic'}</span></button>
                ) : null}
                <Link className="album-back-link" to="/search" state={searchReturnState}>Back to search</Link>
              </div>
            </div>
          </section>

          <section className="album-track-section" aria-labelledby="album-tracks-heading">
            <div className="album-track-heading">
              <h2 id="album-tracks-heading">Tracks</h2>
              <span>{albumSummary}</span>
            </div>

            <div className="album-track-columns" aria-hidden="true">
              <span>#</span>
              <span>Title</span>
              <span>Artist</span>
              <span>Duration</span>
              <span />
            </div>

            <div className="album-track-list">
              {album.tracks.map((track, index) => {
                const song = trackToSong(track, album)
                const songIsInSubsonic = Boolean(song.subsonic_song_id || song.source === 'subsonic')
                const importKey = song.yt_video_id || song.video_id || song.subsonic_song_id || `${song.artist}-${song.title}-${index}`
                const trackImportQueued = queuedTrackImports.has(importKey)
                return (
                  <article className="album-track-row" key={`${song.title}-${song.yt_video_id || song.video_id || song.subsonic_song_id}-${index}`}>
                    <span className="album-track-number">{index + 1}</span>
                    <div className="album-track-title">
                      <strong>{song.title}</strong>
                      {songIsInSubsonic ? <span className="album-track-library-mark" title="In Subsonic"><span aria-hidden="true">✓</span> In Subsonic</span> : null}
                    </div>
                    <span className="album-track-artist"><ArtistLink artist={song.artist} /></span>
                    <span className="album-track-duration">{durationLabel(song)}</span>
                    <div className="album-track-actions">
                      <button className="album-icon-action" aria-label={`Play ${song.title}`} title="Play" onClick={() => player.run(() => api.playSong(song), 'play')}>▶</button>
                      <button className="album-icon-action" aria-label={`Add ${song.title} to queue`} title="Add to queue" onClick={() => player.run(() => api.queueSong(song))}>＋</button>
                      {!songIsInSubsonic ? (
                        <button className="album-icon-action album-track-subsonic" disabled={trackImportQueued} aria-label={trackImportQueued ? `${song.title} queued for Subsonic import` : `Add ${song.title} to Subsonic`} title={trackImportQueued ? 'Queued for Subsonic' : 'Add to Subsonic'} onClick={() => void addTrackToSubsonic(song, importKey)}>S+</button>
                      ) : (
                        <span className="album-track-action-placeholder" aria-hidden="true" />
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        </>
      ) : null}
    </div>
  )
}
