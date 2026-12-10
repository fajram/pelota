import { useEffect, useState } from 'react'

/** A file's Mermaid diagram as SVG, in the page's theme. Mermaid loads on first use; strict mode sanitises; `fallback` if it doesn't parse. */
export function Diagram({ code, fallback }: { code: string; fallback: React.ReactNode }) {
  const dark = useDark()
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let live = true
    void draw(code, dark).then(
      (out) => {
        if (!live) return
        setSvg(out)
        setFailed(false)
      },
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [code, dark])

  if (failed) return <>{fallback}</>
  if (svg === null) return <div className="diagram is-loading" />
  return <div className="diagram" dangerouslySetInnerHTML={{ __html: svg }} />
}

let seq = 0
/** Mermaid's settings are global, so drawings take turns. */
let queue: Promise<unknown> = Promise.resolve()

function draw(code: string, dark: boolean): Promise<string> {
  const run = queue.then(async () => {
    const { default: mermaid } = await import('mermaid')
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: dark ? 'dark' : 'neutral',
      fontFamily: getComputedStyle(document.body).fontFamily,
    })
    await mermaid.parse(code) // throws before drawing a broken one
    const { svg } = await mermaid.render(`pelota-diagram-${++seq}`, code)
    return svg
  })
  queue = run.catch(() => {})
  return run
}

function useDark() {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const m = matchMedia('(prefers-color-scheme: dark)')
    const on = () => setDark(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return dark
}
