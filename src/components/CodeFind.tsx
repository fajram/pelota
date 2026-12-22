import { ChevronDownIcon, ChevronUpIcon, XIcon } from '@primer/octicons-react'
import { revealText, textRange } from '../revealText'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'

export function CodeFind({ input, value, html, close }: {
  input: HTMLTextAreaElement; value: string; html?: string; close: () => void
}) {
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState(() => input.value.slice(input.selectionStart, input.selectionEnd).split('\n')[0] ?? '')
  const [replacement, setReplacement] = useState('')
  const [from, setFrom] = useState(input.selectionStart)
  const matches = useMemo(() => {
    const starts: number[] = []
    if (query) for (let i = value.indexOf(query); i >= 0; i = value.indexOf(query, i + query.length)) starts.push(i)
    return starts
  }, [query, value])
  const index = Math.max(0, matches.findIndex(i => i >= from))
  const start = matches[index]
  const move = (step: number) => setFrom(matches[(index + matches.length + step) % matches.length] ?? 0)
  useLayoutEffect(() => { search.current?.select() }, [])
  useLayoutEffect(() => {
    if (start === undefined) return
    revealText(input, start, start + query.length)
    // Native selection disappears while the find field has keyboard focus.
    const layer = input.previousElementSibling
    if (!CSS.highlights || layer?.tagName !== 'PRE') return
    const range = textRange(layer, start, start + query.length)
    if (range) CSS.highlights.set('code-match', new Highlight(range))
    return () => { CSS.highlights.delete('code-match') }
  }, [input, start, query, value, html])
  function replace(all: boolean) {
    if (start === undefined || input.readOnly || value !== input.value) return
    input.focus({ preventScroll: true })
    input.setSelectionRange(all ? 0 : start, all ? value.length : start + query.length)
    const text = all ? value.replaceAll(query, () => replacement) : replacement
    document.execCommand(text ? 'insertText' : 'delete', false, text)
    setFrom(all ? 0 : start + replacement.length)
    search.current?.focus()
  }
  return <div className="code-find" onKeyDown={e => {
    // Let the enclosing editor handle Save from either field.
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') return
    e.stopPropagation()
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') { close(); input.focus({ preventScroll: true }) }
    if (e.key === 'Enter' && e.target === search.current) move(e.shiftKey ? -1 : 1)
  }}>
    <div>
      <input ref={search} aria-label="Find" placeholder="Find" value={query} onChange={e => { setQuery(e.target.value); setFrom(0) }} />
      <span>{query && (start === undefined ? '0' : (index + 1) + '/' + matches.length)}</span>
      <button className="find-icon" aria-label="Previous match" disabled={!matches.length} onClick={() => move(-1)}><ChevronUpIcon size={10} /></button>
      <button className="find-icon" aria-label="Next match" disabled={!matches.length} onClick={() => move(1)}><ChevronDownIcon size={10} /></button>
      <button className="find-icon" aria-label="Close find" onClick={() => { close(); input.focus() }}><XIcon size={10} /></button>
    </div>
    {!input.readOnly && <div>
      <input aria-label="Replacement" placeholder="Replace" value={replacement} onChange={e => setReplacement(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) replace(false) }} />
      <button disabled={!matches.length} onClick={() => replace(false)}>Replace</button>
      <button disabled={!matches.length} onClick={() => replace(true)}>All</button>
    </div>}
  </div>
}
