import { SidebarExpandIcon, SidebarCollapseIcon } from '@primer/octicons-react'
import { selectTab, useTabs } from '../tabs'

export function PanelButton({ collapsed = false }: { collapsed?: boolean }) {
  const label = collapsed ? 'Expand panel' : 'Collapse panel'
  const Icon = collapsed ? SidebarExpandIcon : SidebarCollapseIcon
  const toggle = () => {
    const { active } = useTabs.getState()
    if (collapsed && active) selectTab(active)
    else useTabs.setState({ collapsed: true })
  }
  return (
    <button className={collapsed ? 'icon-button panel-reopen' : 'icon-button'} aria-label={label} onClick={toggle}>
      <Icon size={16} /><span className="tip">{label}</span>
    </button>
  )
}
