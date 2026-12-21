import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Flag } from '../lib/flags'
import { set, useStore } from '../store'
import { Files } from './Files'
import { Git } from './Git'
import { STATUS } from './labels'
import { IconButton } from './ui'

export function Sidebar() {
  const project = useStore((s) => s.project)!
  const agents = useStore((s) => s.agents)
  const runtimes = useStore((s) => s.runtimes)
  const root = useStore((s) => s.root)
  const active = useStore((s) => s.activeAgent)
  const [tab, setTab] = useState<'files' | 'git'>('files')
  const trees = agents.filter((a) => a.config.worktree)
  const current = root === project.path || trees.some((a) => a.config.worktree!.path === root) ? root : project.path
  return (
    <aside aria-label="Proje" className="flex h-full flex-col overflow-hidden rounded-lg bg-panel">
      <div className="flex h-9 shrink-0 items-center pr-1.5 pl-3">
        <h2 className="flex-1 font-semibold">Ajanlar</h2>
        <IconButton label="Ajan ekle" onClick={() => set({ dialog: 'add-agent' })}><Plus size={15} /></IconButton>
      </div>
      <div className="max-h-[34%] shrink-0 overflow-y-auto px-1.5">
        {agents.map((a) => {
          const status = runtimes[a.id]?.status ?? 'idle'
          return (
            <button key={a.id} type="button" aria-current={active === a.id || undefined} onClick={() => useStore.getState().dock?.openAgent(a.id)} className={`flex h-8 w-full items-center gap-2.5 rounded-md px-1.5 text-left ${active === a.id ? 'bg-raised font-medium' : 'hover:bg-raised'}`}>
              <Flag index={a.flag} size={22} waving={status === 'running'} />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              {status !== 'idle' && <span className={`rounded px-1.5 text-[11px] leading-[18px] font-medium ${STATUS[status].tone}`}>{STATUS[status].text}</span>}
            </button>
          )
        })}
        {!agents.length && <p className="px-1.5 pb-1 text-dim">Henüz ajan yok.</p>}
      </div>
      <div role="tablist" className="mx-2.5 mt-3 mb-2 flex shrink-0 rounded-md bg-sunk p-0.5">
        {([['files', 'Dosyalar'], ['git', 'Git']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`h-6 flex-1 rounded-[5px] font-medium ${tab === id ? 'bg-panel shadow-sm' : 'text-dim'}`}>{label}</button>
        ))}
      </div>
      {trees.length > 0 && (
        <div className="shrink-0 px-2.5 pb-2">
          <select className="field" aria-label="Çalışma klasörü" value={current} onChange={(e) => set({ root: e.target.value })}>
            <option value={project.path}>Ana proje</option>
            {trees.map((a) => <option key={a.id} value={a.config.worktree!.path}>{a.name} worktree</option>)}
          </select>
        </div>
      )}
      <div className="min-h-0 flex-1">{tab === 'files' ? <Files key={current} root={current} /> : <Git key={current} root={current} />}</div>
    </aside>
  )
}
