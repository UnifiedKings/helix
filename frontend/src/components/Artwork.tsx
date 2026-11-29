import { useEffect, useMemo, useState } from 'react'
import { isPwa } from '../playback/environment'
import { resolveCover } from '../playback/artwork'

type Props = {
  trackId?: string
  src?: string
  alt: string
  size?: 'sm' | 'md' | 'lg'
  artist?: string
  album?: string
  subsonicSongId?: string
}

function SharedTrackArtwork({ trackId, src, alt, size = 'md', artist, album, subsonicSongId }: Props) {
  const key = JSON.stringify([trackId, src, alt, artist, album, subsonicSongId, size])
  const [resolved, setResolved] = useState<{ key: string; url: string } | null>(null)
  const [loaded, setLoaded] = useState('')
  useEffect(() => {
    let current = true
    void resolveCover({ trackId, src, title: alt, artist, album, subsonicSongId, size: size === 'sm' ? 128 : 512 }).then(url => {
      if (current) setResolved({ key, url })
    })
    return () => { current = false }
  }, [key, trackId, src, alt, artist, album, subsonicSongId, size])
  const displaySrc = resolved?.key === key ? resolved.url : ''
  const imageKey = JSON.stringify([key, displaySrc])
  if (!displaySrc) return <div className={`artwork artwork-${size} artwork-empty`}>♪</div>
  return (
    <div className={`artwork artwork-${size}`} style={{ position: 'relative', overflow: 'hidden' }}>
      {loaded !== imageKey ? <div className={`artwork artwork-${size} artwork-empty`} style={{ position: 'absolute', inset: 0 }}>♪</div> : null}
      <img key={imageKey} src={displaySrc} alt={alt} className={`artwork artwork-${size}`}
        style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: loaded === imageKey ? 1 : 0 }}
        onLoad={() => setLoaded(imageKey)} onError={() => setLoaded('')} />
    </div>
  )
}

export function Artwork(props: Props) {
  return isPwa && props.trackId ? <SharedTrackArtwork {...props} /> : <StandardArtwork {...props} />
}

// Preserve ordinary library and desktop image loading.
function StandardArtwork({ src, alt, size = 'md', artist, album, subsonicSongId }: Props) {
  const primary = (src || '').trim()
  const fallback = useMemo(() => {
    if (!alt && !subsonicSongId) return ''
    const params = new URLSearchParams({ size: size === 'sm' ? '128' : '512' })
    if (subsonicSongId) params.set('subsonic_song_id', subsonicSongId)
    if (alt) params.set('title', alt)
    if (artist) params.set('artist', artist)
    if (album) params.set('album', album)
    return `/api/art/resolve?${params.toString()}`
  }, [alt, artist, album, size, subsonicSongId])
  const [failedPrimary, setFailedPrimary] = useState(false)
  const [failedFallback, setFailedFallback] = useState(false)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    setFailedPrimary(false)
    setFailedFallback(false)
    setLoaded(false)
  }, [primary, fallback])

  const useFallback = !primary || failedPrimary
  const displaySrc = useFallback ? (failedFallback ? '' : fallback) : primary

  if (!displaySrc) return <div className={`artwork artwork-${size} artwork-empty`}>♪</div>

  return (
    <div className={`artwork artwork-${size}`} style={{ position: 'relative', overflow: 'hidden' }}>
      {!loaded ? <div className={`artwork artwork-${size} artwork-empty`} style={{ position: 'absolute', inset: 0 }}>♪</div> : null}
      <img
        key={displaySrc}
        src={displaySrc}
        alt={alt}
        className={`artwork artwork-${size}`}
        style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: loaded ? 1 : 0 }}
        onLoad={() => setLoaded(true)}
        onError={() => {
          setLoaded(false)
          if (useFallback) setFailedFallback(true)
          else setFailedPrimary(true)
        }}
      />
    </div>
  )
}
