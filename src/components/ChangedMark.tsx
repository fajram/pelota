import { useInternalNode } from '@xyflow/react'
import { isChanged } from '../seen'
import { useStore } from '../store'
import type { AppNode } from '../types'

/** A dot on a card that changed since you last looked at its board. */
export function ChangedMark({ id }: { id: string }) {
  const node = useInternalNode<AppNode>(id)?.internals.userNode
  const box = useStore((s) => (node?.parentId ? s.seen[node.parentId] : undefined))
  return node && isChanged(box, node) ? <span className="changed-mark" title="Changed since you last looked" aria-label="Changed since you last looked" /> : null
}
