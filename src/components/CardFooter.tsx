import { contributorLabel, useContributor } from '../contributors'
import { ago } from '../util'

export function CardFooter({ id, agent, at, edited }: { id: string; agent?: string; at?: string; edited?: string }) {
  const credit = useContributor(id, edited)
  const by = credit?.name ?? 'You'
  const label = contributorLabel(credit, agent)
  const time = at ?? credit?.date ?? edited
  const authorTip = credit
    ? `Git author: ${by} · ${credit.commit}${agent ? '\n' + agent : ''}`
    : agent ?? by
  const dateTip = time ? new Date(time).toLocaleString() : ''
  return (
    <footer>
      <span className="card-author" data-tip={authorTip} data-tip-above="">
        <span className="idea-by">{label}</span>
      </span>
      {time && <span className="idea-at" data-tip={dateTip} data-tip-above="">{ago(time)}</span>}
    </footer>
  )
}
