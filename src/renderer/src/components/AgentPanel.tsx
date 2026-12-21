import { ArrowUp, ChevronDown, Ellipsis, GitBranch, History, MessageSquarePlus, Shield, Square, Trash2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Agent, AgentRuntime, Chat, ChatItem, PermissionMode, PermissionRequest } from '@shared/types'
import { ago, compact } from '../lib/format'
import { groupItems } from '../lib/tools'
import { attempt, confirm, loadItems, set, useStore } from '../store'
import { Item, Tools } from './ChatItems'
import { MODES } from './labels'
import { LockChip, WaitCard } from './Locks'
import { PermissionCard } from './PermissionCard'
import { Attachments, attachTo } from './Shared'
import { UsageChip } from './Usage'
import { openTerminal } from './TerminalPane'
import { IconButton, MenuItem, Popover } from './ui'
import { isMac } from '../lib/platform'

const api = window.dock
const NONE: ChatItem[] = []
const NO_FILES: string[] = []
const EFFORTS: Record<string, string> = { none: 'Yok', minimal: 'En az', low: 'Düşük', medium: 'Orta', high: 'Yüksek', xhigh: 'Çok yüksek', max: 'En yüksek', ultra: 'Ultra', persistent: 'Sürekli' }

const Trigger = ({ children, onClick, label }: { children: React.ReactNode; onClick(): void; label: string }) => (
  <button type="button" title={label} aria-label={label} onClick={onClick} className="inline-flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-[12px] text-dim hover:bg-sunk hover:text-ink">
    {children}<ChevronDown size={11} className="shrink-0" />
  </button>
)

function ModelMenu({ agent }: { agent: Agent }) {
  const runtime = useStore((s) => s.runtimes[agent.id])
  const [error, setError] = useState('')
  const models = runtime?.models ?? []
  const current = models.find((m) => m.id === (agent.config.model ?? runtime?.currentModel))
  const load = (): void => {
    setError('')
    if (!models.length) api.call('agent.connect', { id: agent.id }).catch((e: Error) => setError(e.message))
  }
  const pick = (model: string | undefined, close: () => void): void => {
    close()
    void attempt(api.call('agent.update', { id: agent.id, config: { model, effort: undefined } }))
  }
  return (
    <Popover width={290} trigger={(open, toggle) => (
      <Trigger label="Model seç" onClick={() => (!open && load(), toggle())}><span className="truncate">{current?.name ?? agent.config.model ?? 'Model'}</span></Trigger>
    )}>
      {(close) => error ? <p className="selectable p-3 text-red">{error}</p>
        : !models.length ? <p className="p-3 text-dim">Modeller CLI'dan alınıyor…</p>
        : <>
          <MenuItem checked={!agent.config.model} onClick={() => pick(undefined, close)} detail="CLI ayarınızdaki model">Varsayılan</MenuItem>
          {models.map((m) => <MenuItem key={m.id} checked={agent.config.model === m.id} onClick={() => pick(m.id, close)}>{m.name}</MenuItem>)}
        </>}
    </Popover>
  )
}

function EffortMenu({ agent }: { agent: Agent }) {
  const runtime = useStore((s) => s.runtimes[agent.id])
  const model = runtime?.models.find((m) => m.id === (agent.config.model ?? runtime.currentModel))
  const efforts = model?.efforts ?? runtime?.efforts ?? []
  if (!efforts.length) return null
  const current = agent.config.effort ?? runtime?.currentEffort
  return (
    <Popover width={170} trigger={(_o, toggle) => <Trigger label="Düşünme düzeyi" onClick={toggle}>{current ? EFFORTS[current] ?? current : 'Düzey'}</Trigger>}>
      {(close) => efforts.map((e) => (
        <MenuItem key={e} checked={current === e} onClick={() => (close(), void attempt(api.call('agent.update', { id: agent.id, config: { effort: e } })))}>{EFFORTS[e] ?? e}</MenuItem>
      ))}
    </Popover>
  )
}

