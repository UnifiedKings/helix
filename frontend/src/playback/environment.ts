// Fixed for this document's lifetime; never switch engines mid-track.
export const isPwa = typeof window !== 'undefined' && (
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true
)
