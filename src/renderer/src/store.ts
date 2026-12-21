import { create } from 'zustand'
import type { DockEvent, ProjectState } from '@shared/api'
import type * as T from '@shared/types'
import { message } from './lib/format'

export type DiffSource = { type: 'git'; root: string; path: string; from?: string } | { type: 'change'; id: string; path: string }
export interface Toast { id: number; level: 'info' | 'error' | 'warn'; text: string }
export interface Confirm { title: string; detail?: string; action: string; danger?: boolean; resolve(ok: boolean): void }

/** Dock alanının dışarıya açtığı işlemler; DockArea bağlanınca doldurur. */
export interface DockControls {
  openAgent(id: string): void
  closeAgent(id: string): void
  openFile(root: string, path: string): void
  openDiff(source: DiffSource): void
}

interface State {
  ready: boolean
  home: string
  settings: T.Settings
  projects: T.Project[]
  project: T.Project | null
  agents: T.Agent[]
  runtimes: Record<string, T.AgentRuntime>
  items: Record<string, T.ChatItem[]>
  permissions: T.PermissionRequest[]
  changes: T.AgentChange[]
  conflicts: T.Conflict[]
  locks: T.LockState
  shared: T.SharedFile[]
  messages: T.AgentMessage[]
  memory: T.MemoryEntry[]
  terminals: T.TerminalInfo[]
  providers: T.ProviderInfo[] | null
  usage: Partial<Record<T.ProviderId, T.ProviderUsage>>
  drafts: Record<string, string>
  /** Gönderilmeyi bekleyen mesaja eklenmiş dosyalar, ajan başına. */
  attached: Record<string, string[]>
  root: string
  sidebar: boolean
  right: boolean
  bottom: boolean
  dialog: 'add-agent' | 'settings' | { agent: string } | null
  toasts: Toast[]
  confirm: Confirm | null
  dock: DockControls | null
  /** Dock alanında seçili panelin ajanı. */
  activeAgent: string | null
  /** Dock hazır olunca açılacak ajan (bildirime tıklanınca). */
  pendingAgent: string | null
  /** Dosya sistemi değişince artar; ağaç ve git görünümü dinler. */
  fsTick: number
}

const api = window.dock

export const useStore = create<State>(() => ({
  ready: false, home: '', settings: { theme: 'system', hubName: 'Liman', deniedPaths: [], idleMinutes: 10, binaries: {} }, projects: [], project: null, agents: [], runtimes: {}, items: {},
  permissions: [], changes: [], conflicts: [], locks: { held: [], waits: [] }, shared: [], messages: [], memory: [], terminals: [], providers: null, usage: {}, drafts: {}, attached: {}, root: '',
  sidebar: true, right: false, bottom: false, dialog: null, toasts: [], confirm: null, dock: null, activeAgent: null, pendingAgent: null, fsTick: 0,
}))

export const set = useStore.setState
export const get = useStore.getState

let toastId = 0
export function toast(text: string, level: Toast['level'] = 'info'): void {
  const id = ++toastId
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, level, text }] }))
  setTimeout(() => dismissToast(id), level === 'error' ? 9000 : 4500)
}
export const dismissToast = (id: number): void => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))

/** Hata olursa bildirim gösterir ve undefined döner. */
export async function attempt<V>(job: Promise<V>): Promise<V | undefined> {
  try {
    return await job
  } catch (error) {
    toast(message(error), 'error')
    return undefined
  }
}

export const confirm = (c: Omit<Confirm, 'resolve'>): Promise<boolean> =>
  new Promise((resolve) => set({ confirm: { ...c, resolve: (ok) => (set({ confirm: null }), resolve(ok)) } }))

export const openDock = (): DockControls | null => get().dock

export async function loadProviders(refresh = false): Promise<void> {
  if (refresh) set({ providers: null })
  const providers = await attempt(api.call('providers.list', { refresh }))
  if (providers) set({ providers })
}

function adopt(state: ProjectState): void {
  set({
    project: state.project, agents: state.agents, runtimes: Object.fromEntries(state.runtimes.map((r) => [r.agentId, r])), items: {}, permissions: state.permissions,
    changes: state.changes, conflicts: state.conflicts, locks: state.locks, shared: [], messages: state.messages, memory: state.memory, terminals: state.terminals, root: state.project.path,
  })
}

export async function openProject(id: string): Promise<void> {
  const state = await attempt(api.call('project.open', { id }))
  if (!state) return
  adopt(state)
  void loadShared(id)
  set({ projects: (await api.call('app.state', {})).projects })
}

export async function pickProject(): Promise<void> {
  const project = await attempt(api.call('project.pick', {}))
  if (project) await openProject(project.id)
}

async function loadShared(projectId: string): Promise<void> {
  const shared = await attempt(api.call('shared.list', { projectId }))
  if (shared && get().project?.id === projectId) set({ shared })
}

export async function loadItems(agentId: string): Promise<void> {
  const items = await attempt(api.call('agent.items', { id: agentId }))
  if (items) set((s) => ({ items: { ...s.items, [agentId]: items } }))
}

export function applyAgent(agent: T.Agent): void {
  set((s) => {
    const old = s.agents.find((a) => a.id === agent.id)
    return { agents: old ? s.agents.map((a) => (a.id === agent.id ? agent : a)) : [...s.agents, agent] }
  })
}

