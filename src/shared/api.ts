import type * as T from './types'

type Empty = Record<string, never>

/** Renderer'ın çağırabildiği her metot. Girdiler ana süreçte zod ile doğrulanır. */
export interface Api {
  'app.state': { in: Empty; out: { settings: T.Settings; projects: T.Project[]; home: string } }
  'app.settings': { in: Partial<T.Settings>; out: T.Settings }
  /** Şu an ekranda görünen ajan panelleri; görünen ajan için bitiş bildirimi çıkmaz. */
  'app.visible': { in: { agentIds: string[] }; out: void }
  'app.openExternal': { in: { url: string }; out: void }
  'app.secret': { in: { provider: T.ProviderId; value: string | null }; out: void }
  'usage.list': { in: { refresh?: T.ProviderId }; out: T.ProviderUsage[] }
  'providers.list': { in: { refresh?: boolean }; out: T.ProviderInfo[] }

  'project.pick': { in: Empty; out: T.Project | null }
  'project.open': { in: { id: string }; out: ProjectState }
  'project.rename': { in: { id: string; name: string }; out: T.Project }
  'project.remove': { in: { id: string }; out: void }
  'project.update': { in: { id: string; delivery?: 'manual' | 'auto'; context?: string; folderLocks?: boolean; layout?: unknown }; out: T.Project }
  'dialog.folder': { in: Empty; out: string | null }

  'agent.create': { in: { projectId: string; name: string; provider: T.ProviderId; config: T.AgentConfig; worktree?: boolean }; out: T.Agent }
  'agent.update': { in: { id: string; name?: string; config?: Partial<T.AgentConfig> }; out: T.Agent }
  'agent.remove': { in: { id: string; deleteWorktree?: boolean }; out: void }
  /** files: attach.add ile eklenen dosyaların adları. */
  'agent.prompt': { in: { id: string; text: string; files?: string[] }; out: void }
  'agent.stop': { in: { id: string }; out: void }
  'agent.unqueue': { in: { id: string; index: number }; out: void }
  'agent.connect': { in: { id: string }; out: void }
  'agent.newChat': { in: { id: string }; out: T.Agent }
  'agent.chats': { in: { id: string }; out: T.Chat[] }
  'agent.selectChat': { in: { id: string; chatId: string }; out: T.Agent }
  'agent.deleteChat': { in: { id: string; chatId: string }; out: T.Agent }
  'agent.items': { in: { id: string }; out: T.ChatItem[] }
  'agent.worktree': { in: { id: string; enable: boolean; force?: boolean }; out: T.Agent }

  'permission.answer': { in: { id: string; answer: T.PermissionAnswer }; out: void }
  /** force: kilidi beklemeden devam et · skip: bu işlemden vazgeç */
  'lock.settle': { in: { id: string; action: 'force' | 'skip' }; out: void }
  /** Ajanın tuttuğu bütün kilitleri açar; sıradakiler ilerler. */
  'lock.release': { in: { agentId: string }; out: void }
  'permission.log': { in: { projectId: string }; out: T.PermissionLogEntry[] }

  'changes.list': { in: { projectId: string }; out: T.AgentChange[] }
  'changes.diff': { in: { id: string }; out: T.DiffPair }
  'changes.accept': { in: { ids: string[] }; out: void }
  'changes.revert': { in: { ids: string[] }; out: { reverted: string[]; failed: { path: string; error: string }[] } }

  'message.send': { in: { projectId: string; to: string; body: string }; out: void }
  'message.decide': { in: { id: string; approve: boolean }; out: void }
  'message.list': { in: { projectId: string }; out: T.AgentMessage[] }
  'memory.set': { in: { projectId: string; key: string; value: string | null }; out: void }
  'memory.list': { in: { projectId: string }; out: T.MemoryEntry[] }

