import { Check, GitCompare, Trash2, TriangleAlert, Undo2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { AgentChange, AgentMessage, PermissionLogEntry } from '@shared/types'
import { Flag } from '../lib/flags'
import { ago, baseName } from '../lib/format'
import { attempt, confirm, openDock, set, toast, useStore } from '../store'
import { Shared } from './Shared'
import { Button, Empty, IconButton } from './ui'

const api = window.dock
export type RightTab = 'changes' | 'hub' | 'memory' | 'log'
export const useRight = create<{ tab: RightTab; hub: 'files' | 'messages' }>(() => ({ tab: 'changes', hub: 'files' }))
export const showRight = (tab: RightTab): void => {
  useRight.setState({ tab })
  set({ right: true })
}

function useAgent() {
  const agents = useStore((s) => s.agents)
  return (id: string) => agents.find((a) => a.id === id)
}

function Changes() {
  const changes = useStore((s) => s.changes)
  const conflicts = useStore((s) => s.conflicts)
  const agents = useStore((s) => s.agents)
  const find = useAgent()
  const open = changes.filter((c) => c.state === 'open')
  const revert = async (list: AgentChange[]): Promise<void> => {
    if (!(await confirm({ title: `${list.length} değişiklik geri alınsın mı?`, detail: 'Yalnızca bu ajanın bu turlarda yaptığı satırlar geri alınır. Dosya sonradan değiştiyse ve satırlar çakışıyorsa dokunulmaz.', action: 'Geri al', danger: true }))) return
    const result = await attempt(api.call('changes.revert', { ids: list.map((c) => c.id) }))
    for (const f of result?.failed.slice(0, 3) ?? []) toast(`${f.path}: ${f.error}`, 'error')
  }
  const accept = (list: AgentChange[]): void => void attempt(api.call('changes.accept', { ids: list.map((c) => c.id) }))
  return (
    <div className="px-1.5 pb-3">
      {conflicts.length > 0 && (
        <section className="mx-1.5 mb-3 overflow-hidden rounded-lg bg-yellow-soft">
          <h3 className="flex items-center gap-1.5 bg-yellow px-2.5 py-1 font-semibold text-yellow-ink"><TriangleAlert size={13} />Çakışan dosyalar</h3>
          {conflicts.map((c) => (
            <div key={c.path} className="px-2.5 py-1.5">
              <div className="font-medium break-all">{c.path}</div>
              <div className="text-[12px]">{c.agentIds.map((id) => find(id)?.name).join(' ve ')} {c.kind === 'same' ? 'aynı dosyayı düzenledi.' : 'ayrı worktree’lerde düzenledi; birleştirirken çakışabilir.'}</div>
            </div>
          ))}
        </section>
      )}
      {!open.length && <Empty>İncelenecek ajan değişikliği yok.</Empty>}
      {agents.map((a) => {
        const list = open.filter((c) => c.agentId === a.id)
        if (!list.length) return null
        return (
          <section key={a.id} className="mb-4">
            <div className="flex items-center gap-2 px-1.5 pb-1">
              <Flag index={a.flag} /><h3 className="flex-1 truncate font-semibold">{a.name}</h3>
              <Button className="h-6 px-2" onClick={() => accept(list)}>Hepsini kabul et</Button>
              <Button className="h-6 px-2" onClick={() => void revert(list)}>Geri al</Button>
            </div>
            {list.map((c) => (
              <div key={c.id} className="group flex h-8 items-center gap-1 rounded-md px-1.5 hover:bg-raised">
                <button type="button" title={c.path} onClick={() => openDock()?.openDiff({ type: 'change', id: c.id, path: c.path })} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
                  <GitCompare size={13} className="shrink-0 text-dim" />
                  <span className={`truncate ${c.status === 'deleted' ? 'line-through' : ''}`}>{baseName(c.path)}</span>
                  <span className="truncate text-[12px] text-dim">{c.path.split('/').slice(0, -1).join('/')}</span>
                </button>
                {c.attribution === 'unsure' && <span title="Aynı anda başka ajan da çalışıyordu; değişikliği kimin yaptığı kesin değil." className="rounded bg-yellow-soft px-1 text-[11px]">Kesin değil</span>}
                <span className="text-[12px] text-dim group-hover:hidden">{ago(c.createdAt)}</span>
                <IconButton label="Kabul et" className="hidden size-6 group-hover:inline-flex" onClick={() => accept([c])}><Check size={13} /></IconButton>
                <IconButton label="Geri al" className="hidden size-6 group-hover:inline-flex" onClick={() => void revert([c])}><Undo2 size={13} /></IconButton>
              </div>
            ))}
          </section>
        )
      })}
    </div>
  )
}

const STATES = { pending: 'Onay bekliyor', queued: 'Sırada', delivered: 'İletildi', rejected: 'Reddedildi', answered: 'Yanıtlandı' }

function Messages() {
  const messages = useStore((s) => s.messages)
  const agents = useStore((s) => s.agents)
  const project = useStore((s) => s.project)!
  const hub = useStore((s) => s.settings.hubName)
  const find = useAgent()
  const [to, setTo] = useState('')
  const [text, setText] = useState('')
  const name = (id: string): string => (id === 'user' ? 'Siz' : find(id)?.name ?? 'Silinmiş ajan')
  const decide = (m: AgentMessage, approve: boolean): void => void attempt(api.call('message.decide', { id: m.id, approve }))
  const target = agents.find((a) => a.id === to)?.id ?? agents[0]?.id
  const send = async (): Promise<void> => {
    if (target && text.trim() && (await attempt(api.call('message.send', { projectId: project.id, to: target, body: text }).then(() => true)))) setText('')
  }
  return (
    <div className="flex h-full flex-col">
      <label className="mx-3 mb-2 flex shrink-0 items-center gap-2">
        <span className="flex-1">Yardım istekleri</span>
        <select className="field w-auto" value={project.delivery} onChange={async (e) => {
          const next = await attempt(api.call('project.update', { id: project.id, delivery: e.target.value as 'manual' }))
          if (next) set({ project: next })
        }}>
          <option value="manual">Onayımı beklesin</option>
          <option value="auto">Doğrudan iletilsin</option>
        </select>
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto px-3">
        {!messages.length && <Empty>Ajanlar henüz mesajlaşmadı. Bir ajana “{hub} üzerinden Gemini’ye şunu sor” diyebilirsiniz.</Empty>}
        {messages.map((m) => (
          <article key={m.id} className={`mb-2 rounded-lg px-3 py-2 ${m.state === 'pending' ? 'bg-yellow-soft ring-1 ring-yellow' : 'bg-raised'}`}>
            <header className="flex items-center gap-1.5">
              {find(m.from) && <Flag index={find(m.from)!.flag} size={15} />}
              <span className="min-w-0 flex-1 truncate"><b className="font-semibold">{name(m.from)}</b> → <b className="font-semibold">{name(m.to)}</b></span>
              <span className="text-[12px] text-dim">{m.kind === 'info' ? 'Bilgi' : m.kind === 'reply' ? 'Yanıt' : STATES[m.state]}</span>
            </header>
            <p className="selectable mt-1 max-h-52 overflow-y-auto break-words whitespace-pre-wrap">{m.body}</p>
            {m.state === 'pending' && <div className="mt-2 flex gap-2"><Button kind="primary" onClick={() => decide(m, true)}>İlet ve çalıştır</Button><Button onClick={() => decide(m, false)}>Reddet</Button></div>}
          </article>
        ))}
      </div>
      {agents.length > 0 && (
        <div className="shrink-0 p-3">
          <select className="field mb-1.5" aria-label="Alıcı ajan" value={target} onChange={(e) => setTo(e.target.value)}>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          <div className="flex gap-1.5">
            <input className="field" value={text} aria-label="Mesaj" placeholder="Bu ajana görev gönder" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void send()} />
            <Button kind="primary" className="h-auto" disabled={!text.trim()} onClick={() => void send()}>Gönder</Button>
          </div>
        </div>
      )}
    </div>
  )
}

