// "The canvas moved" (scroll, pinch, drag, the zoom buttons), for the menus and lists fixed to the
// screen: they close, so none follows the view. React Flow's useOnViewportChange holds one listener
// for the whole canvas (the last component to render takes it), so App listens once and passes it on.
import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'

const EVENT = 'pelota:canvas-move'

export const canvasMoved = () => window.dispatchEvent(new Event(EVENT))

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
    window.addEventListener(EVENT, moved)
    window.addEventListener('pointerdown', outside)
    if (escape) window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener(EVENT, moved)
      window.removeEventListener('pointerdown', outside)
      if (escape) window.removeEventListener('keydown', key)
    }
  }, [open, trigger, escape])
  return menu
}
