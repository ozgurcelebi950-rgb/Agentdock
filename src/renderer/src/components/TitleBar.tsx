import { Anchor, ChevronDown, FolderPlus, PanelBottom, PanelLeft, PanelRight, Settings, SquarePlus } from 'lucide-react'
import { attempt, confirm, openProject, pickProject, set, useStore } from '../store'
import { showRight, useRight } from './RightPanel'
import { MenuItem, Popover } from './ui'
import { isMac, toTrash } from '../lib/platform'

function Bar({ label, active, badge, onClick, children }: { label: string; active?: boolean; badge?: number; onClick(): void; children: React.ReactNode }) {
  return (
    <button type="button" title={label} aria-label={badge ? `${label}, ${badge} yeni` : label} aria-pressed={active} onClick={onClick} className={`relative inline-flex size-8 items-center justify-center rounded-md ${active ? 'bg-ink/10 text-ink' : 'opacity-70 hover:bg-current/10 hover:opacity-100'}`}>
      {children}
      {badge ? <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-yellow px-1 text-[11px] leading-4 font-semibold text-yellow-ink">{badge}</span> : null}
    </button>
  )
}

export function TitleBar() {
  const { project, projects, sidebar, right, bottom, messages, changes, settings } = useStore()
  const tab = useRight((s) => s.tab)
  const pending = messages.filter((m) => m.state === 'pending').length
  const open = changes.filter((c) => c.state === 'open').length
  const remove = async (): Promise<void> => {
    if (!project || !(await confirm({ title: `${project.name} listeden çıkarılsın mı?`, detail: `AgentDock’taki ajanlar, sohbetler ve değişiklik kayıtları silinir, ${settings.hubName} içindeki dosyalar ${toTrash} taşınır. Proje klasörünüz olduğu gibi kalır.`, action: 'Çıkar', danger: true }))) return
    if (!(await attempt(window.dock.call('project.remove', { id: project.id }).then(() => true)))) return
    const rest = projects.filter((p) => p.id !== project.id)
    set({ project: null, projects: rest, agents: [], terminals: [] })
    if (rest[0]) await openProject(rest[0].id)
  }
  return (
    <header className={`drag flex h-11 shrink-0 items-center gap-1 ${!project && isMac ? 'on-frame bg-frame text-frame-ink' : 'bg-ground'} ${isMac ? 'pr-2.5 pl-[86px]' : 'pr-[148px] pl-2.5'}`}>
      {project && <Bar label="Proje panelini göster veya gizle" active={sidebar} onClick={() => set({ sidebar: !sidebar })}><PanelLeft size={16} /></Bar>}
      {project && (
        <Popover width={330} trigger={(_o, toggle) => (
          <button type="button" onClick={toggle} title={project.path} className="inline-flex h-8 max-w-80 items-center gap-1.5 rounded-md px-2.5 text-[14px] font-semibold hover:bg-ink/8"><span className="truncate">{project.name}</span><ChevronDown size={13} className="shrink-0" /></button>
        )}>
          {(close) => <>
            {projects.map((p) => <MenuItem key={p.id} checked={p.id === project.id} detail={<span className="block truncate">{p.path}</span>} onClick={() => (close(), p.id !== project.id && void openProject(p.id))}>{p.name}</MenuItem>)}
            <div className="my-1 border-t border-line" />
            <MenuItem onClick={() => (close(), void pickProject())}><span className="flex items-center gap-2"><FolderPlus size={14} />Klasör aç</span></MenuItem>
            <MenuItem danger onClick={() => (close(), void remove())}>Bu projeyi listeden çıkar</MenuItem>
          </>}
        </Popover>
      )}
      <span className="flex-1" />
      {project && <>
        <button type="button" onClick={() => set({ dialog: 'add-agent' })} className="mr-1.5 inline-flex h-7 items-center gap-1.5 rounded-md bg-blue px-3 font-semibold text-blue-ink hover:brightness-110"><SquarePlus size={14} />Ajan ekle</button>
        <Bar label={settings.hubName} active={right && tab === 'hub'} badge={pending} onClick={() => {
          if (pending) useRight.setState({ hub: 'messages' })
          if (right && tab === 'hub') set({ right: false })
          else showRight('hub')
        }}><Anchor size={16} /></Bar>
        <Bar label="Terminal" active={bottom} onClick={() => set({ bottom: !bottom })}><PanelBottom size={16} /></Bar>
        <Bar label="Ajan değişiklikleri" active={right && tab === 'changes'} badge={open} onClick={() => (right && tab === 'changes' ? set({ right: false }) : showRight('changes'))}><PanelRight size={16} /></Bar>
      </>}
      <Bar label="Ayarlar" onClick={() => set({ dialog: 'settings' })}><Settings size={16} /></Bar>
    </header>
  )
}
