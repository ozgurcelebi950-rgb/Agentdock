import type { ToolCall } from '@shared/types'
import { unwrapShell } from '../policy'
import { resolveIn } from '../paths'
import { RpcProcess } from './process'
import { AuthError, looksLikeAuth, type Adapter, type AdapterHost, type ImageInput, type TurnResult } from './types'

const STATUS: Record<string, ToolCall['status']> = { inProgress: 'running', completed: 'done', failed: 'failed', declined: 'declined' }

export class CodexAdapter implements Adapter {
  private rpc: RpcProcess
  private threadId = ''
  private turnId = ''
  private turn?: (result: TurnResult) => void
  private stopping = false
  private items = new Map<string, any>()
  private streamed = new Set<string>()

  constructor(private host: AdapterHost) {
    this.rpc = new RpcProcess(
      (method, params) => this.notify(method, params),
      (method, params) => this.request(method, params),
      (message) => {
        this.settle({ status: this.stopping ? 'stopped' : 'failed', error: message })
        host.onExit(message)
      },
    )
  }

  private settle(result: TurnResult): void {
    const turn = this.turn
    this.turn = undefined
    this.turnId = ''
    turn?.(result)
  }

  /** Codex kendi Seatbelt sandbox'ını kurar; iç içe sandbox çalışmadığı için dışarıdan sarılmaz. */
  async start(): Promise<void> {
    const { host } = this
    const config = host.config()
    const env = { ...host.env }
    const overrides: Record<string, unknown> = {}
    if (host.apiKey) {
      // Kullanıcının kayıtlı ChatGPT oturumunu değiştirmeden anahtarla bağlanır.
      env.AGENTDOCK_OPENAI_KEY = host.apiKey
      overrides.model_providers = {
        agentdock: { name: 'OpenAI API', base_url: 'https://api.openai.com/v1', env_key: 'AGENTDOCK_OPENAI_KEY', wire_api: 'responses' },
      }
    }
    if (host.mcp) {
      overrides.mcp_servers = {
        agentdock: { url: host.mcp.url, http_headers: { Authorization: `Bearer ${host.mcp.token}` }, default_tools_approval_mode: 'approve', tool_timeout_sec: 120 },
      }
    }
    this.rpc.start(host.command, [...host.args, 'app-server'], host.cwd, env)
    await this.rpc.call('initialize', { clientInfo: { name: 'agentdock', title: 'AgentDock', version: '0.1.0' }, capabilities: null }, 30_000)
    this.rpc.notify('initialized')

    const params = {
      cwd: host.cwd, model: config.model ?? null, modelProvider: host.apiKey ? 'agentdock' : null, config: overrides,
      approvalPolicy: this.approval(), sandbox: config.mode === 'readonly' ? 'read-only' : 'workspace-write',
    }
    let opened: any
    try {
      if (host.sessionId) {
        opened = await this.rpc.call('thread/resume', { ...params, threadId: host.sessionId, excludeTurns: true }, 60_000).catch((error: Error) => {
          host.emit({ type: 'notice', level: 'warn', text: `Önceki Codex oturumu açılamadı, yeni oturum başlatıldı: ${error.message}` })
          return null
        })
      }
      opened ??= await this.rpc.call('thread/start', params, 60_000)
    } catch (error) {
      throw looksLikeAuth((error as Error).message) ? new AuthError((error as Error).message) : error
    }
    this.threadId = opened.thread.id
    host.emit({ type: 'session', sessionId: this.threadId })

    const list = await this.rpc.call('model/list', {}, 20_000).catch(() => null)
    if (list?.data) {
      host.emit({
        type: 'models', current: config.model ?? opened.model, effort: config.effort ?? opened.reasoningEffort ?? undefined,
        models: list.data.filter((m: any) => !m.hidden).map((m: any) => ({
          id: m.model, name: m.displayName, efforts: m.supportedReasoningEfforts.map((e: any) => e.reasoningEffort),
        })),
      })
    }
  }

  private approval(): string {
    // untrusted: her komut ve düzenleme bize sorulur, kararı policy.ts verir.
    return this.host.config().mode === 'readonly' ? 'never' : 'untrusted'
  }

