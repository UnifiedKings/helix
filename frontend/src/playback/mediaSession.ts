/* Adapted from Refaudio (https://github.com/grivia0/Refaudio), MIT.
 * Copyright (c) 2026 grivia0. See frontend/public/licenses/refaudio.txt. */
import { traceMedia } from '../hooks/mediaDiagnostics'
import type { QueueItem } from '../api/types'
import { resolveCover } from './artwork'

export function configureAudioSession() {
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
    if (session && session.type !== 'playback') session.type = 'playback'
  } catch { /* browser may deny changes while hidden and silent */ }
}

let metadataKey = ''
let artworkRequest: AbortController | null = null
let metadataGeneration = 0

function publishMetadata(track: QueueItem, artwork: MediaImage[]) {
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title, artist: track.artist, album: track.album || '', artwork,
  })
}

function artworkData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Invalid artwork data'))
    reader.onerror = () => reject(new Error('Artwork read failed'))
    reader.readAsDataURL(blob)
  })
}

async function resolveArtwork(track: QueueItem, token: number, signal: AbortSignal) {
  const url = await resolveCover({ trackId: track.id, src: track.art_url, title: track.title, artist: track.artist, album: track.album, subsonicSongId: track.subsonic_song_id })
  if (signal.aborted || token !== metadataGeneration || !url) return
  // A readable image is optional: CORS failure must never select different art.
  let artwork: MediaImage[] = [{ src: url }]
  try {
    const response = await fetch(url, { credentials: 'same-origin', signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const blob = await response.blob()
    if (!blob.type.startsWith('image/') || !blob.size || blob.size > 5 * 1024 * 1024) throw new Error('Unsupported artwork response')
    const data = await artworkData(blob)
    artwork = [{ src: data, type: blob.type }, { src: url }]
  } catch (error) {
    if (signal.aborted || token !== metadataGeneration) return
    traceMedia('pwa-artwork-direct-url', null, { message: error instanceof Error ? error.name : 'unknown' })
  }
  if (signal.aborted || token !== metadataGeneration) return
  publishMetadata(track, artwork)
  traceMedia('pwa-artwork-ready', null, { trackId: track.id, inline: artwork.length > 1 })
}

export function metadata(track: QueueItem | null) {
  try {
    if (!('mediaSession' in navigator)) return
    const key = track ? JSON.stringify([track.id, track.title, track.artist, track.album, track.art_url, track.subsonic_song_id]) : ''
    if (key === metadataKey && Boolean(navigator.mediaSession.metadata) === Boolean(track)) return
    artworkRequest?.abort(); artworkRequest = null
    const token = ++metadataGeneration
    if (!track) { navigator.mediaSession.metadata = null; metadataKey = ''; return }
    publishMetadata(track, [])
    metadataKey = key
    const controller = new AbortController(); artworkRequest = controller
    void resolveArtwork(track, token, controller.signal).catch(() => undefined)
  } catch { /* optional capability */ }
}

export function playbackState(state: MediaSessionPlaybackState) {
  try { if (navigator.mediaSession.playbackState !== state) navigator.mediaSession.playbackState = state } catch { /* optional */ }
}

export function trackPosition(duration: number, position: number, playbackRate = 1) {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return
  try { navigator.mediaSession.setPositionState({ duration, position: Math.min(duration, Math.max(0, position)), playbackRate }) } catch { /* optional */ }
}
export function position(audio: HTMLAudioElement) { trackPosition(audio.duration, audio.currentTime, audio.playbackRate) }
export function clearPosition() {
  try { navigator.mediaSession.setPositionState() } catch { /* optional */ }
}
export function bindActions(actions: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> | null, audio?: HTMLAudioElement | null | (() => HTMLAudioElement | null), reason = 'initial') {
  const names: MediaSessionAction[] = ['play','pause','nexttrack','previoustrack','stop','seekto','seekforward','seekbackward']
  for (const name of names) {
    try {
      const action = actions?.[name]
      navigator.mediaSession.setActionHandler(name, action ? details => {
        traceMedia('pwa-media-action', typeof audio === 'function' ? audio() : audio, { action: name })
        action(details)
      } : null)
      traceMedia('pwa-media-binding', typeof audio === 'function' ? audio() : audio, { action: name, reason, enabled: !!action })
    } catch (error) {
      traceMedia('pwa-media-binding-error', typeof audio === 'function' ? audio() : audio, { action: name, reason, message: String(error) })
    }
  }
}
