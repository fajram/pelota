import { UnwrapIcon, WrapIcon } from '@primer/octicons-react'
import { trackBrackets } from '../brackets'
import { CodeFind } from './CodeFind'
import { revealText } from '../revealText'
import { updateTab, useTabs } from '../tabs'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { isCodeFile } from '../util'
import { codeKeyDown } from '../codeKeyDown'

export function WrapButton({ wrapped, toggle }: { wrapped: boolean; toggle: () => void }) {
  const Icon = wrapped ? UnwrapIcon : WrapIcon
  const label = wrapped ? 'Unwrap lines' : 'Wrap lines'
  return <button className="icon-button" aria-label={label} onClick={toggle}>
    <Icon size={16} /><span className="tip">{label}</span>
  </button>
}

const aliases: Record<string, string> = {
  tsx: 'typescript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', jsonc: 'json',
  htm: 'xml', html: 'xml', h: 'c', cc: 'cpp', m: 'objectivec', sh: 'bash', zsh: 'bash',
  toml: 'ini', cfg: 'ini', env: 'ini',
}

type Props = ComponentProps<'textarea'> & { loading?: boolean; plain?: boolean; tabId?: string; file?: string; value: string }

// Keep the native textarea for selection, IME and undo. Only paint tokens
// behind it when the grammar is ready and the document is small enough.
export function CodeEditor({ loading, plain, tabId, file, value, ...props }: Props) {
  // Keep the native buffer and undo stack, but only render the visible tab's overlays.
  const collapsed = useTabs(s => s.collapsed)
  const visible = useTabs(s => s.active === tabId) && !collapsed
  const highlight = !plain && visible && !!file && !!value && value.length <= 100_000
  const [find, setFind] = useState<HTMLTextAreaElement>()
  if (collapsed && find) setFind(undefined)
  const wrapper = useRef<HTMLDivElement>(null)
  const search = useTabs(s => visible ? s.tabs.find(t => t.id === tabId)?.search : undefined)
  useEffect(() => {
    const input = typeof props.ref === 'object' ? props.ref?.current : wrapper.current?.querySelector('textarea')
    if (!input || !tabId || !search || props.hidden || loading) return
    // Resolve once against the actual editor buffer, including unsaved edits.
    const at = input.value.toLowerCase().indexOf(search.toLowerCase())
    if (at >= 0) {
      input.focus({ preventScroll: true })
      revealText(input, at, at + search.length)
    }
    updateTab(tabId, { search: undefined })
  }, [search, tabId, props.ref, props.hidden, loading])
  const gutter = useRef<HTMLDivElement>(null)
  const lines = useMemo(() => file && isCodeFile(file) ? value.split(/\r\n?|\n/) : undefined, [file, value])
  const paint = useRef<HTMLPreElement>(null)
  const [engine, setEngine] = useState<typeof import('highlight.js/lib/common').default>()
  useEffect(() => {
    if (highlight) void import('highlight.js/lib/common').then(m => setEngine(m.default)).catch(() => {})
  }, [highlight])
  const html = useMemo(() => {
    if (!engine || !highlight || !file) return
    const ext = file.split('.').pop()!.toLowerCase()
    const language = Object.hasOwn(aliases, ext) ? aliases[ext]! : ext
    if (!engine.getLanguage(language)) return
    try {
      return engine.highlight(value, { language, ignoreIllegals: true }).value
    } catch { return }
  }, [engine, file, value, highlight])

  useLayoutEffect(() => {
    const input = wrapper.current?.querySelector('textarea')
    if (!input || !visible) return
    const sync = () => {
      const width = input.clientWidth + 'px'
      for (const layer of [gutter.current, paint.current]) {
        if (!layer) continue
        layer.style.width = layer === gutter.current && props.wrap === 'off' ? '100%' : width
        layer.style.height = input.clientHeight + 'px'
        if (layer === paint.current) layer.scrollLeft = input.scrollLeft
        layer.scrollTop = input.scrollTop
      }
    }
    if (props.wrap !== 'off') input.scrollLeft = 0
    sync()
    const resize = new ResizeObserver(sync)
    resize.observe(input)
    return () => resize.disconnect()
  }, [html, lines, visible, find, props.hidden, props.wrap])

  useLayoutEffect(() => {
    const input = wrapper.current?.querySelector('textarea')
    const numbers = gutter.current
    if (!input || !numbers) return
    let active: Element | undefined
    const markLine = () => {
      numbers.classList.toggle('has-selection', input.selectionStart !== input.selectionEnd)
      const end = input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd
      const text = input.value
      let row = 0
      for (let i = 0; i < end; i++) if (text[i] === '\n') row++
      const next = numbers.children[row]
      if (next === active) return
      active?.classList.remove('is-active')
      next?.classList.add('is-active')
      active = next
    }
    markLine()
    input.addEventListener('selectionchange', markLine)
    input.addEventListener('focus', markLine)
    return () => {
      active?.classList.remove('is-active')
      input.removeEventListener('selectionchange', markLine)
      input.removeEventListener('focus', markLine)
    }
  }, [lines, visible])

  useEffect(() => {
    const input = wrapper.current?.querySelector('textarea')
    if (!visible || !input) return
    function shortcut(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f') return
      if (document.querySelector('dialog[open]') || (e.target instanceof HTMLElement && e.target.closest('input,textarea,[contenteditable]') && !e.target.closest('.doc-panel'))) return
      e.preventDefault()
      if (props.hidden && tabId) updateTab(tabId, { source: true })
      if (find && !props.hidden) document.querySelector<HTMLInputElement>('.code-find input')?.select()
      else if (input) setFind(input)
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [visible, find, props.hidden, tabId])

  useLayoutEffect(() => {
    const input = wrapper.current?.querySelector('textarea')
    const layer = paint.current
    if (!input || !layer || !visible || !file) return
    return trackBrackets(input, layer, gutter.current)
  }, [visible, html, value, lines, file])

  const finding = visible && !props.hidden && find
  return (
    <>
    {finding && <CodeFind html={html} input={finding} value={value} close={() => setFind(undefined)} />}
    <div className="code-editor" data-wrap={props.wrap} hidden={props.hidden} ref={wrapper} style={lines ? { '--code-indent': String(lines.length).length * 9 + 36 + 'px' } as React.CSSProperties : undefined}>
      {/* Mirror the textarea's wrap width so only the first visual row gets a number. */}
      {visible && lines && <div aria-hidden="true" className="code-lines" ref={gutter}>
        {lines.map((line, i) => <div key={i} data-number={i + 1}>{line || '\u200b'}</div>)}
      </div>}
      {(highlight || finding) && !html && <pre aria-hidden="true" ref={paint}>{value + '\u200b'}</pre>}
      {html && <pre aria-hidden="true" ref={paint} dangerouslySetInnerHTML={{ __html: html + '\u200b' }} />}
      <textarea {...props} value={value} wrap={props.wrap ?? 'soft'} spellCheck={file ? false : props.spellCheck}
        autoCapitalize={file ? 'off' : props.autoCapitalize} autoCorrect={file ? 'off' : props.autoCorrect}
        onKeyDown={file ? codeKeyDown : props.onKeyDown} onScroll={e => {
          const { scrollTop, scrollLeft } = e.currentTarget
          if (paint.current) {
            paint.current.scrollTop = scrollTop
            paint.current.scrollLeft = scrollLeft
          }
          if (gutter.current) {
            gutter.current.scrollTop = scrollTop
            gutter.current.classList.toggle('scrolled', scrollLeft > 0)
          }
        }} />
    </div>
    </>
  )
}
