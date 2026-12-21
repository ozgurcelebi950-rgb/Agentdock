import type { FileDiff, ModelOption, ToolCall, ToolType } from '@shared/types'
import { RpcError, RpcProcess } from './process'
import { AuthError, looksLikeAuth, type Adapter, type AdapterHost, type ImageInput, type TurnResult } from './types'

const TYPES: Record<string, ToolType> = { edit: 'edit', delete: 'edit', move: 'edit', execute: 'command', read: 'read', search: 'read', fetch: 'fetch' }
const STATUS: Record<string, ToolCall['status']> = { pending: 'pending', in_progress: 'running', completed: 'done', failed: 'failed' }

/** Agent Client Protocol: Gemini CLI, Antigravity CLI, OpenCode ve bunu konuşan özel ajanlar. */
export class AcpAdapter implements Adapter {
  private rpc: RpcProcess
  private sessionId = ''
  private seesImages = false
  private loading = false
  private stopping = false
  private calls = new Map<string, any>()
  private segment = 0
  private lastKind = ''

  constructor(private host: AdapterHost, private options: { apiKeyEnv?: string } = {}) {
    this.rpc = new RpcProcess(
      (method, params) => {
        if (method === 'session/update' && !this.loading && params.sessionId === this.sessionId) this.update(params.update)
      },
      (method, params) => this.request(method, params),
      (message) => host.onExit(message),
    )
  }

