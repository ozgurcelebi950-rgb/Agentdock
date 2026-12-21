import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import type { FileDiff, ToolCall, ToolType } from '@shared/types'
import { JsonProcess } from './process'
import { looksLikeAuth, SessionLostError, type Adapter, type AdapterHost, type ImageInput, type PermissionAsk, type TurnResult } from './types'

/** Panelde karşılığı olmayan veya AgentDock'un kendisinin yönettiği araçlar. */
const DISABLED = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'PushNotification']

const TYPES: Record<string, ToolType> = {
  Write: 'edit', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Bash: 'command', Monitor: 'command',
  Read: 'read', Glob: 'read', Grep: 'read', LS: 'read', WebFetch: 'fetch', WebSearch: 'fetch',
}

export function describeClaudeTool(name: string, input: any): PermissionAsk {
  const type = TYPES[name] ?? (name.startsWith('mcp__') ? 'mcp' : 'other')
  const path: string | undefined = input?.file_path ?? input?.notebook_path ?? input?.path
  const diffs: FileDiff[] | undefined =
    type !== 'edit' || !path ? undefined
    : name === 'Write' ? [{ path, newText: String(input.content ?? '') }]
    : name === 'Edit' ? [{ path, oldText: String(input.old_string ?? ''), newText: String(input.new_string ?? '') }]
    : undefined
  const command = type === 'command' ? String(input?.command ?? '') : undefined
  const subject = command ?? path ?? input?.pattern ?? input?.url ?? input?.query ?? input?.description ?? ''
  const label = name.startsWith('mcp__') ? name.slice(5).replace('__', ' · ') : name
  return {
    type, command, paths: path ? [path] : undefined, diffs, internal: name.startsWith('mcp__agentdock__'),
    title: command ?? `${label}${subject ? ` ${subject}` : ''}`,
  }
}

const resultText = (content: unknown): string =>
  typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((c) => (c?.type === 'text' ? c.text : `[${c?.type}]`)).join('\n')
  : ''

export class ClaudeAdapter implements Adapter {
  private proc: JsonProcess
  private controls = new Map<string, { resolve(v: any): void; reject(e: Error): void }>()
  private streamed = new Set<string>()
  private messageId = ''
  private turn?: (result: TurnResult) => void
  private stopping = false
  private dead?: string
  private tools = new Map<string, string>()

  constructor(private host: AdapterHost) {
    this.proc = new JsonProcess((m) => this.receive(m), (message) => {
      this.dead = message
      for (const c of this.controls.values()) c.reject(this.exitError(message))
      this.controls.clear()
      const turn = this.turn
      this.turn = undefined
      turn?.({ status: this.stopping ? 'stopped' : 'failed', error: message, login: looksLikeAuth(message) })
      host.onExit(message)
    })
  }

  private exitError(message: string): Error {
    return /no conversation found/i.test(message) ? new SessionLostError(message) : new Error(message)
  }

  async start(): Promise<void> {
    const { host } = this
    const config = host.config()
    const args = [
      ...host.args, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--disallowedTools', DISABLED.join(','),
    ]
    if (config.model) args.push('--model', config.model)
    if (config.effort) args.push('--effort', config.effort)
    if (host.sessionId) args.push('--resume', host.sessionId)
    if (config.extraRoots.length) args.push('--add-dir', ...config.extraRoots)
    if (host.mcp) {
      // Belirteç `ps` çıktısında görünmesin diye dosyadan okutulur.
      const servers = { agentdock: { type: 'http', url: host.mcp.url, headers: { Authorization: `Bearer ${host.mcp.token}` } } }
      writeFileSync(host.mcp.configFile, JSON.stringify({ mcpServers: servers }), { mode: 0o600 })
      args.push('--mcp-config', host.mcp.configFile)
    }
    const env = { ...host.env }
    if (host.apiKey) env.ANTHROPIC_API_KEY = host.apiKey
    const wrapped = host.wrap(host.command, args)
    this.proc.start(wrapped.command, wrapped.args, host.cwd, env)

    const init = await this.control({
      subtype: 'initialize',
      hooks: { PreToolUse: [{ matcher: '.*', hookCallbackIds: ['dock'], timeout: 86_400 }] },
    }, 60_000)
    const models = (init?.models ?? []).map((m: any) => ({ id: m.value, name: m.displayName ?? m.value, efforts: m.supportedEffortLevels }))
    if (models.length) host.emit({ type: 'models', models, current: config.model ?? 'default', effort: config.effort })
  }

