import { contributorLabel, useContributor } from '../contributors'
import { ago } from '../util'
import { AgentIcon } from './AgentIcon'
import { useFloatingTip } from './FloatingTip'

export function CardFooter({ id, agent, at, edited }: { id: string; agent?: string; at?: string; edited?: string }) {
  const credit = useContributor(id, edited)
  const by = credit?.name ?? 'You'
  const label = contributorLabel(credit, agent)
  const time = at ?? credit?.date ?? edited
  const authorTip = useFloatingTip(credit
    ? `Git author: ${by} · ${credit.commit}${agent ? '\n' + agent : ''}`
    : agent ?? by, true)
  const dateTip = useFloatingTip(time ? new Date(time).toLocaleString() : '', true)
  return (
    <footer title="">
      <span className="card-author" {...authorTip.props}>
        {credit && !agent
          ? <span className="avatar tiny agent-dot is-contributor" aria-hidden />
          : <AgentIcon name={agent ?? 'You'} tiny />}
        <span className="idea-by">{label}</span>
      </span>
      {authorTip.tip}
      {time && <span className="idea-at" {...dateTip.props}>{ago(time)}</span>}
      {time && dateTip.tip}
    </footer>
  )
}
