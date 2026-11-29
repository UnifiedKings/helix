// Shared artwork selection. Image loading, unlike fetch(), supports ordinary
// cross-origin cover images without requiring CORS permission.
export type ArtworkInput = { trackId?: string; src?: string; title?: string; artist?: string; album?: string; subsonicSongId?: string; size?: number }
export function artworkCandidates(input: ArtworkInput): string[] {
  const urls: string[] = []
  try { if (input.src?.trim()) urls.push(new URL(input.src.trim(), location.href).href) } catch { /* invalid primary */ }
  if (input.title || input.subsonicSongId) {
    const params = new URLSearchParams({ size: String(input.size ?? 512) })
    if (input.subsonicSongId) params.set('subsonic_song_id', input.subsonicSongId)
    if (input.title) params.set('title', input.title)
    if (input.artist) params.set('artist', input.artist)
    if (input.album) params.set('album', input.album)
    urls.push(new URL(`/api/art/resolve?${params}`, location.href).href)
  }
  return [...new Set(urls)]
}
const cache = new Map<string, Promise<string>>()
function cacheKey(input: ArtworkInput, candidates = artworkCandidates(input)): string {
  return JSON.stringify([input.trackId, candidates])
}

// Evict only the matching successful selection, never a newer in-flight entry.
export function invalidateCover(input: ArtworkInput, url: string): void {
  const key = cacheKey(input)
  const entry = cache.get(key)
  if (entry) void entry.then(resolved => {
    if (resolved === url && cache.get(key) === entry) cache.delete(key)
  })
}
function imageLoads(url: string): Promise<boolean> {
  return new Promise(resolve => {
    const image = new Image()
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer); image.onload = image.onerror = null; resolve(ok)
    }
    const timer = setTimeout(() => finish(false), 15000)
    image.onload = () => finish(image.naturalWidth > 0)
    image.onerror = () => finish(false)
    image.src = url
    if (image.complete) finish(image.naturalWidth > 0)
  })
}
export function resolveCover(input: ArtworkInput): Promise<string> {
  const candidates = artworkCandidates(input)
  const key = cacheKey(input, candidates)
  const existing = cache.get(key)
  if (existing) return existing
  const pending = (async () => {
    for (const url of candidates) if (await imageLoads(url)) return url
    return ''
  })()
  if (cache.size >= 128) cache.delete(cache.keys().next().value!)
  cache.set(key, pending)
  void pending.then(url => { if (!url && cache.get(key) === pending) cache.delete(key) })
  return pending
}
