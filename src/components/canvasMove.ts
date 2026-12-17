// "The canvas moved" (scroll, pinch, drag, the zoom buttons), for the menus and lists fixed to the
// screen. App reports each viewport change, including continued trackpad scrolling.
import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'

const listeners = new Set<() => void>()

export const canvasMoved = () => listeners.forEach((close) => close())

type MenuOptions = {
  open?: boolean
  trigger?: RefObject<HTMLElement | null>
  escape?: boolean
}

export function useCanvasMenu(onClose: () => void, { open = true, trigger, escape = true }: MenuOptions = {}) {
  const menu = useRef<HTMLDivElement>(null)
  const close = useEffectEvent(onClose)
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      const target = e.target as Node
      if (!menu.current?.contains(target) && !trigger?.current?.contains(target)) close()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    const moved = () => close()
    listeners.add(moved)
    window.addEventListener('pointerdown', outside)
    if (escape) window.addEventListener('keydown', key)
    return () => {
      listeners.delete(moved)
      window.removeEventListener('pointerdown', outside)
      if (escape) window.removeEventListener('keydown', key)
    }
  }, [open, trigger, escape])
  return menu
}