  async prompt(text: string, images: ImageInput[] = []): Promise<TurnResult> {
    const { host } = this
    const config = host.config()
    this.stopping = false
    this.items.clear()
    this.streamed.clear()
    const done = new Promise<TurnResult>((resolve) => (this.turn = resolve))
    const sandboxPolicy = config.mode === 'readonly'
      ? { type: 'readOnly', networkAccess: false }
      : { type: 'workspaceWrite', writableRoots: [host.cwd, ...config.extraRoots].map((p) => resolveIn(host.cwd, p)), networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
    const started = await this.rpc.call('turn/start', {
      threadId: this.threadId, input: [{ type: 'text', text, text_elements: [] }, ...images.map((i) => ({ type: 'image', url: `data:${i.mime};base64,${i.data.toString('base64')}` }))],
      approvalPolicy: this.approval(), sandboxPolicy, model: config.model ?? null, effort: config.effort ?? null,
    }, 60_000)
    if (this.turn) this.turnId = started.turn.id
    if (this.stopping) this.interrupt()
    return done
  }

  interrupt(): void {
    this.stopping = true
    if (!this.turnId) return
    this.rpc.call('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }, 5000).catch(() => this.rpc.kill())
  }

  dispose(): void {
    this.stopping = true
    this.rpc.kill()
  }

  private notify(method: string, p: any): void {
    const { host } = this
    if (p?.threadId && this.threadId && p.threadId !== this.threadId) return
    switch (method) {
      case 'item/agentMessage/delta':
        this.streamed.add(p.itemId)
        host.emit({ type: 'text', id: p.itemId, delta: p.delta })
        return
      case 'item/reasoning/summaryTextDelta':
        host.emit({ type: 'thought', id: `${p.itemId}:${p.summaryIndex ?? 0}`, delta: p.delta })
        return
      case 'item/started':
      case 'item/completed':
        this.item(p.item, method === 'item/completed')
        return
      case 'turn/plan/updated':
        host.emit({ type: 'plan', entries: (p.plan ?? []).map((s: any) => ({ text: s.step, status: s.status === 'inProgress' ? 'in_progress' : s.status })) })
        return
      case 'thread/tokenUsage/updated':
        host.emit({ type: 'usage', used: p.tokenUsage?.last?.totalTokens, size: p.tokenUsage?.modelContextWindow ?? undefined })
        return
      case 'account/rateLimits/updated':
        host.emit({ type: 'limits', data: p.rateLimits ?? p })
        return
      case 'error':
        if (p.willRetry) host.emit({ type: 'notice', level: 'warn', text: `${p.error.message} Yeniden deneniyor.` })
        return
      case 'turn/completed': {
        const { status, error } = p.turn
        if (status === 'interrupted') this.settle({ status: 'stopped' })
        else if (status === 'failed') {
          const text = [error?.message, error?.additionalDetails].filter(Boolean).join('\n') || 'Codex turu başarısız oldu.'
          this.settle({ status: 'failed', error: text, login: error?.codexErrorInfo === 'unauthorized' || looksLikeAuth(text) })
        } else this.settle({ status: 'completed' })
      }
    }
  }

  private item(item: any, completed: boolean): void {
    const { host } = this
    this.items.set(item.id, item)
    const status = STATUS[item.status] ?? (completed ? 'done' : 'running')
    switch (item.type) {
      case 'agentMessage':
        if (completed && item.text) host.emit({ type: 'text-full', id: item.id, text: item.text })
        return
      case 'commandExecution': {
        const command = unwrapShell(item.command)
        const failed = completed && item.exitCode !== null && item.exitCode !== 0
        host.emit({ type: 'tool', call: { callId: item.id, type: 'command', title: command, command, status: failed && status === 'done' ? 'failed' : status, output: item.aggregatedOutput ?? undefined } })
        return
      }
      case 'fileChange':
        host.emit({
          type: 'tool',
          call: {
            callId: item.id, type: 'edit', title: item.changes.map((c: any) => c.path).join(', '), status,
            paths: item.changes.map((c: any) => c.path), diffs: this.diffs(item),
          },
        })
        return
      case 'mcpToolCall':
        host.emit({ type: 'tool', call: { callId: item.id, type: 'mcp', title: `${item.server} · ${item.tool}`, status, output: item.error?.message ?? item.result?.content?.map((c: any) => c.text ?? '').join('\n') } })
        return
      case 'webSearch':
        host.emit({ type: 'tool', call: { callId: item.id, type: 'fetch', title: `Web araması ${item.query ?? ''}`, status } })
    }
  }

  private diffs(item: any) {
    return item.changes.map((c: any) => (c.kind.type === 'add' ? { path: c.path, newText: c.diff } : { path: c.path, patch: c.diff }))
  }

  private async request(method: string, p: any): Promise<unknown> {
    const { host } = this
    if (method === 'item/commandExecution/requestApproval') {
      const command = p.command ? unwrapShell(p.command) : undefined
      const network = p.networkApprovalContext ? `Ağ erişimi: ${p.networkApprovalContext.host ?? ''}` : undefined
      const retry = String(p.approvalId ?? '').startsWith('sandbox-retry') ? 'Komut sandbox içinde başarısız oldu; sandbox dışında çalıştırmak istiyor' : undefined
      const verdict = await host.ask({ type: 'command', title: command ?? p.reason ?? 'Komut', command, cwd: p.cwd ?? undefined, escalation: retry ?? network })
      return { decision: verdict.allow ? 'accept' : 'decline' }
    }
    if (method === 'item/fileChange/requestApproval') {
      const item = this.items.get(p.itemId)
      const paths: string[] = item?.changes.flatMap((c: any) => [c.path, c.kind.move_path].filter(Boolean)) ?? (p.grantRoot ? [p.grantRoot] : [])
      const verdict = await host.ask({ type: 'edit', title: paths.join(', '), paths, diffs: item ? this.diffs(item) : undefined })
      return { decision: verdict.allow ? 'accept' : 'decline' }
    }
    if (method === 'mcpServer/elicitation/request') {
      const verdict = await host.ask({ type: 'mcp', title: `${p.serverName}: ${p.message}`, internal: p.serverName === 'agentdock' })
      return { action: verdict.allow ? 'accept' : 'decline', content: verdict.allow ? {} : null, _meta: null }
    }
    if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' }
    if (method === 'item/tool/requestUserInput') {
      host.emit({ type: 'notice', level: 'info', text: 'Codex form ile soru sordu; panelde yanıt formu yok. Sorusunu sohbette yanıtlayabilirsiniz.' })
      return { answers: {} }
    }
    throw new Error(`Desteklenmeyen istek: ${method}`)
  }
}
