// "The canvas moved" (scroll, pinch, drag, the zoom buttons), for the menus and lists fixed to the
// screen: they close, so none follows the view. React Flow's useOnViewportChange holds one listener
// for the whole canvas (the last component to render takes it), so App listens once and passes it on.
import { useEffect, useRef } from 'react'

const EVENT = 'pelota:canvas-move'

export const canvasMoved = () => window.dispatchEvent(new Event(EVENT))

export function useOnCanvasMove(fn: () => void) {
  const latest = useRef(fn)
  useEffect(() => {
    latest.current = fn
  })
  useEffect(() => {
    const on = () => latest.current()
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
}