function mergeItems(old: T.ChatItem[], incoming: T.ChatItem[]): T.ChatItem[] {
  const next = old.slice()
  for (const item of incoming) {
    // Güncellenen öğeler hemen her zaman sondadır.
    let i = next.length - 1
    while (i >= 0 && next[i].id !== item.id) i--
    if (i >= 0) next[i] = item
    else next.push(item)
  }
  return next
}

const warned = new Set<string>()
const USAGE_NAMES: Partial<Record<T.ProviderId, string>> = { codex: 'Codex', antigravity: 'Antigravity', claude: 'Claude Code' }

/** Bir pencere %80'i ve %100'ü geçince, yenilenene kadar bir kez uyarır. Açılıştaki ilk okuma da uyarır. */
function warnUsage(usage: T.ProviderUsage): void {
  if (!get().agents.some((a) => a.provider === usage.provider && !a.config.useApiKey)) return
  for (const w of usage.windows) {
    const level = w.used >= 100 ? 100 : w.used >= 80 ? 80 : 0
    const key = `${usage.provider}:${w.id}:${w.resetsAt ?? ''}:${level}`
    if (!level || warned.has(key)) continue
    warned.add(key)
    const when = w.resetsAt ? ` ${new Date(w.resetsAt).toLocaleString('tr-TR', { weekday: w.resetsAt - Date.now() > 86_400_000 ? 'short' : undefined, hour: '2-digit', minute: '2-digit' })} itibarıyla yenilenir.` : ''
    const name = `${USAGE_NAMES[usage.provider] ?? usage.provider}${w.group ? ` (${w.group})` : ''}`
    toast(level === 100 ? `${name}: ${w.label.toLocaleLowerCase('tr')} limit doldu.${when}` : `${name}: ${w.label.toLocaleLowerCase('tr')} limitin %${w.used} kadarı kullanıldı.${when}`, level === 100 ? 'error' : 'warn')
  }
}

let booted: () => void
const boots = new Promise<void>((resolve) => (booted = resolve))

async function showAgent(projectId: string, agentId: string): Promise<void> {
  await boots
  const { project, dock } = get()
  if (project?.id === projectId && dock) return dock.openAgent(agentId)
  set({ pendingAgent: agentId })
  if (project?.id !== projectId) await openProject(projectId)
}

async function onEvent(event: DockEvent): Promise<void> {
  const { project, agents } = get()
  switch (event.type) {
    case 'agent': {
      if (event.agent.projectId !== project?.id) return
      const old = agents.find((a) => a.id === event.agent.id)
      applyAgent(event.agent)
      if (!old || old.chatId !== event.agent.chatId) await loadItems(event.agent.id)
      return
    }
    case 'runtime':
      set((s) => ({ runtimes: { ...s.runtimes, [event.runtime.agentId]: event.runtime } }))
      return
    case 'items':
      set((s) => {
        const old = s.items[event.agentId]
        const agent = s.agents.find((a) => a.id === event.agentId)
        if (!old || agent?.chatId !== event.chatId) return s
        return { items: { ...s.items, [event.agentId]: mergeItems(old, event.items) } }
      })
      return
    case 'permission':
      if (agents.some((a) => a.id === event.request.agentId)) set((s) => ({ permissions: [...s.permissions, event.request] }))
      return
    case 'permission-done':
      set((s) => ({ permissions: s.permissions.filter((p) => p.id !== event.id) }))
      return
    case 'finished':
      return
    case 'open-agent':
      return showAgent(event.projectId, event.agentId)
    case 'files':
      set((s) => ({ fsTick: s.fsTick + 1 }))
      return
    case 'usage':
      warnUsage(event.usage)
      set((s) => ({ usage: { ...s.usage, [event.usage.provider]: event.usage } }))
      return
    case 'terminal-exit':
      set((s) => ({ terminals: s.terminals.filter((t) => t.id !== event.id) }))
      void loadProviders(true)
      return
  }
  if (!('projectId' in event) || event.projectId !== project?.id) return
  const { projectId } = event
  if (event.type === 'changes') set({ changes: await api.call('changes.list', { projectId }) })
  else if (event.type === 'locks') set({ locks: event.locks })
  else if (event.type === 'shared') await loadShared(projectId)
  else if (event.type === 'messages') {
    const known = new Set(get().messages.map((m) => m.id))
    const messages = await api.call('message.list', { projectId })
    set({ messages })
    for (const m of messages) {
      if (m.state !== 'pending' || known.has(m.id)) continue
      const name = (id: string): string => get().agents.find((a) => a.id === id)?.name ?? 'Ajan'
      toast(`${name(m.from)}, ${name(m.to)} ajanına soru sormak istiyor. ${get().settings.hubName} panelinden onaylayın.`, 'warn')
    }
  }
  else if (event.type === 'memory') set({ memory: await api.call('memory.list', { projectId }) })
  else if (event.type === 'conflicts') {
    const known = new Set(get().conflicts.map((c) => c.path))
    const fresh = event.conflicts.filter((c) => c.kind === 'same' && !known.has(c.path))
    if (fresh.length) toast(`Çakışma: ${fresh[0].path} dosyasını birden fazla ajan düzenledi.`, 'warn')
    set({ conflicts: event.conflicts })
  }
}

export async function boot(): Promise<void> {
  api.on((event) => void onEvent(event))
  const state = await api.call('app.state', {})
  set({ settings: state.settings, projects: state.projects, home: state.home })
  if (state.projects[0]) await openProject(state.projects[0].id)
  set({ ready: true })
  booted()
  void loadProviders()
  void api.call('usage.list', {}).then((list) => set({ usage: Object.fromEntries(list.map((u) => [u.provider, u])) }), () => {})
}