function ModeMenu({ agent }: { agent: Agent }) {
  if (agent.config.custom?.protocol === 'oneshot') return <span className="px-1.5 text-[12px] text-dim" title={isMac ? 'Bu CLI izin sormaz; sınırı sandbox uygular.' : 'Bu CLI izin sormaz. Windows’ta sandbox olmadığı için dikkatli kullanın.'}>İzin sormaz</span>
  return (
    <Popover width={290} trigger={(_o, toggle) => <Trigger label="İzin modu" onClick={toggle}><Shield size={12} className="shrink-0" /><span className="truncate">{MODES[agent.config.mode].text}</span></Trigger>}>
      {(close) => (Object.keys(MODES) as PermissionMode[]).map((m) => (
        <MenuItem key={m} checked={agent.config.mode === m} detail={MODES[m].detail} onClick={() => (close(), void attempt(api.call('agent.update', { id: agent.id, config: { mode: m } })))}>{MODES[m].text}</MenuItem>
      ))}
    </Popover>
  )
}

function ChatHistory({ agent, busy }: { agent: Agent; busy: boolean }) {
  const [chats, setChats] = useState<Chat[]>([])
  const load = async (): Promise<void> => setChats((await attempt(api.call('agent.chats', { id: agent.id }))) ?? [])
  const remove = async (chat: Chat): Promise<void> => {
    if (!(await confirm({ title: 'Sohbet silinsin mi?', detail: `"${chat.title}" AgentDock geçmişinden kalıcı olarak silinir.`, action: 'Sil', danger: true }))) return
    await attempt(api.call('agent.deleteChat', { id: agent.id, chatId: chat.id }))
    await load()
  }
  return (
    <Popover width={320} align="end" trigger={(open, toggle) => <IconButton label="Sohbet geçmişi" className="size-6 @max-[260px]/head:hidden" disabled={busy} onClick={() => (!open && void load(), toggle())}><History size={14} /></IconButton>}>
      {(close) => chats.map((c) => (
        <div key={c.id} className="flex items-center">
          <div className="min-w-0 flex-1"><MenuItem checked={c.id === agent.chatId} detail={ago(c.updatedAt)} onClick={() => (close(), void attempt(api.call('agent.selectChat', { id: agent.id, chatId: c.id })))}><span className="block truncate">{c.title}</span></MenuItem></div>
          <IconButton label="Sohbeti sil" onClick={() => (close(), void remove(c))}><Trash2 size={13} /></IconButton>
        </div>
      ))}
    </Popover>
  )
}

export async function removeAgent(agent: Agent): Promise<void> {
  const { worktree } = agent.config
  if (!(await confirm({
    title: `${agent.name} kaldırılsın mı?`, action: 'Kaldır', danger: true,
    detail: `Ajanın sohbet geçmişi ve değişiklik kayıtları silinir. Proje dosyalarına dokunulmaz.${worktree ? ` Worktree klasörü kaldırılır, ${worktree.branch} dalı kalır.` : ''}`,
  }))) return
  let removed = true
  try {
    await api.call('agent.remove', { id: agent.id })
  } catch (error) {
    removed = worktree !== undefined && await confirm({ title: 'Worktree kaldırılamadı', detail: `${(error as Error).message}\n\nZorla kaldırırsanız worktree içindeki commit edilmemiş iş kaybolur.`, action: 'Zorla kaldır', danger: true })
      && (await attempt(api.call('agent.remove', { id: agent.id, deleteWorktree: true }).then(() => true))) === true
  }
  if (!removed) return
  useStore.getState().dock?.closeAgent(agent.id)
  set((s) => ({ agents: s.agents.filter((a) => a.id !== agent.id), permissions: s.permissions.filter((p) => p.agentId !== agent.id) }))
}

/** CLI'nın bildirdiği bağlam doluluğu ve maliyet. */
function spent(runtime?: AgentRuntime): string {
  const u = runtime?.usage
  return [u?.used && u.size ? `${compact(u.used)} / ${compact(u.size)} bağlam` : '', u?.costUsd ? `$${u.costUsd.toFixed(2)}` : ''].filter(Boolean).join(' · ')
}

const isBusy = (runtime?: AgentRuntime): boolean => ['starting', 'running', 'waiting', 'blocked'].includes(runtime?.status ?? 'idle')

