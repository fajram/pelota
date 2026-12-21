import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { markdownLink, webUrl } from '../noteRefs'
import type { Target } from '../noteLinks'
import { useStore } from '../store'
import { openTab } from '../tabs'
import { api } from '../sync'

export function LinkPicker({ box, note, selection, close }: {
  box: string; note?: string; selection?: string; close: (link?: string) => void
}) {
  const quick = note === undefined
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [choices, setChoices] = useState<Target[]>()
  const [index, setIndex] = useState(0)
  useEffect(() => {
    dialog.current?.showModal()
    void api<Target[]>('/links', { box, quick }).then(items => {
      if (!quick) return setChoices(items)
      const files = new Set(useStore.getState().nodes.flatMap(n =>
        n.type === 'file' && ['text', 'conversation'].includes(n.data.kind) ? [n.id] : []))
      setChoices(items.filter(t => !t.card || files.has(t.card)))
    }).catch(() => setChoices([]))
  }, [box, quick])
  const q = query.trim()
  const url = !quick && webUrl(q)
  const rows = url ? [] : choices?.filter(t => (quick || t.card !== note) && ((t.label ?? '') + ' ' + t.file).toLowerCase().includes(q.toLowerCase())).slice(0, 6)
  const choose = (item?: Target) => {
    if (url) return close(selection ? markdownLink(selection, q) : q)
    if (!item) return
    if (quick) {
      close()
      openTab(item.card ? { file: item.card } : { box, path: item.file })
      return
    }
    const path = item.file.split('/').map(encodeURIComponent).join('/')
    const relative = path.startsWith('pelota/') ? '../' + path.slice(7) : '../../' + path
    close(markdownLink(selection || item.label || item.file, relative))
  }

  return createPortal(
    <dialog className="link-picker" ref={dialog} aria-label={quick ? 'Open file' : 'Add link'}
      onCancel={e => { e.preventDefault(); close() }}
      onClick={e => { if (e.target === dialog.current) close() }}
      onKeyDown={e => e.stopPropagation()}>
      <div>
        <input aria-label={quick ? 'File name' : 'Link destination'} placeholder={quick ? 'Search project files' : 'Paste a URL or search cards'} value={query}
          onChange={e => { setQuery(e.target.value); setIndex(0) }}
          onKeyDown={e => {
            if (e.key === 'Enter') choose(rows?.[index])
            if (rows?.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              e.preventDefault()
              setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
            }
          }} />
        {url ? <button onClick={() => choose()}>Link to {q}</button> : rows?.length ? rows.map((item, i) =>
          <button key={item.file} className={index === i ? 'active' : ''} onMouseEnter={() => setIndex(i)} onClick={() => choose(item)}>
            <span>{item.label || item.file}</span><small>{item.card ? 'Card' : 'File'}</small>
          </button>) : <p>{choices ? 'No matching cards or files' : 'Loading…'}</p>}
      </div>
    </dialog>, document.body)
}
