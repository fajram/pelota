import { PinMark } from '../components/CardMenu'
import { ChangedMark } from '../components/ChangedMark'
import type { NodeProps } from '@xyflow/react'
import type { DrawingNode as DrawingNodeType } from '../types'

/** A pencil sketch. Agents see it as an SVG file. */
export function DrawingNode({ id, data, selected, width, height }: NodeProps<DrawingNodeType>) {
  return (
    <>
    <svg
      className={`drawing${selected ? ' is-selected' : ''}`}
      viewBox={`0 0 ${width ?? 100} ${height ?? 100}`}
      width="100%"
      height="100%"
    >
      {data.paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
    <ChangedMark id={id} />
    {data.pinned && <PinMark />}
    </>
  )
}
