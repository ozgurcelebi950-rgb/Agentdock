import type { AgentConfig, FileDiff, ModelOption, ToolCall, ToolType } from '@shared/types'

export interface PermissionAsk {
  type: ToolType
  title: string
  command?: string
  paths?: string[]
  /** Komutun çalışacağı klasör, projeden farklıysa. */
  cwd?: string
  diffs?: FileDiff[]
  internal?: boolean
  /** CLI'nın kendi bildirdiği ek gerekçe. Varsa istek her zaman kullanıcıya gider. */
  escalation?: string
}

export type Verdict = { allow: true } | { allow: false; reason: string }

export type AdapterEvent =
  | { type: 'text'; id: string; delta: string }
  | { type: 'text-full'; id: string; text: string }
  | { type: 'thought'; id: string; delta: string }
  | { type: 'tool'; call: Partial<ToolCall> & { callId: string } }
  | { type: 'plan'; entries: { text: string; status: string }[] }
  | { type: 'session'; sessionId: string }
  | { type: 'models'; models: ModelOption[]; efforts?: string[]; current?: string; effort?: string }
  | { type: 'usage'; used?: number; size?: number; costUsd?: number }
  /** CLI'nın kendiliğinden bildirdiği abonelik limiti; sağlayıcıya özgü ham veri. */
  | { type: 'limits'; data: unknown }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string }

export interface AdapterHost {
  cwd: string
  command: string
  args: string[]
  env: Record<string, string>
  /** Her turda güncel ayarı okur. */
  config(): AgentConfig
  /** Seatbelt ile sarılmış komutu verir; sandbox kapalıysa olduğu gibi döner. */
  wrap(command: string, args: string[]): { command: string; args: string[] }
  denied: string[]
  sessionId?: string
  mcp: { url: string; token: string; configFile: string } | null
  apiKey?: string
  emit(event: AdapterEvent): void
  ask(request: PermissionAsk): Promise<Verdict>
  onExit(message: string): void
}

export interface TurnResult {
  status: 'completed' | 'stopped' | 'failed'
  error?: string
  login?: boolean
}

/** Modele doğrudan gönderilen görsel. */
export interface ImageInput {
  mime: string
  data: Buffer
}

/** Kullanıcının mesaja eklediği dosya. */
export interface Attachment {
  name: string
  path: string
  image?: ImageInput
}

export interface Adapter {
  start(): Promise<void>
  prompt(text: string, images?: ImageInput[]): Promise<TurnResult>
  interrupt(): void
  dispose(): void
}

export class AuthError extends Error {}
export class SessionLostError extends Error {}

const AUTH = /not logged in|please run \/login|invalid api key|api key is missing|unauthori[sz]ed|authentication|auth(?:entication)? (?:required|failed)|\b401\b|login required|sign in/i
export const looksLikeAuth = (text: string): boolean => AUTH.test(text)