  private control(request: Record<string, unknown>, timeout = 20_000): Promise<any> {
    if (this.dead !== undefined) return Promise.reject(this.exitError(this.dead))
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.controls.delete(id)
        reject(new Error('Claude Code yanıt vermedi.'))
      }, timeout)
      this.controls.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) })
      this.proc.send({ type: 'control_request', request_id: id, request })
    })
  }

  prompt(text: string, images: ImageInput[] = []): Promise<TurnResult> {
    if (this.dead !== undefined) return Promise.reject(this.exitError(this.dead))
    this.stopping = false
    const content = images.length
      ? [...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data.toString('base64') } })), { type: 'text', text }]
      : text
    return new Promise((resolve) => {
      this.turn = resolve
      this.proc.send({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null })
    })
  }

  interrupt(): void {
    this.stopping = true
    this.control({ subtype: 'interrupt' }, 5000).catch(() => this.proc.kill())
  }

  dispose(): void {
    this.stopping = true
    this.proc.kill()
  }

  private receive(m: any): void {
    const { host } = this
    switch (m.type) {
      case 'control_response': {
        const waiter = this.controls.get(m.response?.request_id)
        this.controls.delete(m.response?.request_id)
        if (m.response?.subtype === 'error') waiter?.reject(new Error(m.response.error))
        else waiter?.resolve(m.response?.response)
        return
      }
      case 'control_request':
        void this.answer(m)
        return
      case 'rate_limit_event':
        host.emit({ type: 'limits', data: m.rate_limit_info })
        return
      case 'system':
        if (m.subtype === 'init') host.emit({ type: 'session', sessionId: m.session_id })
        return
      case 'stream_event':
        if (!m.parent_tool_use_id) this.stream(m.event)
        return
      case 'assistant':
        for (const [i, block] of (m.message?.content ?? []).entries()) {
          if (block.type === 'tool_use') this.tool(block)
          else if (block.type === 'text' && !m.parent_tool_use_id && !this.streamed.has(m.message.id)) {
            host.emit({ type: 'text-full', id: `${m.message.id}:${m.uuid ?? i}`, text: block.text })
          }
        }
        return
      case 'user':
        if (!Array.isArray(m.message?.content)) return
        for (const block of m.message.content) {
          if (block.type !== 'tool_result' || !this.tools.has(block.tool_use_id)) continue
          host.emit({ type: 'tool', call: { callId: block.tool_use_id, status: block.is_error ? 'failed' : 'done', output: resultText(block.content) } })
        }
        return
      case 'result': {
        const usage = Object.values(m.modelUsage ?? {}) as any[]
        host.emit({ type: 'usage', costUsd: m.total_cost_usd, size: usage[0]?.contextWindow })
        const turn = this.turn
        this.turn = undefined
        this.streamed.clear()
        const error = m.is_error ? String(m.result || m.errors?.join('\n') || m.subtype) : undefined
        if (this.stopping) turn?.({ status: 'stopped' })
        else if (error) turn?.({ status: 'failed', error, login: looksLikeAuth(error) })
        else turn?.({ status: 'completed' })
      }
    }
  }

  private stream(event: any): void {
    if (event.type === 'message_start') this.messageId = event.message.id
    if (event.type !== 'content_block_delta') return
    const id = `${this.messageId}:${event.index}`
    if (event.delta.type === 'text_delta') {
      this.streamed.add(this.messageId)
      this.host.emit({ type: 'text', id, delta: event.delta.text })
    } else if (event.delta.type === 'thinking_delta' && event.delta.thinking) {
      this.host.emit({ type: 'thought', id, delta: event.delta.thinking })
    }
  }

  private tool(block: any): void {
    this.tools.set(block.id, block.name)
    if (block.name === 'TodoWrite' && Array.isArray(block.input?.todos)) {
      this.host.emit({ type: 'plan', entries: block.input.todos.map((t: any) => ({ text: t.content, status: t.status })) })
      return
    }
    const info = describeClaudeTool(block.name, block.input)
    const call: ToolCall = { callId: block.id, type: info.type, title: info.title, command: info.command, paths: info.paths, diffs: info.diffs, status: 'running' }
    this.host.emit({ type: 'tool', call })
  }

  /**
   * PreToolUse kancası her araçta çalışır; kullanıcının Claude ayarlarındaki izin kuralları
   * AgentDock politikasını atlayamaz.
   */
  private async answer(m: any): Promise<void> {
    const respond = (response: unknown): void =>
      this.proc.send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } })
    const { request } = m
    if (request.subtype === 'hook_callback') {
      const { tool_name: name, tool_input: input } = request.input ?? {}
      const verdict = await this.host.ask(describeClaudeTool(name, input))
      respond({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: verdict.allow ? 'allow' : 'deny',
          permissionDecisionReason: verdict.allow ? 'AgentDock' : verdict.reason,
        },
      })
      if (!verdict.allow) this.host.emit({ type: 'tool', call: { callId: request.tool_use_id, status: 'declined', output: verdict.reason } })
    } else if (request.subtype === 'can_use_tool') {
      const reason = [request.decision_reason, request.blocked_path].filter(Boolean).join(' · ')
      const verdict = await this.host.ask({ ...describeClaudeTool(request.tool_name, request.input), escalation: reason || 'Claude Code ayrıca onay istiyor' })
      respond(verdict.allow ? { behavior: 'allow', updatedInput: request.input } : { behavior: 'deny', message: verdict.reason })
    } else {
      this.proc.send({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'Desteklenmiyor' } })
    }
  }
}
