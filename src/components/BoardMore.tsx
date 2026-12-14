// The icons beside a board's title, always there and lighter while they hold nothing: a book for what
// changed since you last looked (with a blue dot, like the green one on a running agent), a pin
// for what's pinned, a folder for what's archived. Each opens its list (CardList, ArchiveList); the
// words and numbers are in the tooltips.
import { BookIcon, FileDirectoryIcon, PinIcon } from '@primer/octicons-react'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { changesIn } from '../seen'
import { isPinned, useStore } from '../store'
import { ArchiveList } from './ArchiveList'
import { CardList } from './CardList'
import { useFloatingTip } from './FloatingTip'

type Kind = 'changes' | 'pinned' | 'archived'
type Open = { what: Kind; x: number; y: number } | null

/** `word` is what it holds ("3 changes"), empty when nothing: the icon is lighter then, and its list says so. */
function HeadIcon({ kind, word, tip: tipText, open, setOpen, children }: { kind: Kind; word: string; tip: string; open: Open; setOpen: (o: Open) => void; children: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null)
  const tip = useFloatingTip(tipText)
  const mine = open?.what === kind
  return (
    <>
      <button
        ref={button}
        className={`head-icon ${word ? `${kind}-count${kind === 'changes' ? ' has-new' : ''}` : 'is-empty'} nodrag`}
        aria-label={word || tipText}
        data-kind={kind}
        aria-expanded={mine}
        {...tip.props}
        // Its own list is closed by this press, not by the list seeing a press outside it and then opened again
        onPointerDown={(e) => mine && e.stopPropagation()}
        onClick={() => {
          tip.hide()
          const r = button.current?.getBoundingClientRect()
          setOpen(mine || !r ? null : { what: kind, x: r.left, y: r.bottom + 6 })
        }}
      >
        {children}
        {word && <span className="count-word">{word}</span>}
      </button>
      {!mine && tip.tip}
    </>
  )
}

export function BoardMore({ box, archived }: { box: string; archived: number }) {
  const [open, setOpen] = useState<Open>(null)
  const { added, changed, removed } = useStore(useShallow((s) => changesIn(s.seen, s.nodes, box)))
  const changes = added + changed + removed
  const pinned = useStore((s) => s.nodes.filter((n) => n.parentId === box && isPinned(n)).length)
  const close = useCallback(() => setOpen(null), [])
  return (
    <span className="head-icons">
      <HeadIcon
        kind="changes"
        word={!changes ? '' : changes === added ? `${changes} new` : `${changes} ${changes === 1 ? 'change' : 'changes'}`}
        tip={changes ? `Since you last looked: ${[added && `${added} new`, changed && `${changed} changed`, removed && `${removed} removed`].filter(Boolean).join(', ')}` : 'Changes: nothing since you last looked'}
        open={open}
        setOpen={setOpen}
      >
        <BookIcon size={16} />
      </HeadIcon>
      <HeadIcon kind="pinned" word={pinned ? `${pinned} pinned` : ''} tip={pinned ? `${pinned} pinned` : 'Pinned: nothing yet'} open={open} setOpen={setOpen}>
        <PinIcon size={16} />
      </HeadIcon>
      <HeadIcon kind="archived" word={archived ? `${archived} archived` : ''} tip={archived ? `${archived} archived: cards taken off the board, kept in pelota/archive/` : 'Archived: nothing yet'} open={open} setOpen={setOpen}>
        <FileDirectoryIcon size={16} />
      </HeadIcon>
      {open && (open.what === 'changes' || open.what === 'pinned') && <CardList box={box} kind={open.what} at={open} onClose={close} />}
      {open?.what === 'archived' && <ArchiveList box={box} count={archived} at={open} onClose={close} />}
    </span>
  )
}
