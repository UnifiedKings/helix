// Two seconds of generated digital silence, no additional media element.
let url: string | undefined
export function silentWavUrl(): string {
  if (url) return url
  const rate = 8000, count = rate * 2
  const buffer = new ArrayBuffer(44 + count * 2)
  const v = new DataView(buffer)
  const tag = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) v.setUint8(offset + i, value.charCodeAt(i))
  }
  tag(0, 'RIFF'); v.setUint32(4, buffer.byteLength - 8, true); tag(8, 'WAVE')
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true)
  v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, 'data'); v.setUint32(40, count * 2, true)
  url = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }))
  return url
}
