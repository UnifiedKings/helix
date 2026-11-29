import { useState, type KeyboardEvent, type MouseEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import type { SearchAlbum } from '../api/types'

const resolvedAlbums = new Map<string, { id: string; source?: string }>()

type Props = {
  album?: string | null
  artist?: string | null
  albumId?: string | null
  source?: string | null
  className?: string
  mobileResolve?: boolean
}

function albumCacheKey(album: string, artist?: string | null) {
  return `${album.trim().toLocaleLowerCase()}::${(artist || '').trim().toLocaleLowerCase()}`
}
function normalized(value?: string | null) {
  return (value || '').trim().toLocaleLowerCase()
}
function albumTarget(match: SearchAlbum) {
  const local = match.source === 'subsonic' && Boolean(match.subsonic_album_id)
  const id = String(local ? match.subsonic_album_id : match.yt_browse_id || match.browse_id || match.browseId || match.subsonic_album_id || '')
  return { id, source: local || (!match.yt_browse_id && !match.browse_id && !match.browseId && match.subsonic_album_id) ? 'subsonic' : match.source === 'subsonic' ? 'ytmusic' : match.source }
}
async function resolveMobileAlbum(title: string, artist: string) {
  const same = (a?: string | null, b?: string | null) => normalized(a).replace(/\s+/g, ' ') === normalized(b).replace(/\s+/g, ' ')
  for (const query of [...new Set([`${artist} ${title}`.trim(), title])]) {
    try {
      const payload = await api.search(query, 'hybrid')
      const matches = payload.albums.filter(a => same(a.title, title) && (!artist || same(a.artist, artist)))
      for (const match of matches) { const target = albumTarget(match); if (target.id) return target }
    } catch { /* Try the next lookup independently. */ }
  }
  if (artist) {
    try {
      const result = await api.searchArtists(artist)
      const exact = result.artists.find(a => same(a.name, artist))
      const id = exact?.browse_id || exact?.artist_id
      if (id) {
        const catalog = await api.artistAlbums(id)
        const matches = [...catalog.albums, ...catalog.singles].filter(a => same(a.title, title))
        for (const match of matches) { const target = albumTarget(match); if (target.id) return target }
      }
    } catch { /* Report failure rather than opening an unrelated album. */ }
  }
  return undefined
}

export function AlbumLink({ album, artist, albumId, source, className = '', mobileResolve = false }: Props) {
  const navigate = useNavigate()
  const title = (album || '').trim()
  const artistName = (artist || '').trim()
  const [pending, setPending] = useState(false)
  const [failedKey, setFailedKey] = useState('')
  const cacheKey = `${mobileResolve ? 'mobile:' : ''}${albumCacheKey(title, artistName)}`

  async function openAlbum(event?: MouseEvent<HTMLSpanElement> | KeyboardEvent<HTMLSpanElement>) {
    event?.preventDefault()
    event?.stopPropagation()
    if (!title || pending) return
    let resolvedId = (albumId || '').trim()
    let resolvedSource = (source || '').trim() || undefined
    if (!resolvedId) {
      const cached = resolvedAlbums.get(cacheKey)
      if (cached) { resolvedId = cached.id; resolvedSource = cached.source }
    }
    if (!resolvedId && mobileResolve) {
      setPending(true); setFailedKey('')
      try {
        const match = await resolveMobileAlbum(title, artistName)
        if (match) { resolvedId = match.id; resolvedSource = match.source; resolvedAlbums.set(cacheKey, match) }
        else setFailedKey(cacheKey)
      } finally { setPending(false) }
    } else if (!resolvedId) {
      try {
        const normalizedTitle = normalized(title)
        const normalizedArtist = normalized(artistName)
        const searchQueries = artistName ? [`${artistName} ${title}`, title] : [title]
        for (const query of searchQueries) {
          const payload = await api.search(query, 'hybrid')
          const exactTitleMatches = payload.albums.filter(candidate => normalized(candidate.title) === normalizedTitle)
          const match = normalizedArtist ? exactTitleMatches.find(candidate => normalized(candidate.artist) === normalizedArtist) : exactTitleMatches[0] || payload.albums[0]
          if (!match) continue
          resolvedId = String(match.yt_browse_id || match.browse_id || match.browseId || match.subsonic_album_id || '')
          resolvedSource = match.source || resolvedSource
          if (resolvedId) { resolvedAlbums.set(cacheKey, { id: resolvedId, source: resolvedSource }); break }
        }
      } catch { return }
    }
    if (!resolvedId) return
    const path = `/albums/${encodeURIComponent(resolvedId)}`
    navigate(resolvedSource === 'subsonic' ? `${path}?source=subsonic` : path)
  }
  if (!title) return null
  return <span className={`artist-inline-link album-inline-link${className ? ` ${className}` : ''}`} role="link" tabIndex={0} title={`Open ${title}`} aria-busy={mobileResolve && pending ? true : undefined} onClick={event => { void openAlbum(event) }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') void openAlbum(event) }}>
    {mobileResolve && pending ? `${title} — Opening…` : mobileResolve && failedKey === cacheKey ? `${title} — Not found, tap to retry` : title}
  </span>
}
