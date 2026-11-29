import { useEffect } from 'react'
import { flushSync } from 'react-dom'

// Adapt touch handles to the existing playlist editor's drag/drop callbacks.
// The editor remains responsible for track identity, ordering, save and rollback.
export function useMobilePlaylistTouch(enabled: boolean, route: string) {
  useEffect(() => {
    if (!enabled || !route.startsWith('/playlists')) return
    type Drag = { pointer: number; row: HTMLElement; handle: HTMLElement; list: HTMLElement; scroll: HTMLElement; startY: number; y: number; x: number; active: boolean; target: HTMLElement | null; frame: number; ghost: HTMLElement | null }
    let drag: Drag | null = null
    const send = (node: HTMLElement, type: string) => node.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))
    const updateTarget = (d: Drag) => {
      const row = document.elementFromPoint(d.x, d.y)?.closest<HTMLElement>('.playlist-editor-track-row')
      if (!row || !d.list.contains(row) || row === d.target) return
      d.target = row
      send(row, 'dragenter')
      send(row, 'dragover')
    }
    const tick = () => {
      const d = drag
      if (!d || !d.active) return
      if (!d.row.isConnected) { finish(false); return }
      const rect = d.scroll.getBoundingClientRect()
      const edge = Math.min(64, rect.height / 4)
      let step = 0
      if (d.y < rect.top + edge) step = -Math.min(16, Math.max(0, (rect.top + edge - d.y) / 4))
      else if (d.y > rect.bottom - edge) step = Math.min(16, Math.max(0, (d.y - rect.bottom + edge) / 4))
      if (step) d.scroll.scrollTop += step
      // Keep the target in sync even when the finger is stationary and the list scrolls.
      updateTarget(d)
      d.frame = requestAnimationFrame(tick)
    }
    function finish(commit: boolean) {
      const d = drag
      if (!d) return
      drag = null
      cancelAnimationFrame(d.frame)
      if (d.active && d.row.isConnected) {
        if (commit && d.target?.isConnected && d.target !== d.row) flushSync(() => { send(d.target!, 'drop') })
        flushSync(() => { send(d.row, 'dragend') })
      }
      d.ghost?.remove()
      d.row.classList.remove('mobile-playlist-drag-source')
      d.list.classList.remove('mobile-playlist-dragging')
      if (d.handle.hasPointerCapture(d.pointer)) d.handle.releasePointerCapture(d.pointer)
    }
    function down(e: PointerEvent) {
      if (!(e.target instanceof Element)) return
      // A sheet's backdrop is painted by its owning menu; dismiss on outside tap.
      const open = document.querySelector<HTMLElement>('.playlist-library-menu[open]')
      if (open && open.contains(e.target) && !e.target.closest('.playlist-card-menu-popover, summary')) {
        ;(open as HTMLDetailsElement).open = false
        e.preventDefault(); return
      }
      const trackMenu = document.querySelector<HTMLElement>('.playlist-track-menu-wrap:has(.playlist-track-menu-popover)')
      if (trackMenu && trackMenu.contains(e.target) && !e.target.closest('.playlist-track-menu-popover, .playlist-track-menu-button')) {
        trackMenu.querySelector<HTMLButtonElement>('.playlist-track-menu-button')?.click()
        e.preventDefault(); return
      }
      if (drag || e.button !== 0 || e.pointerType === 'mouse') return
      const handle = e.target.closest<HTMLElement>('.playlist-editor-drag-handle')
      const row = handle?.closest<HTMLElement>('.playlist-editor-track-row[draggable="true"]')
      const list = row?.closest<HTMLElement>('.playlist-editor-track-list')
      const scroll = row?.closest<HTMLElement>('.app-main-area')
      if (!handle || !row || !list || !scroll) return
      e.preventDefault()
      handle.setPointerCapture(e.pointerId)
      drag = { pointer: e.pointerId, row, handle, list, scroll, startY: e.clientY, y: e.clientY, x: e.clientX, active: false, target: row, frame: 0, ghost: null }
    }
    function move(e: PointerEvent) {
      const d = drag
      if (!d || e.pointerId !== d.pointer) return
      d.x = e.clientX; d.y = e.clientY
      if (!d.active && Math.abs(d.y - d.startY) >= 5) {
        d.active = true
        // React's existing handlers use state for draggedTrackId; commit before drop.
        flushSync(() => { send(d.row, 'dragstart') })
        const rect = d.row.getBoundingClientRect()
        const ghost = d.row.cloneNode(true) as HTMLElement
        ghost.classList.remove('dragging', 'drop-target')
        ghost.classList.add('mobile-playlist-drag-ghost')
        ghost.setAttribute('aria-hidden', 'true')
        ghost.setAttribute('inert', '')
        ghost.style.setProperty('left', `${rect.left}px`, 'important')
        ghost.style.setProperty('width', `${rect.width}px`, 'important')
        ghost.style.setProperty('top', `${d.y - rect.height / 2}px`, 'important')
        d.row.closest('.helix-mobile-shell')?.appendChild(ghost)
        d.ghost = ghost
        d.row.classList.add('mobile-playlist-drag-source')
        d.list.classList.add('mobile-playlist-dragging')
        d.frame = requestAnimationFrame(tick)
      }
      if (d.active) {
        e.preventDefault()
        if (d.ghost) d.ghost.style.setProperty('top', `${d.y - d.ghost.offsetHeight / 2}px`, 'important')
        updateTarget(d)
      }
    }
    function up(e: PointerEvent) { if (drag?.pointer === e.pointerId) { if (drag.active) { drag.x = e.clientX; drag.y = e.clientY; updateTarget(drag) }; finish(true) } }
    function cancel(e: PointerEvent) { if (drag?.pointer === e.pointerId) finish(false) }
    function key(e: KeyboardEvent) { if (e.key === 'Escape') finish(false) }
    function closeLibrarySheet(e: MouseEvent) {
      if (!(e.target instanceof Element)) return
      const action = e.target.closest('.playlist-card-menu-popover button:not(:disabled), .playlist-card-menu-popover a')
      const menu = action?.closest<HTMLDetailsElement>('.playlist-library-menu[open]')
      if (menu) menu.open = false
    }
    document.addEventListener('pointerdown', down, { passive: false })
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('lostpointercapture', cancel)
    window.addEventListener('keydown', key)
    document.addEventListener('click', closeLibrarySheet)
    return () => {
      finish(false)
      document.removeEventListener('pointerdown', down)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('lostpointercapture', cancel)
      window.removeEventListener('keydown', key)
      document.removeEventListener('click', closeLibrarySheet)
    }
  }, [enabled, route])
}