/** Panel başlığının sağındaki ajan düğmeleri. */
export function AgentActions({ agentId }: { agentId: string }) {
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId))
  const runtime = useStore((s) => s.runtimes[agentId])
  const project = useStore((s) => s.project)
  if (!agent || !project) return null
  const busy = isBusy(runtime)
  const info = spent(runtime)
  return (
    <>
      <UsageChip agent={agent} />
      <IconButton label="Yeni sohbet" className="size-6 @max-[345px]/head:hidden" disabled={busy} onClick={() => void attempt(api.call('agent.newChat', { id: agentId }))}><MessageSquarePlus size={14} /></IconButton>
      <ChatHistory agent={agent} busy={busy} />
      <Popover width={220} align="end" trigger={(_o, toggle) => <IconButton label="Ajan menüsü" className="size-6" onClick={toggle}><Ellipsis size={15} /></IconButton>}>
        {(close) => <>
          {info && <p className="px-2.5 py-1.5 text-[12px] text-dim tabular-nums">{info}</p>}
          <MenuItem disabled={busy} onClick={() => (close(), void attempt(api.call('agent.newChat', { id: agentId })))}>Yeni sohbet</MenuItem>
          <MenuItem onClick={() => (close(), set({ dialog: { agent: agentId } }))}>Ajan ayarları</MenuItem>
          {agent.provider !== 'custom' && <MenuItem onClick={() => (close(), void openTerminal(project.path, agent.provider))}>Terminalde giriş yap</MenuItem>}
          <MenuItem danger onClick={() => (close(), void removeAgent(agent))}>Ajanı kaldır</MenuItem>
        </>}
      </Popover>
    </>
  )
}

function Composer({ agent, busy }: { agent: Agent; busy: boolean }) {
  const text = useStore((s) => s.drafts[agent.id] ?? '')
  const files = useStore((s) => s.attached[agent.id]) ?? NO_FILES
  const empty = !text.trim() && !files.length
  const queued = useStore((s) => s.runtimes[agent.id]?.queued)
  const info = useStore((s) => spent(s.runtimes[agent.id]))
  const ref = useRef<HTMLTextAreaElement>(null)
  const write = (value: string): void => set((s) => ({ drafts: { ...s.drafts, [agent.id]: value } }))
  const attach = (names: string[]): void => set((s) => ({ attached: { ...s.attached, [agent.id]: names } }))
  const detach = (name: string): void => {
    attach(files.filter((n) => n !== name))
    void attempt(api.call('attach.remove', { agentId: agent.id, name }))
  }
  useLayoutEffect(() => {
    const el = ref.current!
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [text])
  const send = async (): Promise<void> => {
    if (empty) return
    write('')
    attach([])
    try {
      await api.call('agent.prompt', { id: agent.id, text, files })
    } catch (error) {
      write(text)
      attach(files)
      void attempt(Promise.reject(error))
    }
  }
  const stop = (): void => void attempt(api.call('agent.stop', { id: agent.id }))
  return (
    <div
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={(e) => e.dataTransfer.files.length && (e.preventDefault(), void attachTo(agent.id, [...e.dataTransfer.files]))}
      onPaste={(e) => e.clipboardData.files.length && (e.preventDefault(), void attachTo(agent.id, [...e.clipboardData.files]))}
      className="@container mx-3 mb-3 shrink-0 rounded-xl bg-raised ring-1 ring-line focus-within:ring-2 focus-within:ring-blue">
      {queued?.map((q, i) => (
        <div key={i} className="flex items-center gap-2 px-3 pt-1.5 text-dim">
          <span className="min-w-0 flex-1 truncate">Sırada: {q}</span>
          <IconButton label="Sıradan çıkar" className="size-5" onClick={() => void attempt(api.call('agent.unqueue', { id: agent.id, index: i }))}><X size={12} /></IconButton>
        </div>
      ))}
      {files.length > 0 && <Attachments agentId={agent.id} names={files} onRemove={detach} />}
      <textarea ref={ref} rows={1} value={text} aria-label={`${agent.name} için mesaj`} placeholder={busy ? 'Sıradaki mesajı yazın' : `${agent.name} için görev yazın`}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          } else if (e.key === 'Escape' && busy) stop()
        }}
        className="block w-full resize-none bg-transparent px-3.5 pt-3 pb-1.5 text-[14px] outline-none select-text placeholder:text-dim" />
      <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
        {agent.config.custom?.protocol !== 'oneshot' && <><ModelMenu agent={agent} /><EffortMenu agent={agent} /></>}
        <ModeMenu agent={agent} />
        <span className="flex-1" />
        {info && <span className="mr-1.5 hidden shrink-0 text-[12px] text-dim tabular-nums @min-[460px]:inline">{info}</span>}
        {busy && <button type="button" title="Durdur (Esc)" aria-label="Durdur" onClick={stop} className="inline-flex size-7 items-center justify-center rounded-md bg-red text-panel hover:brightness-110"><Square size={11} fill="currentColor" /></button>}
        {(!busy || !empty) && <button type="button" title={busy ? 'Sıraya ekle (Enter)' : 'Gönder (Enter)'} aria-label="Gönder" disabled={empty} onClick={() => void send()} className="inline-flex size-7 items-center justify-center rounded-md bg-blue text-blue-ink enabled:hover:brightness-110 disabled:bg-sunk disabled:text-dim"><ArrowUp size={15} /></button>}
      </div>
    </div>
  )
}