  async start(): Promise<void> {
    const { host } = this
    const env = { ...host.env }
    if (host.apiKey && this.options.apiKeyEnv) env[this.options.apiKeyEnv] = host.apiKey
    const wrapped = host.wrap(host.command, host.args)
    this.rpc.start(wrapped.command, wrapped.args, host.cwd, env)
    const init = await this.rpc.call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'agentdock', title: 'AgentDock', version: '0.1.0' },
    }, 60_000)
    const caps = init.agentCapabilities ?? {}
    this.seesImages = Boolean(caps.promptCapabilities?.image)
    const mcpServers: unknown[] = []
    if (host.mcp && caps.mcpCapabilities?.http) {
      mcpServers.push({ type: 'http', name: 'agentdock', url: host.mcp.url, headers: [{ name: 'Authorization', value: `Bearer ${host.mcp.token}` }] })
    } else if (host.mcp) {
      host.emit({ type: 'notice', level: 'warn', text: 'Bu CLI HTTP üzerinden MCP desteklemiyor; diğer ajanlarla mesajlaşamaz.' })
    }
    const params = { cwd: host.cwd, mcpServers }

    const open = async (): Promise<any> => {
      if (host.sessionId && (caps.sessionCapabilities?.resume || caps.loadSession)) {
        this.loading = true
        try {
          this.sessionId = host.sessionId
          return await this.rpc.call(caps.sessionCapabilities?.resume ? 'session/resume' : 'session/load', { ...params, sessionId: host.sessionId }, 60_000) ?? {}
        } catch (error) {
          if (this.isAuth(error)) throw error
          host.emit({ type: 'notice', level: 'warn', text: `Önceki oturum açılamadı, yeni oturum başlatıldı: ${(error as Error).message}` })
        } finally {
          this.loading = false
        }
      }
      const created = await this.rpc.call('session/new', params, 60_000)
      this.sessionId = created.sessionId
      return created
    }

    let session: any
    try {
      session = await open().catch(async (error) => {
        const method = (init.authMethods ?? []).find((m: any) => /api-?key/i.test(m.id))
        if (!this.isAuth(error) || !host.apiKey || !method) throw error
        await this.rpc.call('authenticate', { methodId: method.id }, 30_000)
        return open()
      })
    } catch (error) {
      throw this.isAuth(error) ? new AuthError((error as Error).message) : error
    }
    host.emit({ type: 'session', sessionId: this.sessionId })
    await this.applyOptions(session)
  }

  private isAuth(error: unknown): boolean {
    return (error instanceof RpcError && error.code === -32000) || looksLikeAuth((error as Error).message)
  }

  private async applyOptions(session: any): Promise<void> {
    const config = this.host.config()
    let options: any[] = session.configOptions ?? []
    const option = (category: string): any => options.find((o) => o.category === category || o.id === category)
    const choices = (o: any): any[] => (o?.options ?? []).flatMap((c: any) => c.options ?? [c])
    const set = async (o: any, value: string): Promise<void> => {
      if (!choices(o).some((c) => c.value === value) || o.currentValue === value) return
      const result = await this.rpc.call('session/set_config_option', { sessionId: this.sessionId, configId: o.id, value }, 20_000)
      if (result?.configOptions) options = result.configOptions
    }
    try {
      if (option('model')) {
        if (config.model) await set(option('model'), config.model)
        if (config.effort && option('thought_level')) await set(option('thought_level'), config.effort)
      } else if (config.model && session.models && session.models.currentModelId !== config.model) {
        await this.rpc.call('session/set_model', { sessionId: this.sessionId, modelId: config.model }, 20_000)
        session.models.currentModelId = config.model
      }
    } catch (error) {
      this.host.emit({ type: 'notice', level: 'warn', text: `Model seçilemedi: ${(error as Error).message}` })
    }
    const models: ModelOption[] = option('model')
      ? choices(option('model')).map((c) => ({ id: c.value, name: c.name }))
      : (session.models?.availableModels ?? []).map((m: any) => ({ id: m.modelId, name: m.name }))
    this.host.emit({
      type: 'models', models, efforts: choices(option('thought_level')).map((c) => c.value),
      current: option('model')?.currentValue ?? session.models?.currentModelId, effort: option('thought_level')?.currentValue,
    })
  }

  async prompt(text: string, images: ImageInput[] = []): Promise<TurnResult> {
    this.stopping = false
    this.calls.clear()
    this.segment++
    this.lastKind = ''
    // Görsel almayan CLI, dosyayı metindeki yoldan açar.
    const blocks = this.seesImages ? images.map((i) => ({ type: 'image', mimeType: i.mime, data: i.data.toString('base64') })) : []
    try {
      const result = await this.rpc.call('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }, ...blocks] })
      if (result.stopReason === 'cancelled' || this.stopping) return { status: 'stopped' }
      if (result.stopReason === 'refusal') return { status: 'failed', error: 'Model isteği reddetti.' }
      if (/^max_/.test(result.stopReason)) this.host.emit({ type: 'notice', level: 'warn', text: `Tur sınıra takıldı: ${result.stopReason}` })
      return { status: 'completed' }
    } catch (error) {
      if (this.stopping) return { status: 'stopped' }
      return { status: 'failed', error: (error as Error).message, login: this.isAuth(error) }
    }
  }

  interrupt(): void {
    this.stopping = true
    this.rpc.notify('session/cancel', { sessionId: this.sessionId })
  }

  dispose(): void {
    this.stopping = true
    this.rpc.kill()
  }

  private update(u: any): void {
    const { host } = this
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (u.content?.type !== 'text') return
        // Araya araç girince yeni bir mesaj balonu başlar.
        if (this.lastKind !== u.sessionUpdate) this.segment++
        this.lastKind = u.sessionUpdate
        const thought = u.sessionUpdate === 'agent_thought_chunk'
        host.emit({ type: thought ? 'thought' : 'text', id: `${this.segment}:${u.messageId ?? ''}`, delta: u.content.text })
        return
      }
      case 'tool_call':
      case 'tool_call_update': {
        this.lastKind = 'tool'
        const merged = { ...this.calls.get(u.toolCallId), ...Object.fromEntries(Object.entries(u).filter(([, v]) => v != null)) }
        this.calls.set(u.toolCallId, merged)
        host.emit({ type: 'tool', call: this.describe(merged) })
        return
      }
      case 'plan':
        host.emit({ type: 'plan', entries: (u.entries ?? []).map((e: any) => ({ text: e.content, status: e.status })) })
        return
      case 'usage_update':
        host.emit({ type: 'usage', used: u.used, size: u.size, costUsd: u.cost?.amount || undefined })
    }
  }

  private describe(call: any): ToolCall {
    const raw = call.rawInput ?? {}
    const content: any[] = call.content ?? []
    const diffs: FileDiff[] = content.filter((c) => c.type === 'diff').map((c) => ({ path: c.path, oldText: c.oldText ?? undefined, newText: c.newText }))
    // agy MCP çağrısını execute türünde bildirir; araç adını model değil CLI yazar.
    const type = call.name === 'call_mcp_tool' ? 'mcp' : TYPES[call.kind] ?? (/mcp|agentdock/i.test(`${call.name ?? ''} ${call.title ?? ''}`) ? 'mcp' : 'other')
    const command = type === 'command' ? raw.command ?? raw.CommandLine ?? raw.cmd ?? call.title : undefined
    const rawPath = raw.filePath ?? raw.file_path ?? raw.path ?? raw.Path
    const located = type === 'command' ? [] : [...(call.locations ?? []).map((l: any) => l.path), ...diffs.map((d) => d.path), ...(typeof rawPath === 'string' ? [rawPath] : [])]
    return {
      callId: call.toolCallId, type, command: Array.isArray(command) ? command.join(' ') : command,
      title: (Array.isArray(command) ? command.join(' ') : command) ?? call.title ?? call.name ?? 'Araç',
      paths: [...new Set<string>(located)].filter(Boolean), diffs: diffs.length ? diffs : undefined,
      status: STATUS[call.status] ?? 'running',
      output: content.filter((c) => c.type === 'content' && c.content?.type === 'text').map((c) => c.content.text).join('\n') || undefined,
    }
  }

  private async request(method: string, p: any): Promise<unknown> {
    if (method !== 'session/request_permission') throw new RpcError(`Desteklenmeyen istek: ${method}`, -32601)
    const merged = { ...this.calls.get(p.toolCall.toolCallId), ...Object.fromEntries(Object.entries(p.toolCall).filter(([, v]) => v != null)) }
    const call = this.describe(merged)
    const id = `${merged.name ?? ''} ${merged.title ?? ''} ${merged.rawInput?.ServerName ?? ''} ${merged.rawInput?.server ?? ''}`
    const verdict = await this.host.ask({
      type: call.type, title: call.title, command: call.command, paths: call.paths, diffs: call.diffs,
      // Yalnızca MCP türünde ve adı bizim sunucumuzla başlayan araçlar kendiliğinden onaylanır.
      internal: call.type !== 'edit' && call.type !== 'command' && /(?:^|[\s_./:(-])agentdock(?:$|[\s_./:)-])/i.test(id),
    })
    if (this.stopping) return { outcome: { outcome: 'cancelled' } }
    const wanted = verdict.allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always']
    const option = wanted.map((kind) => p.options.find((o: any) => o.kind === kind)).find(Boolean)
    if (!verdict.allow) this.host.emit({ type: 'tool', call: { callId: call.callId, status: 'declined', output: verdict.reason } })
    return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
  }
}
