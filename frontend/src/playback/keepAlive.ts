/* Adapted from Refaudio (https://github.com/grivia0/Refaudio), MIT.
 * Copyright (c) 2026 grivia0. See frontend/public/licenses/refaudio.txt. */
import { traceMedia } from '../hooks/mediaDiagnostics'

export class KeepAlive {
  private url: string | null = null
  private audio: HTMLAudioElement | null = null
  private generation = 0
  private limit?: number
  private handover?: number
  private held = false
  private pendingPlay = false
  private enabled = true

  initialize() {
    if (this.audio) return
    try {
      const flag = new URLSearchParams(window.location.search).get('pwaKeepAlive')
      if (flag === '0' || flag === '1') localStorage.setItem('helix.pwa.keepAlive', flag)
      this.enabled = localStorage.getItem('helix.pwa.keepAlive') !== '0'
    } catch { /* default enabled */ }
    const audio = new Audio(this.silenceUrl())
    audio.loop = true
    audio.preload = 'auto'
    audio.setAttribute('data-helix-audio', 'pwa-silent')
    audio.setAttribute('playsinline', '')
    audio.setAttribute('aria-hidden', 'true')
    audio.tabIndex = -1
    audio.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none;'
    for (const event of ['playing', 'pause', 'error', 'ended']) {
      audio.addEventListener(event, () => {
        traceMedia(`pwa-keepalive-${event}`, audio, { held: this.held, code: audio.error?.code })
        if (event === 'playing' && !this.held) audio.pause()
      })
    }
    document.body.append(audio)
    this.audio = audio
    traceMedia('pwa-keepalive-initialized', audio, { enabled: this.enabled })
  }

  private silenceUrl() {
    if (this.url) return this.url
    const samples = 8000
    const bytes = new Uint8Array(44 + samples)
    const view = new DataView(bytes.buffer)
    const text = (offset: number, value: string) => {
      for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i)
    }
    text(0, 'RIFF'); view.setUint32(4, 36 + samples, true)
    text(8, 'WAVE'); text(12, 'fmt '); view.setUint32(16, 16, true)
    view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, 8000, true); view.setUint32(28, 8000, true)
    view.setUint16(32, 1, true); view.setUint16(34, 8, true)
    text(36, 'data'); view.setUint32(40, samples, true); bytes.fill(0x80, 44)
    this.url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
    return this.url
  }

  hold(reason = 'unspecified') {
    if (!this.audio) this.initialize()
    const audio = this.audio
    if (!audio || !this.enabled) {
      traceMedia('pwa-keepalive-disabled', audio, { reason })
      return
    }
    this.generation++
    this.held = true
    window.clearTimeout(this.limit); window.clearTimeout(this.handover)
    this.handover = undefined
    traceMedia('pwa-keepalive-hold', audio, { reason })
    // Start in the command's own task, before interrupting real playback.
    if (audio.paused && !this.pendingPlay) {
      this.pendingPlay = true
      void audio.play().then(() => {
        if (this.audio !== audio) return
        this.pendingPlay = false
        traceMedia('pwa-keepalive-play-resolved', audio, { held: this.held })
        if (!this.held) audio.pause()
      }).catch(error => {
        if (this.audio !== audio) return
        this.pendingPlay = false
        traceMedia('pwa-keepalive-play-rejected', audio, { name: error?.name, message: String(error) })
      })
    }
    this.limit = window.setTimeout(() => this.release('timeout'), 30 * 60 * 1000)
  }

  releaseSoon() {
    if (!this.held || this.handover !== undefined) return
    const generation = this.generation
    this.handover = window.setTimeout(() => {
      this.handover = undefined
      if (generation === this.generation) this.release('handover')
    }, 1000)
  }

  release(reason = 'explicit') {
    this.generation++
    this.held = false
    window.clearTimeout(this.limit); window.clearTimeout(this.handover)
    this.handover = undefined
    const audio = this.audio
    if (!audio) return
    traceMedia('pwa-keepalive-release', audio, { reason })
    // Retain the element and its source for the next handover.
    audio.pause()
  }

  dispose() {
    this.release('shutdown')
    const audio = this.audio
    this.audio = null
    this.pendingPlay = false
    if (audio) { audio.removeAttribute('src'); audio.load(); audio.remove() }
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = null
  }
}