const NO_REQUESTS: PermissionRequest[] = []

export function AgentPanel({ agentId }: { agentId: string }) {
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId))
  const runtime = useStore((s) => s.runtimes[agentId])
  const items = useStore((s) => s.items[agentId]) ?? NONE
  const loaded = useStore((s) => Boolean(s.items[agentId]))
  const all = useStore((s) => s.permissions)
  const project = useStore((s) => s.project)
  const requests = all.length ? all.filter((p) => p.agentId === agentId) : NO_REQUESTS
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const last = useRef(0)
  const held = useStore((s) => s.locks.held.some((h) => h.agentId === agentId))
  const rows = useMemo(() => groupItems(items), [items])

  useEffect(() => {
    if (!loaded) void loadItems(agentId)
  }, [agentId, loaded])
  useLayoutEffect(() => {
    if (pinned.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [items, requests.length, held])

  // Mesajların gerçek yüksekliği çizilince, görseller yüklenince ve panel boyutu değişince de altta kalır.
  const filled = items.length > 0
  useEffect(() => {
    const el = scroller.current
    if (!el || !content.current) return
    const watch = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    watch.observe(el)
    watch.observe(content.current)
    return () => watch.disconnect()
  }, [filled])

  if (!agent || !project) return null
  const busy = isBusy(runtime)
  const root = agent.config.worktree?.path ?? project.path
  const login = (): void => void openTerminal(project.path, agent.provider)

  return (
    <div className="flex h-full flex-col bg-panel">
      {(held || agent.config.worktree) && (
        <div className="flex h-7 shrink-0 items-center gap-1.5 px-3">
          {agent.config.worktree && <span title={agent.config.worktree.path} className="inline-flex min-w-0 items-center gap-1 text-[12px] text-dim"><GitBranch size={12} className="shrink-0" /><span className="truncate">{agent.config.worktree.branch}</span></span>}
          <LockChip agentId={agentId} />
        </div>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-3 pt-2 pb-4"
        onScroll={(e) => {
          const el = e.currentTarget
          // İçerik büyüyünce de alttan uzaklaşılır; takibi yalnızca yukarı kaydırmak bırakır.
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) pinned.current = true
          else if (el.scrollTop < last.current) pinned.current = false
          last.current = el.scrollTop
        }}>
        {loaded && items.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center text-center text-dim">
            <p className="font-medium text-ink">Yeni sohbet</p>
            <p className="mt-1 max-w-64">{MODES[agent.config.mode].detail}</p>
          </div>
        )}
        {filled && <div ref={content} className="mx-auto max-w-[760px] text-[14px]">
          {rows.map((r) => (r.kind === 'group' ? <Tools key={r.id} group={r} root={root} /> : <Item key={r.id} agentId={agentId} item={r} root={root} onLogin={login} />))}
        </div>}
      </div>
      <div className="mx-auto w-full max-w-[784px] shrink-0">
        {!requests.length && <WaitCard agentId={agentId} />}
        {requests[0] && <PermissionCard key={requests[0].id} request={requests[0]} root={root} more={requests.length - 1} />}
        <Composer agent={agent} busy={busy} />
      </div>
    </div>
  )
}
