import { FormEvent, useEffect, useMemo, useState } from 'react'
import { Link, useOutletContext, useParams } from 'react-router-dom'
import { api } from '../api/client'
import type { Capabilities, PlaylistDetail, PlaylistTrack, SearchMode, SearchSong } from '../api/types'
import { Artwork } from '../components/Artwork'
import { ArtistLink } from '../components/ArtistLink'
import { AlbumLink } from '../components/AlbumLink'
import { PlaylistImportModal } from '../components/PlaylistImportModal'
import { ShareLinkModal, type ShareTarget } from '../components/ShareLinkModal'
import { MobileSongMenu, samePlayingTrack, useMobileBrowse } from '../components/MobileBrowseActions'
import type { usePlayer } from '../hooks/usePlayer'
import '../styles/playlist-detail-actions.css'

const SEARCH_MODES: Array<{ id: SearchMode; label: string }> = [
  { id: 'hybrid', label: 'All' },
  { id: 'subsonic', label: 'Library' },
  { id: 'ytmusic', label: 'YTMusic' },
]

function formatDuration(ms?: number) {
  const totalSeconds = Math.max(0, Math.floor((ms ?? 0) / 1000))
  if (!totalSeconds) return ''
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

function formatSearchDuration(song: SearchSong) {
  if (song.duration_ms) return formatDuration(song.duration_ms)
  if (song.duration_seconds) return formatDuration(song.duration_seconds * 1000)
  return ''
}

function subsonicArtworkUrl(subsonicSongId?: string): string {
  return subsonicSongId ? `/api/art/subsonic/${encodeURIComponent(subsonicSongId)}?size=512` : ''
}

function trackArtwork(track: PlaylistTrack): string {
  return track.art_url || track.thumbnail_url || track.thumbnail || track.thumbnails?.find((thumb) => thumb.url)?.url || subsonicArtworkUrl(track.subsonic_song_id)
}

function normalizeDetail(detail: PlaylistDetail): PlaylistDetail {
  return {
    ...detail,
    playlist: {
      ...detail.playlist,
      cover_url: detail.playlist.cover_url || detail.playlist.thumbnail_url || '',
    },
    tracks: (detail.tracks ?? []).map((track) => ({
      ...track,
      art_url: trackArtwork(track),
    })),
  }
}

function downloadJson(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

function safeFilename(name: string) {
  const cleaned = (name || 'playlist').replace(/[\\/:*?"<>|]+/g, '').trim().replace(/\s+/g, '_')
  return `${cleaned || 'playlist'}.json`
}

export function PlaylistEditPage() {
  const { playlistId = '' } = useParams()
  const player = useOutletContext<ReturnType<typeof usePlayer>>()
  const mobile = useMobileBrowse()
  const [detail, setDetail] = useState<PlaylistDetail | null>(null)
  const [error, setError] = useState('')
  const [mobileStatus, setMobileStatus] = useState('')
  const [busyTrackId, setBusyTrackId] = useState('')
  const [query, setQuery] = useState('')
  const [searchMode, setSearchMode] = useState<SearchMode>('hybrid')
  const [searchResults, setSearchResults] = useState<SearchSong[]>([])
  const [searching, setSearching] = useState(false)
  const [addingKey, setAddingKey] = useState('')
  const [draggedTrackId, setDraggedTrackId] = useState('')
  const [dragOverTrackId, setDragOverTrackId] = useState('')
  const [reorderBusy, setReorderBusy] = useState(false)
  const [openTrackMenuId, setOpenTrackMenuId] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null)
  const [subsonicQueuedTrackIds, setSubsonicQueuedTrackIds] = useState<Set<string>>(new Set())
  const [subsonicAvailability, setSubsonicAvailability] = useState<Record<string, boolean>>({})
  const [subsonicCheckingTrackIds, setSubsonicCheckingTrackIds] = useState<Set<string>>(new Set())
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null)

  const playlist = detail?.playlist
  const isSystemPlaylist = Boolean(playlist?.system_key)

  async function load() {
    if (!playlistId) return
    try {
      setError('')
      setDetail(normalizeDetail(await api.playlist(playlistId)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load playlist')
    }
  }

  useEffect(() => { setMobileStatus(''); void load() }, [playlistId])
  useEffect(() => { if (mobile) setOpenTrackMenuId('') }, [mobile])

  useEffect(() => {
    api.capabilities()
      .then(setCapabilities)
      .catch(() => setCapabilities(null))
  }, [])

  useEffect(() => {
    if (!openTrackMenuId) return

    function closeMenu(event: MouseEvent) {
      const target = event.target as HTMLElement | null
      if (!target?.closest('.playlist-track-menu-wrap')) setOpenTrackMenuId('')
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpenTrackMenuId('')
    }

    document.addEventListener('click', closeMenu)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('click', closeMenu)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [openTrackMenuId])

  const existingKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const track of detail?.tracks ?? []) {
      if (track.subsonic_song_id) keys.add(`subsonic:${track.subsonic_song_id}`)
      if (track.yt_video_id) keys.add(`yt:${track.yt_video_id}`)
      if (track.key) keys.add(track.key)
      keys.add(`text:${track.title}|${track.artist}`)
    }
    return keys
  }, [detail])

  function resultKey(song: SearchSong) {
    if (song.subsonic_song_id) return `subsonic:${song.subsonic_song_id}`
    const videoId = song.yt_video_id || song.video_id || song.videoId
    if (videoId) return `yt:${videoId}`
    return `text:${song.title}|${song.artist}`
  }

  async function search(event: FormEvent) {
    event.preventDefault()
    if (!query.trim()) return
    setSearching(true)
    setError('')
    try {
      const response = await api.search(query.trim(), searchMode)
      setSearchResults(response.songs ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed')
    } finally {
      setSearching(false)
    }
  }

  async function addSong(song: SearchSong) {
    if (!playlistId) return
    const key = resultKey(song)
    setAddingKey(key)
    setError('')
    try {
      setDetail(normalizeDetail(await api.addSongToPlaylist(playlistId, song)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add track')
    } finally {
      setAddingKey('')
    }
  }

  function moveTrack(tracks: PlaylistTrack[], draggedId: string, targetId: string): PlaylistTrack[] {
    const fromIndex = tracks.findIndex((track) => track.id === draggedId)
    const toIndex = tracks.findIndex((track) => track.id === targetId)
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return tracks

    const next = [...tracks]
    const [moved] = next.splice(fromIndex, 1)
    next.splice(toIndex, 0, moved)
    return next.map((track, index) => ({ ...track, position: index }))
  }

  async function persistReorder(nextTracks: PlaylistTrack[]) {
    if (!playlistId || !detail) return

    const previous = detail
    setReorderBusy(true)
    setError('')
    setDetail(normalizeDetail({ ...detail, tracks: nextTracks }))

    try {
      setDetail(normalizeDetail(await api.reorderPlaylistTracks(playlistId, nextTracks.map((track) => track.id))))
    } catch (err) {
      setDetail(previous)
      setError(err instanceof Error ? err.message : 'Could not reorder playlist')
    } finally {
      setReorderBusy(false)
    }
  }

  async function dropTrack(targetId: string) {
    if (!detail || isSystemPlaylist || reorderBusy || !draggedTrackId || draggedTrackId === targetId) {
      setDraggedTrackId('')
      setDragOverTrackId('')
      return
    }

    const nextTracks = moveTrack(detail.tracks, draggedTrackId, targetId)
    setDraggedTrackId('')
    setDragOverTrackId('')
    await persistReorder(nextTracks)
  }

  async function removeTrack(trackId: string) {
    if (!playlistId) return
    setBusyTrackId(trackId)
    setOpenTrackMenuId('')
    setError('')
    try {
      setDetail(normalizeDetail(await api.removePlaylistTrack(playlistId, trackId)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove track')
    } finally {
      setBusyTrackId('')
    }
  }

  function playTrack(track: PlaylistTrack) {
    setOpenTrackMenuId('')
    const action = player.run(() => api.playSong(track), 'play')
    if (mobile) void action.catch(err => setError(err instanceof Error ? err.message : 'Playback failed'))
  }

  function queueTrack(track: PlaylistTrack) {
    setOpenTrackMenuId('')
    player.run(() => api.queueSong(track))
  }

  function shareTrack(track: PlaylistTrack) {
    setOpenTrackMenuId('')
    const subsonicId = track.subsonic_song_id || ''
    const ytVideoId = track.yt_video_id || ''
    setShareTarget({
      resourceType: 'track',
      resourceId: subsonicId || ytVideoId,
      resourceSource: subsonicId ? 'subsonic' : 'ytmusic',
      title: track.title,
      artist: track.artist,
      album: track.album || '',
      durationMs: track.duration_ms || 0,
      artUrl: trackArtwork(track),
    })
  }

  function trackIsInSubsonic(track: PlaylistTrack) {
    return track.source === 'subsonic'
      || Boolean(track.subsonic_song_id)
      || subsonicAvailability[track.id] === true
  }

  async function resolveTrackSubsonicAvailability(track: PlaylistTrack) {
    if (
      !capabilities?.features.subsonic_import
      || trackIsInSubsonic(track)
      || subsonicCheckingTrackIds.has(track.id)
      || subsonicAvailability[track.id] === false
    ) return

    setSubsonicCheckingTrackIds((current) => new Set(current).add(track.id))
    try {
      const resolverKey = `playlist-track:${track.id}`
      const payload = await api.resolveSubsonicSongs([{
        key: resolverKey,
        title: track.title,
        artist: track.artist,
        album: track.album || undefined,
        duration_ms: track.duration_ms || undefined,
        yt_video_id: track.yt_video_id || undefined,
      }])
      const resolved = payload.songs?.[resolverKey]
      const available = Boolean(resolved?.available)
      setSubsonicAvailability((current) => ({ ...current, [track.id]: available }))

      const subsonicSongId = resolved?.subsonic_song_id
      if (available && subsonicSongId) {
        setDetail((current) => current ? normalizeDetail({
          ...current,
          tracks: current.tracks.map((item) => item.id === track.id
            ? { ...item, subsonic_song_id: subsonicSongId }
            : item),
        }) : current)
      }
    } catch {
      // Supplemental check only. Keep the menu usable if Subsonic is unavailable.
    } finally {
      setSubsonicCheckingTrackIds((current) => {
        const next = new Set(current)
        next.delete(track.id)
        return next
      })
    }
  }

  async function toggleTrackMenu(track: PlaylistTrack) {
    if (openTrackMenuId === track.id) {
      setOpenTrackMenuId('')
      return
    }
    setOpenTrackMenuId(track.id)
    if (!trackIsInSubsonic(track)) {
      await resolveTrackSubsonicAvailability(track)
    }
  }

  async function addTrackToSubsonic(track: PlaylistTrack) {
    if (subsonicQueuedTrackIds.has(track.id)) return
    setOpenTrackMenuId('')
    setError('')
    setSubsonicQueuedTrackIds((current) => new Set(current).add(track.id))
    try {
      await api.addSongToSubsonic(track)
    } catch (err) {
      setSubsonicQueuedTrackIds((current) => {
        const next = new Set(current)
        next.delete(track.id)
        return next
      })
      setError(err instanceof Error ? err.message : 'Could not add track to Subsonic')
    }
  }

  async function exportPlaylist() {
    if (!playlist || exporting) return
    setExporting(true)
    setError('')
    try {
      const payload = await api.exportPlaylist(playlist.id)
      downloadJson(safeFilename(playlist.name), payload)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export playlist')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="page-stack playlist-editor-page">
      <Link className="playlist-editor-back" to="/playlists">← Playlists</Link>

      <header className="playlist-editor-header">
        <div className="playlist-editor-cover">
          <Artwork src={playlist?.cover_url} alt={playlist?.name ?? 'Playlist cover'} size="md" />
        </div>
        <div className="playlist-editor-summary">
          <h1>{playlist?.name ?? 'Playlist'}</h1>
          <p className="playlist-editor-count">{detail?.tracks.length ?? playlist?.track_count ?? 0} tracks{isSystemPlaylist ? ' • system playlist' : ''}</p>
        </div>
        {playlist ? (
          <div className="playlist-editor-controls playlist-editor-icon-actions" aria-label="Playlist actions">
            <button className="playlist-editor-action-button primary" onClick={() => player.run(() => api.playPlaylist(playlist.id), 'play')} aria-label="Play playlist" title="Play playlist">
              <span aria-hidden="true">▶</span><span className="playlist-editor-action-tooltip" role="tooltip">Play playlist</span>
            </button>
            <button className="playlist-editor-action-button" onClick={() => player.run(() => api.playPlaylist(playlist.id, true), 'play')} aria-label="Shuffle play" title="Shuffle play">
              <span aria-hidden="true">⇄</span><span className="playlist-editor-action-tooltip" role="tooltip">Shuffle play</span>
            </button>
            <button type="button" className="playlist-editor-action-button" onClick={() => setImportOpen(true)} aria-label="Import playlist" title="Import playlist">
              <svg className="playlist-editor-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4M5 17v3h14v-3" /></svg>
              <span className="playlist-editor-action-tooltip" role="tooltip">Import playlist</span>
            </button>
            <button type="button" className="playlist-editor-action-button" onClick={() => void exportPlaylist()} disabled={exporting} aria-label={exporting ? 'Exporting playlist' : 'Export playlist'} title={exporting ? 'Exporting playlist…' : 'Export playlist'}>
              <svg className="playlist-editor-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21V10m0 0-4 4m4-4 4 4M5 7V4h14v3" /></svg>
              <span className="playlist-editor-action-tooltip" role="tooltip">{exporting ? 'Exporting…' : 'Export playlist'}</span>
            </button>
          </div>
        ) : null}
      </header>

      {error ? <div className="error-banner">{error}</div> : null}
      {mobile && mobileStatus ? <div className="info-banner" role="status">{mobileStatus}</div> : null}

      <section className="playlist-editor-layout">
        <div className="playlist-editor-track-section">
          <div className="playlist-editor-section-heading">
            <h2>Tracks</h2>
            <span className="muted">{isSystemPlaylist ? 'System playlist order is managed automatically.' : 'Drag to reorder'}</span>
          </div>

          {(detail?.tracks ?? []).length === 0 ? (
            <p className="playlist-editor-empty">No tracks in this playlist yet.</p>
          ) : (
            <div className="playlist-editor-track-list">
              {detail?.tracks.map((track, index) => (
                <div
                  className={`playlist-editor-track-row ${draggedTrackId === track.id ? 'dragging' : ''} ${dragOverTrackId === track.id && draggedTrackId !== track.id ? 'drop-target' : ''}${mobile && samePlayingTrack(track, player.player?.now_playing) ? ' mobile-browse-current' : ''}`}
                  key={track.id}
                  draggable={!isSystemPlaylist && !reorderBusy}
                  onClick={mobile ? event => {
                    if (draggedTrackId || reorderBusy || !(event.target instanceof Element) || event.target.closest('button,a,[role="link"],.playlist-editor-drag-handle,.playlist-track-menu-wrap,dialog')) return
                    playTrack(track)
                  } : undefined}
                  onDragStart={() => {
                    setDraggedTrackId(track.id)
                    setOpenTrackMenuId('')
                  }}
                  onDragEnd={() => {
                    setDraggedTrackId('')
                    setDragOverTrackId('')
                  }}
                  onDragEnter={() => {
                    if (!isSystemPlaylist && draggedTrackId && draggedTrackId !== track.id) setDragOverTrackId(track.id)
                  }}
                  onDragOver={(event) => {
                    if (!isSystemPlaylist) event.preventDefault()
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    void dropTrack(track.id)
                  }}
                >
                  <span className="playlist-editor-drag-handle" title={isSystemPlaylist ? 'System playlists cannot be reordered' : 'Drag to reorder'} aria-hidden="true">⠿</span>
                  <span className="playlist-editor-track-number">{index + 1}</span>
                  <Artwork src={trackArtwork(track)} alt={track.title} size="sm" />
                  <div className="playlist-editor-track-meta">
                    {mobile ? <button type="button" className="mobile-playlist-track-play" aria-label={`Play ${track.title}`} onClick={event => { event.stopPropagation(); if (!draggedTrackId && !reorderBusy) playTrack(track) }}><strong>{track.title}</strong></button> : <strong>{track.title}</strong>}
                    <span className="muted"><ArtistLink artist={track.artist} />{track.album ? <> • <AlbumLink album={track.album} artist={track.artist} source={track.source} mobileResolve={mobile}/></> : null}</span>
                  </div>
                  <span className="playlist-editor-duration">{formatDuration(track.duration_ms)}</span>
                  <div className="playlist-track-menu-wrap">
                    {mobile ? <MobileSongMenu song={track} player={player} onStatus={setMobileStatus} excludePlaylistId={playlistId}
                      onOpen={() => void resolveTrackSubsonicAvailability(track)}
                      importAction={capabilities?.features.subsonic_import && !trackIsInSubsonic(track) ? {
                        label: subsonicCheckingTrackIds.has(track.id) ? 'Checking library…' : subsonicQueuedTrackIds.has(track.id) ? 'Queued for Subsonic' : 'Add to Subsonic',
                        icon:'⇩',disabled:subsonicCheckingTrackIds.has(track.id) || subsonicQueuedTrackIds.has(track.id),run:() => addTrackToSubsonic(track)
                      } : undefined}
                      extraActions={[
                        {label:'Share track',icon:'↗',run:() => shareTrack(track)},
                        {label:isSystemPlaylist ? 'Unlike track' : 'Remove from playlist',icon:'×',danger:true,disabled:busyTrackId === track.id || reorderBusy,run:() => removeTrack(track.id)},
                      ]}
                    /> : <>
                    <button type="button" className="playlist-track-menu-button" aria-label={`More options for ${track.title}`} aria-expanded={openTrackMenuId === track.id} onClick={(event) => { event.stopPropagation(); void toggleTrackMenu(track) }}>⋯</button>
                    {openTrackMenuId === track.id ? (
                      <div className="playlist-track-menu-popover" role="menu" onClick={(event) => event.stopPropagation()}>
                        <button type="button" role="menuitem" onClick={() => playTrack(track)}><span className="playlist-track-menu-icon" aria-hidden="true">▶</span><span>Play now</span></button>
                        <button type="button" role="menuitem" onClick={() => queueTrack(track)}><span className="playlist-track-menu-icon" aria-hidden="true">+</span><span>Add to queue</span></button>
                        <button type="button" role="menuitem" onClick={() => shareTrack(track)}><span className="playlist-track-menu-icon" aria-hidden="true">↗</span><span>Share track</span></button>
                        {capabilities?.features.subsonic_import && !trackIsInSubsonic(track) ? (
                          subsonicCheckingTrackIds.has(track.id) ? (
                            <button type="button" role="menuitem" disabled><span className="playlist-track-menu-icon playlist-track-menu-icon-subsonic" aria-hidden="true">⇩</span><span>Checking library…</span></button>
                          ) : (
                            <button type="button" role="menuitem" disabled={subsonicQueuedTrackIds.has(track.id)} onClick={() => void addTrackToSubsonic(track)}><span className="playlist-track-menu-icon playlist-track-menu-icon-subsonic" aria-hidden="true">⇩</span><span>{subsonicQueuedTrackIds.has(track.id) ? 'Queued for Subsonic' : 'Add to Subsonic'}</span></button>
                          )
                        ) : null}
                        <div className="playlist-track-menu-divider" />
                        <button type="button" role="menuitem" className="danger" disabled={busyTrackId === track.id || reorderBusy} onClick={() => void removeTrack(track.id)}><span>{isSystemPlaylist ? 'Unlike track' : 'Remove from playlist'}</span></button>
                      </div>
                    ) : null}
                    </>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <aside className="playlist-editor-add-panel">
          <div className="playlist-editor-add-header">
            <h2>Add tracks</h2>
            <p className="muted">Search Helix and add songs directly.</p>
          </div>

          <div className="search-tabs playlist-editor-tabs">
            {SEARCH_MODES.map((mode) => (
              <button key={mode.id} type="button" className={`tab-button ${searchMode === mode.id ? 'active' : ''}`} onClick={() => setSearchMode(mode.id)}>{mode.label}</button>
            ))}
          </div>

          <form className="playlist-editor-search-form" onSubmit={search}>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search songs to add..." />
            <button className="primary" disabled={searching}>{searching ? 'Searching…' : 'Search'}</button>
          </form>

          <div className="playlist-editor-add-results">
            {searchResults.map((song) => {
              const key = resultKey(song)
              const alreadyAdded = existingKeys.has(key)
              return (
                <div className="playlist-editor-add-row" key={`${song.source ?? ''}-${key}-${song.title}`}>
                  <Artwork src={song.art_url || song.thumbnail_url || song.thumbnail} alt={song.title} size="sm" />
                  <div className="playlist-editor-track-meta">
                    <strong>{song.title}</strong>
                    <span className="muted"><ArtistLink artist={song.artist} />{song.album ? <> • <AlbumLink album={song.album} artist={song.artist} source={song.source} /></> : null}</span>
                  </div>
                  <span className="playlist-editor-add-duration">{formatSearchDuration(song)}</span>
                  <button disabled={alreadyAdded || addingKey === key} onClick={() => void addSong(song)}>{alreadyAdded ? 'Added' : addingKey === key ? 'Adding…' : 'Add'}</button>
                </div>
              )
            })}
          </div>
        </aside>
      </section>

      <ShareLinkModal target={shareTarget} onClose={() => setShareTarget(null)} />
      <PlaylistImportModal open={importOpen} playlistId={playlistId} playlistName={playlist?.name ?? 'playlist'} onClose={() => setImportOpen(false)} onImported={load} />
    </div>
  )
}
