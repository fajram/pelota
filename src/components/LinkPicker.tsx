import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { markdownLink, webUrl } from '../noteRefs'
import type { Target } from '../noteLinks'
import { useGoToCard } from '../useGoToCard'
import { openTab } from '../tabs'
import { api } from '../sync'

type Row = Target & { kind?: string; snippet?: string }

export function LinkPicker({ box, note, selection, close }: {
  box: string; note?: string; selection?: string; close: (link?: string) => void
}) {
  const search = note === undefined
  const goTo = useGoToCard()
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [choices, setChoices] = useState<Row[]>()
  const [index, setIndex] = useState(-1)
  const [failed, setFailed] = useState(false)
  const q = query.trim()
  const term = search ? q : ''
  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    if (search && !term) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const items = await api<Row[]>(search ? '/search' : '/links', { box, query: term }, controller.signal)
        if (!controller.signal.aborted) setChoices(items)
      } catch {
        if (!controller.signal.aborted) setFailed(true)
      }
    }, search ? 150 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [box, search, term])
  const url = !search && webUrl(q)
  const matches = search ? choices : choices?.filter(t => t.card !== note && ((t.label ?? '') + ' ' + t.file).toLowerCase().includes(q.toLowerCase()))
  const rows = url ? [] : matches?.slice(0, 100)
  const choose = (item?: Row) => {
    if (url) return close(selection ? markdownLink(selection, q) : q)
    if (!item) return
    if (search) {
      close()
      if (item.card && item.kind !== 'Document' && item.kind !== 'Conversation') goTo(item.card)
      else openTab(item.card ? { file: item.card } : { box, path: item.file }, !!item.snippet, item.snippet ? q : undefined)
      return
    }
    const path = item.file.split('/').map(encodeURIComponent).join('/')
    const relative = path.startsWith('pelota/') ? '../' + path.slice(7) : '../../' + path
    close(markdownLink(selection || item.label || item.file, relative))
  }

  return createPortal(
    <dialog className={search ? 'link-picker project-search' : 'link-picker'} ref={dialog} aria-label={search ? 'Search project' : 'Add link'}
      onCancel={e => { e.preventDefault(); close() }}
      onClick={e => { if (e.target === dialog.current) close() }}
      onKeyDown={e => e.stopPropagation()}>
      <div>
        <input aria-label={search ? 'Search project' : 'Link destination'} placeholder={search ? 'Search files and cards' : 'Paste a URL or search cards'} value={query} maxLength={search ? 256 : undefined}
          onChange={e => {
            if (search && e.target.value.trim() !== term) { setChoices(undefined); setFailed(false) }
            setQuery(e.target.value)
            setIndex(-1)
            if (list.current) list.current.scrollTop = 0
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') choose(rows?.[Math.max(index, 0)])
            if (rows?.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              e.preventDefault()
              const next = e.key === 'ArrowDown' ? (index + 1) % rows.length : index <= 0 ? rows.length - 1 : index - 1
              setIndex(next)
              list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
            }
          }} />
        <div className="picker-results" ref={list}>
          {url ? <button onClick={() => choose()}>Link to {q}</button> : rows?.length ? rows.map((item, i) =>
            <button key={item.card ?? item.file} className={index === i ? 'active' : ''} onMouseMove={() => setIndex(i)} onMouseLeave={() => setIndex(n => n === i ? -1 : n)} onClick={() => choose(item)}>
              <span className="picker-copy"><span className="picker-title"><span>{item.label || item.file}</span></span>{item.snippet && <small>{item.snippet}</small>}</span>
              <small>{item.kind ?? 'Card'}</small>
            </button>) : search && !q ? null : <p>{failed ? 'Couldn’t load results' : choices ? 'No matching cards or files' : 'Searching…'}</p>}
          {matches && matches.length > 100 && <p>Showing 100 results. Refine your search.</p>}
        </div>
      </div>
    </dialog>, document.body)
}
