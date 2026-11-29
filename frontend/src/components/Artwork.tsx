import { useCallback, useEffect, useMemo, useState } from 'react'
import { isPwa } from '../playback/environment'
import { resolveCover, invalidateCover, type ArtworkInput } from '../playback/artwork'

type Props = {
  trackId?: string
  src?: string
  alt: string
  size?: 'sm' | 'md' | 'lg'
  artist?: string
  album?: string
  subsonicSongId?: string
}

const retryDelays = [1000, 3000]

export function Artwork({ trackId, src, alt, size = 'md', artist, album, subsonicSongId }: Props) {
  // Current PWA tracks use exactly the same resolution key as Media Session.
  const input = useMemo<ArtworkInput>(() => ({
    trackId: isPwa ? trackId : undefined,
    src, title: alt, artist, album, subsonicSongId,
    size: isPwa && trackId ? 512 : size === 'sm' ? 128 : 512,
  }), [trackId, src, alt, artist, album, subsonicSongId, size])
  // A different cover gets a fresh component, rather than resetting state in
  // an effect that could race with a cached image's load event.
  return <CoverImage key={JSON.stringify(input)} input={input} alt={alt} size={size} />
}

function CoverImage({ input, alt, size }: { input: ArtworkInput; alt: string; size: NonNullable<Props['size']> }) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ attempt: number; url: string } | null>(null)
  const [loadedAttempt, setLoadedAttempt] = useState(-1)
  const [failedAttempt, setFailedAttempt] = useState(-1)

  useEffect(() => {
    let active = true
    void resolveCover(input).then(url => {
      if (active) setResult({ attempt, url })
    }, () => {
      if (active) setResult({ attempt, url: '' })
    })
    return () => { active = false }
  }, [input, attempt])

  const current = result?.attempt === attempt ? result : null
  const failed = failedAttempt === attempt || (current !== null && !current.url)

  useEffect(() => {
    if (!failed || attempt >= retryDelays.length) return
    const timer = window.setTimeout(() => setAttempt(previous => previous === attempt ? previous + 1 : previous), retryDelays[attempt])
    return () => window.clearTimeout(timer)
  }, [failed, attempt])

  const displaySrc = !failed ? current?.url || '' : ''
  const markFailed = useCallback(() => {
    if (!displaySrc) return
    invalidateCover(input, displaySrc)
    setFailedAttempt(attempt)
  }, [input, displaySrc, attempt])
  const inspectImage = useCallback((image: HTMLImageElement | null) => {
    if (!image?.complete) return
    if (image.naturalWidth > 0) setLoadedAttempt(attempt)
    else markFailed()
  }, [attempt, markFailed])

  const loaded = loadedAttempt === attempt && Boolean(displaySrc)
  if (!displaySrc) return <div className={`artwork artwork-${size} artwork-empty`}>♪</div>
  return (
    <div className={`artwork artwork-${size}`} style={{ position: 'relative', overflow: 'hidden' }}>
      {!loaded ? <div className={`artwork artwork-${size} artwork-empty`} style={{ position: 'absolute', inset: 0 }}>♪</div> : null}
      <img key={`${attempt}:${displaySrc}`} ref={inspectImage} src={displaySrc} alt={alt}
        className={`artwork artwork-${size}`}
        style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: loaded ? 1 : 0 }}
        onLoad={event => inspectImage(event.currentTarget)} onError={markFailed} />
    </div>
  )
}
