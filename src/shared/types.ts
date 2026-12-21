export type ProviderId = 'claude' | 'codex' | 'gemini' | 'antigravity' | 'opencode' | 'custom'
export type PermissionMode = 'readonly' | 'ask' | 'edit' | 'auto'
export type AgentStatus = 'idle' | 'starting' | 'running' | 'waiting' | 'blocked' | 'done' | 'error'

export interface Project {
  id: string
  name: string
  path: string
  createdAt: number
  openedAt: number
  /** Ajan mesajları onay bekler mi, doğrudan iletilir mi. */
  delivery: 'manual' | 'auto'
  /** Bütün ajanların MCP üzerinden okuyabildiği serbest metin. */
  context: string
  /** Aynı klasöre yazan ajanlar sıraya girer. */
  folderLocks: boolean
  layout: unknown
}

export interface Worktree {
  path: string
  branch: string
  base: string
}

export interface CustomCommand {
  command: string
  args: string[]
  protocol: 'acp' | 'oneshot'
}

export interface AgentConfig {
  model?: string
  effort?: string
  mode: PermissionMode
  extraRoots: string[]
  deniedPaths: string[]
  sandbox: boolean
  useApiKey: boolean
  custom?: CustomCommand
  worktree?: Worktree
}

export interface Agent {
  id: string
  projectId: string
  name: string
  provider: ProviderId
  flag: number
  config: AgentConfig
  chatId: string
  createdAt: number
}

export interface ModelOption {
  id: string
  name: string
  efforts?: string[]
}

/** Abonelik limitinin bir penceresi; CLI'nın bildirdiği haliyle. */
export interface UsageWindow {
  id: string
  /** Aynı CLI'da birden fazla kota varsa (ör. Gemini, Claude ve GPT). */
  group?: string
  label: string
  /** Kullanılan yüzde, 0-100. */
  used: number
  resetsAt?: number
}

export interface ProviderUsage {
  provider: ProviderId
  windows: UsageWindow[]
  plan?: string
  blocked?: boolean
  error?: string
  updatedAt: number
}

/** Veritabanına yazılmayan, çalışma anına ait ajan durumu. */
export interface AgentRuntime {
  agentId: string
  status: AgentStatus
  models: ModelOption[]
  efforts: string[]
  currentModel?: string
  currentEffort?: string
  queued: string[]
  usage?: { used?: number; size?: number; costUsd?: number }
  error?: string
  turnStartedAt?: number
}

export interface Chat {
  id: string
  agentId: string
  title: string
  sessionId?: string
  createdAt: number
  updatedAt: number
}

export interface FileDiff {
  path: string
  oldText?: string
  newText?: string
  patch?: string
}

export type ToolType = 'edit' | 'command' | 'read' | 'fetch' | 'mcp' | 'other'

export interface ToolCall {
  callId: string
  type: ToolType
  title: string
  command?: string
  paths?: string[]
  status: 'pending' | 'running' | 'done' | 'failed' | 'declined'
  output?: string
  diffs?: FileDiff[]
}

export type ItemBody =
  | { kind: 'user'; text: string; from?: string; files?: string[] }
  | { kind: 'assistant'; text: string }
  | { kind: 'thought'; text: string }
  | { kind: 'tool'; tool: ToolCall }
  | { kind: 'plan'; entries: { text: string; status: string }[] }
  | { kind: 'shared'; name: string }
  | { kind: 'notice'; level: 'info' | 'warn' | 'error'; text: string; login?: boolean }

export type ChatItem = { id: string; chatId: string; turnId: string; createdAt: number } & ItemBody

export type PermissionAnswer = 'once' | 'session' | 'deny'

export interface PermissionRequest {
  id: string
  agentId: string
  type: ToolType
  title: string
  command?: string
  paths: string[]
  reasons: string[]
  danger: boolean
  diffs?: FileDiff[]
  createdAt: number
}

export interface PermissionLogEntry {
  id: number
  agentId: string
  agentName: string
  at: number
  type: ToolType
  subject: string
  decision: 'allow' | 'deny'
  by: 'policy' | 'user'
  reason: string
}

/** Bir ajan turunun değiştirdiği tek dosya. */
export interface AgentChange {
  id: string
  turnId: string
  agentId: string
  cwd: string
  path: string
  status: 'added' | 'modified' | 'deleted'
  /** tool: ajanın aracı bildirdi · solo: o sırada tek çalışan ajandı · unsure: kesin değil */
  attribution: 'tool' | 'solo' | 'unsure'
  state: 'open' | 'accepted' | 'reverted'
  createdAt: number
}

export interface Conflict {
  path: string
  agentIds: string[]
  /** same: aynı dosya · branch: farklı worktree'lerde aynı yol */
  kind: 'same' | 'branch'
  at: number
}

/** Ortak klasördeki dosya. */
export interface SharedFile {
  name: string
  path: string
  size: number
  image: boolean
  mtime: number
  /** Ajan adı veya Kullanıcı. Klasöre elle bırakılan dosyada boştur. */
  author?: string
  to?: string
  note?: string
  createdAt: number
}

export interface LockState {
  /** Yollar çalışma klasörüne görelidir. */
  held: { agentId: string; path: string; dir: boolean }[]
  waits: { id: string; agentId: string; paths: string[]; blockers: string[]; deadlock: boolean; since: number }[]
}

export type MessageKind = 'info' | 'help' | 'reply'
export type MessageState = 'pending' | 'queued' | 'delivered' | 'rejected' | 'answered'

export interface AgentMessage {
  id: string
  projectId: string
  /** Ajan kimliği veya kullanıcı. */
  from: string
  to: string
  kind: MessageKind
  body: string
  replyTo?: string
  state: MessageState
  hops: number
  read: boolean
  createdAt: number
}

export interface MemoryEntry {
  key: string
  projectId: string
  value: string
  author: string
  updatedAt: number
}

export interface ProviderInfo {
  id: ProviderId
  name: string
  vendor: string
  found: boolean
  path?: string
  version?: string
  auth: 'ok' | 'missing' | 'unknown'
  authNote: string
  loginCommand?: string
  installHint: string
  apiKeyEnv?: string
  hasApiKey: boolean
}

export interface FileEntry {
  name: string
  path: string
  dir: boolean
}

export interface FileContent {
  path: string
  content: string
  mtime: number
  binary: boolean
  tooLarge: boolean
}

export interface GitFile {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflict'
  from?: string
}

export interface GitCommit {
  hash: string
  subject: string
  author: string
  date: number
}

export interface GitStatus {
  repo: boolean
  branch: string
  ahead: number
  behind: number
  files: GitFile[]
}

export interface DiffPair {
  path: string
  before: string
  after: string
  binary: boolean
}

export interface TerminalInfo {
  id: string
  title: string
  cwd: string
}

export interface Settings {
  /** Ajanların dosya ve mesaj bıraktığı ortak yerin adı. Kullanıcı sohbette bu adla söz eder. */
  hubName: string
  theme: 'system' | 'light' | 'dark'
  deniedPaths: string[]
  idleMinutes: number
  binaries: Partial<Record<ProviderId, string>>
}

export interface Workspace {
  id: string
  label: string
  path: string
  branch?: string
}