function Memory() {
  const memory = useStore((s) => s.memory)
  const project = useStore((s) => s.project)!
  const [context, setContext] = useState(project.context)
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const save = async (): Promise<void> => {
    const next = await attempt(api.call('project.update', { id: project.id, context }))
    if (next) {
      set({ project: next })
      toast('Proje bağlamı kaydedildi.')
    }
  }
  return (
    <div className="px-3 pb-3">
      <label className="block">
        <span className="mb-1 block font-semibold">Proje bağlamı</span>
        <textarea className="field resize-y" rows={5} value={context} onChange={(e) => setContext(e.target.value)} placeholder="Mimari kararlar, kurallar, hedefler. Ajanlar bunu project_context aracıyla okur." />
      </label>
      <Button className="mt-1" disabled={context === project.context} onClick={() => void save()}>Kaydet</Button>
      <h3 className="mt-5 mb-1 font-semibold">Ortak hafıza</h3>
      {!memory.length && <p className="text-dim">Ajanların ve sizin kaydettiğiniz bilgiler burada durur.</p>}
      {memory.map((m) => (
        <div key={m.key} className="mb-1.5 rounded-lg bg-raised px-3 py-2">
          <div className="flex items-center"><b className="min-w-0 flex-1 truncate font-semibold">{m.key}</b><span className="text-[12px] text-dim">{m.author}, {ago(m.updatedAt)}</span>
            <IconButton label={`${m.key} kaydını sil`} className="size-5" onClick={() => void attempt(api.call('memory.set', { projectId: project.id, key: m.key, value: null }))}><Trash2 size={12} /></IconButton></div>
          <p className="selectable break-words whitespace-pre-wrap">{m.value}</p>
        </div>
      ))}
      <input className="field mt-2" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Anahtar" aria-label="Anahtar" />
      <textarea className="field mt-1 resize-y" rows={2} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Bilgi" aria-label="Bilgi" />
      <Button className="mt-1" disabled={!key.trim() || !value.trim()} onClick={async () => {
        if (await attempt(api.call('memory.set', { projectId: project.id, key, value }).then(() => true))) {
          setKey('')
          setValue('')
        }
      }}>Hafızaya ekle</Button>
    </div>
  )
}