  'attach.add': { in: { agentId: string; name: string; data: Uint8Array }; out: string }
  'attach.image': { in: { agentId: string; name: string; large?: boolean }; out: { mime: string; data: Uint8Array } }
  'attach.remove': { in: { agentId: string; name: string }; out: void }
  'shared.list': { in: { projectId: string }; out: T.SharedFile[] }
  'shared.add': { in: { projectId: string; name: string; data: Uint8Array }; out: string }
  'shared.image': { in: { projectId: string; name: string; large?: boolean }; out: { mime: string; data: Uint8Array } }
  'shared.trash': { in: { projectId: string; name: string }; out: void }
  /** Ad verilmezse klasörün kendisini açar. */
  'shared.reveal': { in: { projectId: string; name?: string }; out: void }

  'files.list': { in: { projectId: string; root: string; dir: string }; out: T.FileEntry[] }
  'files.read': { in: { projectId: string; root: string; path: string }; out: T.FileContent }
  'files.write': { in: { projectId: string; root: string; path: string; content: string; mtime: number | null }; out: { mtime: number } }
  'files.create': { in: { projectId: string; root: string; path: string; dir: boolean }; out: void }
  'files.trash': { in: { projectId: string; root: string; path: string }; out: void }

  'git.status': { in: { projectId: string; root: string }; out: T.GitStatus }
  'git.log': { in: { projectId: string; root: string }; out: T.GitCommit[] }
  'git.diff': { in: { projectId: string; root: string; path: string; from?: string }; out: T.DiffPair }
  'git.init': { in: { projectId: string; root: string }; out: void }
  'git.commit': { in: { projectId: string; root: string; paths: string[]; message: string }; out: T.GitCommit }
  'git.discard': { in: { projectId: string; root: string; paths: string[] }; out: void }
  'git.revert': { in: { projectId: string; root: string; hash: string }; out: void }
  'git.mergeWorktree': { in: { agentId: string }; out: { merged: boolean; message: string } }

  'terminal.create': { in: { projectId: string; root: string; login?: T.ProviderId }; out: T.TerminalInfo }
  /** Yeniden bağlanan görünüm için birikmiş çıktı. */
  'terminal.buffer': { in: { id: string }; out: string }
  'terminal.write': { in: { id: string; data: string }; out: void }
  'terminal.resize': { in: { id: string; cols: number; rows: number }; out: void }
  'terminal.kill': { in: { id: string }; out: void }
}

export interface ProjectState {
  project: T.Project
  agents: T.Agent[]
  runtimes: T.AgentRuntime[]
  permissions: T.PermissionRequest[]
  changes: T.AgentChange[]
  conflicts: T.Conflict[]
  locks: T.LockState
  messages: T.AgentMessage[]
  memory: T.MemoryEntry[]
  terminals: T.TerminalInfo[]
}

/** Ana süreçten renderer'a giden olaylar. */
export type DockEvent =
  | { type: 'agent'; agent: T.Agent }
  | { type: 'runtime'; runtime: T.AgentRuntime }
  | { type: 'items'; agentId: string; chatId: string; items: T.ChatItem[] }
  /** Ajanın sırası boşaldı. Kullanıcının durdurduğu tur bildirilmez. */
  | { type: 'finished'; agentId: string; projectId: string; ok: boolean; text: string }
  /** Bildirime tıklandı: projeyi ve ajanın panelini aç. */
  | { type: 'open-agent'; agentId: string; projectId: string }
  | { type: 'permission'; request: T.PermissionRequest }
  | { type: 'permission-done'; id: string }
  | { type: 'changes'; projectId: string }
  | { type: 'conflicts'; projectId: string; conflicts: T.Conflict[] }
  | { type: 'locks'; projectId: string; locks: T.LockState }
  | { type: 'shared'; projectId: string }
  | { type: 'usage'; usage: T.ProviderUsage }
  | { type: 'messages'; projectId: string }
  | { type: 'memory'; projectId: string }
  | { type: 'files'; root: string; paths: string[] }
  | { type: 'terminal-data'; id: string; data: string }
  | { type: 'terminal-exit'; id: string; code: number }

export type Method = keyof Api
export type In<K extends Method> = Api[K]['in']
export type Out<K extends Method> = Api[K]['out']

/** Electron hata mesajına kendi önekini ekler; sonucu zarf içinde taşımak bunu önler. */
export type Reply<K extends Method> = { ok: true; value: Out<K> } | { ok: false; error: string }
