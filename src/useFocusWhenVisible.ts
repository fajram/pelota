import { useEffect, type RefObject } from 'react'

/**
 * Focus an input once it can take focus. React Flow keeps new nodes hidden
 * until they're measured, so `autoFocus` alone silently fails on fresh nodes.
 */
export function useFocusWhenVisible(
  ref: RefObject<HTMLInputElement | HTMLTextAreaElement | null>,
  active: boolean,
) {
  useEffect(() => {
    if (!active) return
    let frame = 0
    let tries = 0
    const attempt = () => {
      const el = ref.current
      if (!el || document.activeElement === el) return
      el.focus({ preventScroll: true })
      const len = el.value.length
      el.setSelectionRange(len, len)
      if (document.activeElement !== el && tries++ < 20) frame = requestAnimationFrame(attempt)
    }
    attempt()
    return () => cancelAnimationFrame(frame)
  }, [ref, active])
}