function Log() {
  const projectId = useStore((s) => s.project!.id)
  const pending = useStore((s) => s.permissions.length)
  const changes = useStore((s) => s.changes)
  const [log, setLog] = useState<PermissionLogEntry[]>([])
  useEffect(() => void attempt(api.call('permission.log', { projectId })).then((l) => l && setLog(l)), [projectId, pending, changes])
  if (!log.length) return <Empty>İzin kararları burada listelenir.</Empty>
  return (
    <ul className="px-3 pb-3">
      {log.map((l) => (
        <li key={l.id} className="border-b border-line py-1.5">
          <div className="flex gap-2"><b className="min-w-0 flex-1 truncate font-semibold">{l.agentName}</b><span className={l.decision === 'allow' ? 'text-green' : 'text-red'}>{l.decision === 'allow' ? 'İzin verildi' : 'Reddedildi'}</span></div>
          <div className="selectable line-clamp-2 font-mono text-[12px] break-all" title={l.subject}>{l.subject}</div>
          <div className="text-[12px] text-dim">{l.by === 'user' ? 'Siz' : 'Politika'}, {ago(l.at)}{l.reason && l.reason !== 'Politika' ? `. ${l.reason}` : ''}</div>
        </li>
      ))}
    </ul>
  )
}

/** Ajanların buluştuğu yer: dosyalar ve mesajlar. */
function Hub() {
  const view = useRight((s) => s.hub)
  const files = useStore((s) => s.shared.length)
  const pending = useStore((s) => s.messages.filter((m) => m.state === 'pending').length)
  return (
    <div className="flex h-full flex-col">
      <div role="tablist" className="mx-3 mb-2.5 flex shrink-0 rounded-md bg-sunk p-0.5">
        {([['files', 'Dosyalar', files], ['messages', 'Mesajlar', pending]] as const).map(([id, label, n]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => useRight.setState({ hub: id })} className={`flex h-6 flex-1 items-center justify-center gap-1.5 rounded-[5px] font-medium ${view === id ? 'bg-panel shadow-sm' : 'text-dim'}`}>
            {label}{n > 0 && <span className={`rounded-full px-1.5 text-[11px] leading-4 ${id === 'messages' ? 'bg-yellow text-yellow-ink' : 'text-dim'}`}>{n}</span>}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{view === 'files' ? <Shared /> : <Messages />}</div>
    </div>
  )
}

const TABS: [RightTab, string][] = [['changes', 'Değişiklikler'], ['hub', ''], ['memory', 'Hafıza'], ['log', 'İzinler']]

export function RightPanel() {
  const { tab } = useRight()
  const hub = useStore((s) => s.settings.hubName)
  const projectId = useStore((s) => s.project!.id)
  const View = { changes: Changes, hub: Hub, memory: Memory, log: Log }[tab]
  return (
    <aside aria-label="Ajan etkinliği" className="flex h-full flex-col overflow-hidden rounded-lg bg-panel">
      <div role="tablist" className="flex h-10 shrink-0 items-center gap-0.5 px-2">
        {TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => useRight.setState({ tab: id })} className={`h-7 rounded-md px-1.5 font-medium ${tab === id ? 'bg-sunk' : 'text-dim hover:text-ink'} ${id === 'hub' ? 'max-w-28 truncate' : ''}`}>{id === 'hub' ? hub : label}</button>)}
        <span className="flex-1" />
        <IconButton label="Paneli gizle" className="size-6" onClick={() => set({ right: false })}><X size={13} /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pt-1"><View key={projectId} /></div>
    </aside>
  )
}
