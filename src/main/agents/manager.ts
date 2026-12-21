import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import type { DockEvent } from '@shared/api'
import type {
  Agent, AgentChange, AgentConfig, AgentRuntime, AgentStatus, Chat, ChatItem, ItemBody, LockState, PermissionAnswer, PermissionRequest, Settings, ToolCall,
} from '@shared/types'
import type { Attachments } from '../attachments'
import type { ConflictTracker } from '../conflicts'
import type { Db } from '../db'
import { childEnv } from '../env'
import { commandWrites, overlaps, scopesFor, type FolderLocks, type Scope } from '../locks'
import { isInside, realPath, resolveIn } from '../paths'
import { decide, isReadOnlyCommand } from '../policy'
import { wrap } from '../seatbelt'
import { isImage } from '@shared/images'
import { MAX_SHARED } from '../shared'
import type { Snapshots } from '../snapshots'
import { AcpAdapter } from './acp'
import { ClaudeAdapter } from './claude'
import { CodexAdapter } from './codex'
import { findBinary, spec, type Providers } from './detect'
import { OneshotAdapter } from './oneshot'
import { AuthError, SessionLostError, type Adapter, type AdapterEvent, type AdapterHost, type PermissionAsk, type TurnResult, type Verdict } from './types'

export interface Prompt {
  text: string
  /** Sohbete eklenen dosyaların adları. */
  files?: string[]
  /** Başka bir ajandan gelen mesajın kimliği. */
  messageId?: string
  from?: string
}

interface Turn {
  id: string
  chatId: string
  cwd: string
  prompt: Prompt
  items: Map<string, ChatItem>
  /** Ajanın aracının tamamladığını bildirdiği dosyalar. */
  reported: Set<string>
  /** Aracın yazmaya başladığı dosyalar. */
  claimed: Set<string>
  /** Salt okuma olmayan komutlar; kabukla yazılan dosyanın sahibini bulmaya yarar. */
  commands: string[]
  userEdits: Set<string>
  overlaps: Set<Turn>
  startedAt: number
  /** İzin verilen yazmaların kilit alanları. */
  used: Scope[]
  /** Başka ajan değiştirdiği için bir kez geri çevrilen yollar. true: henüz yeniden yazılmadı. */
  refreshed: Map<string, boolean>
  startTree?: string
  stop: boolean
  lastText: string
}

interface Live {
  state: AgentRuntime
  queue: Prompt[]
  adapter?: Adapter
  opening?: Promise<Adapter>
  turn?: Turn
  stale: boolean
  pending: Map<string, { request: PermissionRequest; key: string; resolve(v: Verdict): void }>
  allowed: Set<string>
  idle?: NodeJS.Timeout
  dirty: Map<string, ChatItem>
  unsaved: Map<string, ChatItem>
}

export interface ManagerDeps {
  db: Db
  dataDir: string
  emit(event: DockEvent): void
  settings(): Settings
  providers: Providers
  secret(provider: string): string | undefined
  snapshots: Snapshots
  conflicts: ConflictTracker
  locks: FolderLocks
  locksEnabled(projectId: string): boolean
  projectPath(id: string): string
  sharedPath(projectId: string): string
  attachments: Attachments
  mcp(agentId: string): { url: string; token: string } | null
  /** Ajanın gelen kutusundaki okunmamış mesajları istem önekine çevirir. */
  inbox(agentId: string): { text: string; count: number } | null
  onTurnStart(agentId: string, prompt: Prompt): void
  onTurnEnd(agentId: string, prompt: Prompt, status: TurnResult['status'], lastText: string): void
  onLimits(agentId: string, data: unknown): void
}

/** Komutlardan biri bu dosyanın adını tam bir sözcük olarak anıyor mu? */
function mentions(commands: string[], path: string): boolean {
  const name = basename(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|[\\s'"/=>])${name}(?:$|[\\s'";|&)])`)
  return commands.some((c) => re.test(c.normalize('NFC')))
}

const MAX_OUTPUT = 60_000
const clip = (text: string): string => (text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (${text.length - MAX_OUTPUT} karakter kısaltıldı)` : text)

/** Mesajın tek satırlık özeti: metin, yoksa eklenen dosyaların adları. */
const label = (p: Prompt): string => p.text.trim() || (p.files ?? []).join(', ')

export class AgentManager {
  private lives = new Map<string, Live>()
  /** Mutlak yol -> onu en son yazan ajan. */
  private writes = new Map<string, { agentId: string; at: number }>()
  private closed = false
  private flushTimer: NodeJS.Timeout
  private saveTimer: NodeJS.Timeout

  constructor(private deps: ManagerDeps) {
    // Yarım kalan turlar: uygulama kapanırken çalışan ajanlar.
    deps.db.run("UPDATE turns SET status = 'stopped', ended_at = started_at WHERE ended_at IS NULL")
    this.flushTimer = setInterval(() => this.flush(), 50)
    this.saveTimer = setInterval(() => this.save(), 1500)
    this.flushTimer.unref?.()
    this.saveTimer.unref?.()
  }

  // ---- kayıtlar

  private toAgent = (r: any): Agent => ({
    id: r.id, projectId: r.project_id, name: r.name, provider: r.provider, flag: r.flag, config: JSON.parse(r.config), chatId: r.chat_id, createdAt: r.created_at,
  })

  get(id: string): Agent {
    const row = this.deps.db.get('SELECT * FROM agents WHERE id = ?', id)
    if (!row) throw new Error('Ajan bulunamadı.')
    return this.toAgent(row)
  }

  list(projectId: string): Agent[] {
    return this.deps.db.all('SELECT * FROM agents WHERE project_id = ? ORDER BY created_at', projectId).map(this.toAgent)
  }

  cwd(agent: Agent): string {
    return realPath(agent.config.worktree?.path ?? this.deps.projectPath(agent.projectId))
  }

  runtime(id: string): AgentRuntime {
    return this.live(id).state
  }

  permissions(projectId: string): PermissionRequest[] {
    return this.list(projectId).flatMap((a) => [...(this.lives.get(a.id)?.pending.values() ?? [])].map((p) => p.request))
  }

  isBusy(id: string): boolean {
    return Boolean(this.lives.get(id)?.turn)
  }

  create(input: { projectId: string; name: string; provider: Agent['provider']; config: AgentConfig }): Agent {
    const id = randomUUID()
    const used = this.list(input.projectId).map((a) => a.flag)
    let flag = 0
    while (used.includes(flag)) flag++
    const chatId = randomUUID()
    const now = Date.now()
    this.deps.db.insert('agents', { id, project_id: input.projectId, name: input.name, provider: input.provider, flag, config: JSON.stringify(input.config), chat_id: chatId, created_at: now })
    this.deps.db.insert('chats', { id: chatId, agent_id: id, title: 'Yeni sohbet', created_at: now, updated_at: now })
    const agent = this.get(id)
    this.deps.emit({ type: 'agent', agent })
    return agent
  }

  update(id: string, patch: { name?: string; config?: Partial<AgentConfig> }): Agent {
    const agent = this.get(id)
    const config = { ...agent.config, ...patch.config }
    this.deps.db.update('agents', id, { name: patch.name ?? agent.name, config: JSON.stringify(config) })
    const changed = Object.keys(patch.config ?? {}).filter((k) => JSON.stringify((agent.config as any)[k]) !== JSON.stringify((config as any)[k]))
    // Mod her istekte yeniden okunur; diğer ayarlar sürecin yeniden açılmasını ister.
    if (changed.some((k) => k !== 'mode')) this.restart(id)
    const live = this.live(id)
    if (patch.config && 'model' in patch.config) live.state.currentModel = config.model
    if (patch.config && 'effort' in patch.config) live.state.currentEffort = config.effort
    this.pushState(live)
    const next = this.get(id)
    this.deps.emit({ type: 'agent', agent: next })
    return next
  }

  /** Süreci kapatır; sonraki mesajda aynı oturumla yeniden açılır. */
  restart(id: string): void {
    const live = this.live(id)
    if (live.turn || live.opening) live.stale = true
    else this.closeAdapter(live)
  }

  async remove(id: string): Promise<void> {
    await this.stop(id)
    const live = this.lives.get(id)
    if (live) {
      clearTimeout(live.idle)
      this.closeAdapter(live)
      this.lives.delete(id)
    }
    this.deps.conflicts.clearAgent(id)
    this.deps.locks.cancel(id)
    this.deps.locks.release(id)
    this.deps.db.run('DELETE FROM agents WHERE id = ?', id)
    await this.deps.attachments.remove(id)
  }

  // ---- sohbetler

  chats(agentId: string): Chat[] {
    return this.deps.db.all('SELECT * FROM chats WHERE agent_id = ? ORDER BY updated_at DESC', agentId)
      .map((r) => ({ id: r.id, agentId: r.agent_id, title: r.title, sessionId: r.session_id ?? undefined, createdAt: r.created_at, updatedAt: r.updated_at }))
  }

  items(agentId: string): ChatItem[] {
    const { chatId } = this.get(agentId)
    const items = new Map<string, ChatItem>(
      this.deps.db.all('SELECT * FROM items WHERE chat_id = ? ORDER BY rowid', chatId)
        .map((r) => [r.id, { id: r.id, chatId: r.chat_id, turnId: r.turn_id, createdAt: r.created_at, ...JSON.parse(r.body) }]),
    )
    for (const item of this.lives.get(agentId)?.unsaved.values() ?? []) if (item.chatId === chatId) items.set(item.id, item)
    return [...items.values()]
  }

  private idleOnly(id: string): void {
    if (this.isBusy(id)) throw new Error('Ajan çalışırken sohbet değiştirilemez. Önce durdurun.')
  }

  newChat(id: string): Agent {
    this.idleOnly(id)
    const now = Date.now()
    const chatId = randomUUID()
    this.deps.db.insert('chats', { id: chatId, agent_id: id, title: 'Yeni sohbet', created_at: now, updated_at: now })
    return this.selectChat(id, chatId)
  }

  selectChat(id: string, chatId: string): Agent {
    this.idleOnly(id)
    if (!this.deps.db.get('SELECT 1 FROM chats WHERE id = ? AND agent_id = ?', chatId, id)) throw new Error('Sohbet bulunamadı.')
    this.save()
    this.deps.db.update('agents', id, { chat_id: chatId })
    const live = this.live(id)
    this.closeAdapter(live)
    live.allowed.clear()
    live.state = { ...live.state, status: 'idle', usage: undefined, error: undefined }
    this.pushState(live)
    const agent = this.get(id)
    this.deps.emit({ type: 'agent', agent })
    return agent
  }

  deleteChat(id: string, chatId: string): Agent {
    this.idleOnly(id)
    this.save()
    const files = this.deps.db.all('SELECT body FROM items WHERE chat_id = (SELECT id FROM chats WHERE id = ? AND agent_id = ?)', chatId, id).flatMap((r) => (JSON.parse(r.body) as ItemBody & { files?: string[] }).files ?? [])
    this.deps.db.run('DELETE FROM chats WHERE id = ? AND agent_id = ?', chatId, id)
    void this.deps.attachments.remove(id, files).catch(() => {})
    const agent = this.get(id)
    if (agent.chatId !== chatId) return agent
    const next = this.chats(id)[0]
    return next ? this.selectChat(id, next.id) : this.newChat(id)
  }

  // ---- çalışma

  private live(id: string): Live {
    let live = this.lives.get(id)
    if (!live) {
      const agent = this.get(id)
      live = {
        state: { agentId: id, status: 'idle', models: [], efforts: [], queued: [], currentModel: agent.config.model, currentEffort: agent.config.effort },
        queue: [], stale: false, pending: new Map(), allowed: new Set(), dirty: new Map(), unsaved: new Map(),
      }
      this.lives.set(id, live)
    }
    return live
  }

  private pushState(live: Live, patch: Partial<AgentRuntime> = {}): void {
    live.state = { ...live.state, ...patch, queued: live.queue.map(label) }
    this.deps.emit({ type: 'runtime', runtime: live.state })
  }

  prompt(id: string, prompt: Prompt): void {
    const live = this.live(id)
    live.queue.push(prompt)
    this.pushState(live)
    void this.pump(id)
  }

  unqueue(id: string, index: number): void {
    const live = this.live(id)
    if (live.queue[index]?.messageId) throw new Error('Ajan mesajı kuyruktan bu yolla çıkarılamaz.')
    live.queue.splice(index, 1)
    this.pushState(live)
  }

  async connect(id: string): Promise<void> {
    const live = this.live(id)
    if (live.adapter || live.opening) return
    await this.open(id, live)
    this.armIdle(live)
  }

  async stop(id: string): Promise<void> {
    const live = this.lives.get(id)
    if (!live?.turn) return
    live.queue = live.queue.filter((q) => q.messageId)
    live.turn.stop = true
    this.deps.locks.cancel(id)
    this.denyAll(live, 'Kullanıcı turu durdurdu.')
    live.adapter?.interrupt()
    this.pushState(live)
    // CLI durdurma isteğine uymazsa süreç kapatılır.
    const { turn, adapter } = live
    setTimeout(() => {
      if (live.turn === turn) adapter?.dispose()
    }, 6000).unref()
  }

  private async pump(id: string): Promise<void> {
    const live = this.live(id)
    if (live.turn || !live.queue.length) return
    const prompt = live.queue.shift()!
    try {
      await this.runTurn(id, live, prompt)
    } catch (error) {
      // Kapanışta veritabanı kapandıktan sonra biten tur.
      if (!this.closed) throw error
    } finally {
      live.turn = undefined
      this.deps.locks.release(id)
      if (!this.closed && this.lives.get(id) === live) {
        this.armIdle(live)
        void this.pump(id)
      }
    }
  }

  private async runTurn(id: string, live: Live, prompt: Prompt): Promise<void> {
    const { db, snapshots, conflicts } = this.deps
    const agent = this.get(id)
    const turn: Turn = {
      id: randomUUID(), chatId: agent.chatId, cwd: this.cwd(agent), prompt, items: new Map(), reported: new Set(), claimed: new Set(), commands: [], userEdits: new Set(), overlaps: new Set(), startedAt: Date.now(), used: [], refreshed: new Map(), stop: false, lastText: '',
    }
    live.turn = turn
    clearTimeout(live.idle)
    for (const other of this.lives.values()) {
      if (other.turn && other.turn !== turn && other.turn.cwd === turn.cwd) {
        other.turn.overlaps.add(turn)
        turn.overlaps.add(other.turn)
      }
    }
    this.deps.onTurnStart(id, prompt)
    db.insert('turns', { id: turn.id, agent_id: id, chat_id: turn.chatId, cwd: turn.cwd, status: 'running', started_at: Date.now() })
    db.run("UPDATE chats SET updated_at = ?, title = CASE WHEN title = 'Yeni sohbet' THEN ? ELSE title END WHERE id = ?", Date.now(), label(prompt).split('\n')[0].slice(0, 70), turn.chatId)
    this.put(live, turn, 'user', { kind: 'user', text: prompt.text, from: prompt.from, files: prompt.files?.length ? prompt.files : undefined })
    this.pushState(live, { status: live.adapter ? 'running' : 'starting', error: undefined, turnStartedAt: Date.now() })

    let result: TurnResult
    try {
      if (!existsSync(turn.cwd)) throw new Error(`Çalışma klasörü bulunamadı: ${turn.cwd}`)
      turn.startTree = await snapshots.take(turn.cwd).catch((error: Error) => {
        this.notice(live, turn, 'warn', `Değişiklik takibi bu tur için kapalı: ${error.message}`)
        return undefined
      })
      result = await this.converse(id, live, turn)
    } catch (error) {
      result = turn.stop ? { status: 'stopped' } : { status: 'failed', error: (error as Error).message, login: error instanceof AuthError }
    }
    if (turn.stop) result = { status: 'stopped' }

    this.deps.locks.cancel(id)
    this.denyAll(live, 'Tur sona erdi.')
    for (const item of turn.items.values()) {
      if (item.kind === 'tool' && (item.tool.status === 'running' || item.tool.status === 'pending')) {
        this.touchItem(live, { ...item, tool: { ...item.tool, status: result.status === 'completed' ? 'done' : 'failed' } }, turn)
      }
    }
    if (result.status === 'failed') {
      this.put(live, turn, 'error', { kind: 'notice', level: 'error', text: result.error || 'Bilinmeyen hata.', login: result.login })
    } else if (result.status === 'stopped') this.notice(live, turn, 'info', 'Durduruldu.')

    await this.recordChanges(id, turn).catch((error: Error) => this.notice(live, turn, 'warn', `Değişiklikler kaydedilemedi: ${error.message}`))
    conflicts.endTurn(id)
    this.deps.locks.release(id)
    this.emitConflicts(agent.projectId)
    if (this.lives.get(id) !== live) return
    db.update('turns', turn.id, { status: result.status, ended_at: Date.now() })
    this.flush()
    this.save()
    if (live.stale) this.closeAdapter(live)
    this.pushState(live, {
      status: result.status === 'completed' ? 'done' : result.status === 'failed' ? 'error' : 'idle', error: result.error, turnStartedAt: undefined,
    })
    // Bazı CLI'lar ret gerekçesini modele iletmez; geri çevrilen iş yeni bir mesajla tamamlanır.
    const redo = [...turn.refreshed].filter(([path, open]) => open && this.writes.get(path.normalize('NFC').toLowerCase())?.agentId !== id).map(([path]) => relative(turn.cwd, path))
    if (redo.length && result.status === 'completed') {
      live.queue.unshift({ from: 'AgentDock', text: `Siz sıra beklerken başka bir ajan şu dosyaları değiştirdi: ${redo.join(', ')}. Eski içeriğe göre hazırladığınız değişiklik bu yüzden uygulanmadı. Kullanıcı reddetmedi. Dosyaları yeniden okuyun, diğer ajanın yaptığını koruyarak önceki görevi tamamlayın.` })
      this.pushState(live)
    }
    this.deps.onTurnEnd(id, prompt, result.status, turn.lastText)
  }

  private async converse(id: string, live: Live, turn: Turn): Promise<TurnResult> {
    const inbox = this.deps.inbox(id)
    if (inbox) this.notice(live, turn, 'info', `Gelen kutusundaki ${inbox.count} mesaj bu isteğe eklendi.`)
    const files = await Promise.all((turn.prompt.files ?? []).map((name) => this.deps.attachments.load(id, name)))
    const images = files.flatMap((f) => f.image ?? [])
    const attached = files.map((f) => `[Attached ${f.image ? 'image' : 'file'} "${f.name}", path: ${f.path}]`).join('\n')
    const text = [inbox?.text, turn.prompt.text, attached].filter(Boolean).join('\n\n')
    for (let attempt = 0; ; attempt++) {
      const adapter = live.adapter ?? (await this.open(id, live))
      if (turn.stop) return { status: 'stopped' }
      this.pushState(live, { status: 'running' })
      try {
        const result = await adapter.prompt(text, images)
        if (result.status === 'failed' && attempt === 0 && /no conversation found/i.test(result.error ?? '')) throw new SessionLostError(result.error)
        return result
      } catch (error) {
        if (!(error instanceof SessionLostError) || attempt > 0) throw error
        this.deps.db.update('chats', turn.chatId, { session_id: null })
        this.closeAdapter(live)
        this.notice(live, turn, 'warn', 'CLI önceki oturumu bulamadı; yeni oturum açıldı. Ajan eski mesajları hatırlamaz.')
      }
    }
  }

  private open(id: string, live: Live): Promise<Adapter> {
    live.opening ??= this.build(id, live).finally(() => (live.opening = undefined))
    return live.opening
  }

  private async build(id: string, live: Live): Promise<Adapter> {
    const { deps } = this
    const agent = this.get(id)
    const { config, provider } = agent
    const s = spec(provider)
    const command = provider === 'custom' ? await findBinary(config.custom?.command ?? '') : await deps.providers.binary(provider)
    if (!command) throw new Error(provider === 'custom' ? `Komut bulunamadı: ${config.custom?.command ?? ''}` : `${s!.name} kurulu değil. Kurulum: ${s!.install}`)
    const apiKey = config.useApiKey ? deps.secret(provider) : undefined
    if (config.useApiKey && !apiKey) throw new Error('API anahtarı seçili ama kayıtlı değil. Ayarlar bölümünden ekleyin.')

    const cwd = this.cwd(agent)
    const shared = deps.sharedPath(agent.projectId)
    const roots = [cwd, shared, deps.attachments.path(id), ...config.extraRoots.map((p) => resolveIn(cwd, p))]
    if (config.worktree) roots.push(join(realPath(deps.projectPath(agent.projectId)), '.git'))
    const denied = this.denied(agent)
    const extra: Record<string, string> = {}
    // OpenCode varsayılan olarak hiçbir şey sormaz; soruları AgentDock'a yönlendirir.
    if (provider === 'opencode') extra.OPENCODE_CONFIG_CONTENT = JSON.stringify({ permission: { edit: 'ask', bash: 'ask', webfetch: 'ask', external_directory: 'ask' } })

    let adapter: Adapter
    const current = (): boolean => live.adapter === adapter || live.adapter === undefined
    const host: AdapterHost = {
      cwd, command, denied, apiKey,
      args: provider === 'custom' ? config.custom!.args : s!.args,
      env: await childEnv(extra),
      config: () => this.get(id).config,
      wrap: (c, a) => (config.sandbox ? wrap(c, a, roots, denied) : { command: c, args: a }),
      sessionId: deps.db.get('SELECT session_id FROM chats WHERE id = ?', agent.chatId)?.session_id ?? undefined,
      mcp: (() => {
        const mcp = deps.mcp(id)
        return mcp && { ...mcp, configFile: join(deps.dataDir, `mcp-${id}.json`) }
      })(),
      emit: (event) => current() && this.onEvent(id, live, agent.chatId, event),
      ask: (request) => this.ask(id, live, request),
      onExit: () => {
        if (live.adapter === adapter) live.adapter = undefined
      },
    }
    adapter = provider === 'claude' ? new ClaudeAdapter(host)
      : provider === 'codex' ? new CodexAdapter(host)
      : provider === 'custom' && config.custom!.protocol === 'oneshot' ? new OneshotAdapter(host)
      : new AcpAdapter(host, { apiKeyEnv: s?.apiKeyEnv })
    try {
      await adapter.start()
    } catch (error) {
      adapter.dispose()
      throw error
    }
    if (this.lives.get(id) !== live) {
      adapter.dispose()
      throw new Error('Ajan kaldırıldı.')
    }
    live.stale = false
    live.adapter = adapter
    return adapter
  }

  private denied(agent: Agent): string[] {
    const cwd = this.cwd(agent)
    return [...this.deps.settings().deniedPaths, ...agent.config.deniedPaths].map((p) => resolveIn(cwd, p))
  }

  /** Ortak klasöre kopyalanacak dosyayı denetler: ana süreç sandbox dışında okur, ajanın sınırları burada uygulanır. */
  shareSource(id: string, path: string): string {
    const agent = this.get(id)
    const cwd = this.cwd(agent)
    const full = resolveIn(cwd, path)
    if (this.denied(agent).some((d) => isInside(full, d))) throw new Error('Bu yol yasaklı.')
    const roots = [cwd, this.deps.sharedPath(agent.projectId), this.deps.attachments.path(id), ...agent.config.extraRoots.map((p) => resolveIn(cwd, p)), realPath(tmpdir()), realPath('/tmp')]
    // CLI'lar ürettikleri görseli kendi klasörlerine yazar; oradan yalnızca görsel alınır, giriş bilgisi alınamaz.
    const generated = isImage(full) && ['.gemini', '.codex', '.claude'].some((d) => isInside(full, realPath(join(homedir(), d))))
    if (!generated && !roots.some((r) => isInside(full, r))) throw new Error('Yalnızca proje klasöründeki, geçici klasördeki veya CLI\'ın ürettiği görsel dosyalar paylaşılabilir. Dosyayı önce projeye kopyalayın.')
    const info = statSync(full, { throwIfNoEntry: false })
    if (!info?.isFile()) throw new Error(`Dosya bulunamadı: ${path}`)
    if (info.size > MAX_SHARED) throw new Error('Dosya 50 MB sınırını aşıyor.')
    return full
  }

  /** Paylaşılan dosya sohbette de görünür. */
  noteShared(id: string, name: string): void {
    const live = this.lives.get(id)
    if (live?.turn) this.put(live, live.turn, randomUUID(), { kind: 'shared', name })
  }

  private closeAdapter(live: Live): void {
    live.stale = false
    const { adapter } = live
    live.adapter = undefined
    adapter?.dispose()
  }

  private armIdle(live: Live): void {
    clearTimeout(live.idle)
    const minutes = this.deps.settings().idleMinutes
    if (!minutes) return
    live.idle = setTimeout(() => {
      if (!live.turn && !live.opening) this.closeAdapter(live)
    }, minutes * 60_000)
    live.idle.unref?.()
  }

  // ---- akış

  private onEvent(id: string, live: Live, chatId: string, event: AdapterEvent): void {
    if (event.type === 'session') {
      this.deps.db.update('chats', chatId, { session_id: event.sessionId })
      return
    }
    if (event.type === 'models') {
      this.pushState(live, { models: event.models, efforts: event.efforts ?? [], currentModel: event.current, currentEffort: event.effort })
      return
    }
    if (event.type === 'limits') {
      this.deps.onLimits(id, event.data)
      return
    }
    if (event.type === 'usage') {
      const { type: _type, ...usage } = event
      const known = Object.fromEntries(Object.entries(usage).filter(([, v]) => v !== undefined))
      this.pushState(live, { usage: { ...live.state.usage, ...known } })
      return
    }
    const { turn } = live
    if (!turn) return
    switch (event.type) {
      case 'text':
      case 'thought': {
        const key = `${event.type}:${event.id}`
        const old = turn.items.get(key)
        const text = (old && 'text' in old ? old.text : '') + event.delta
        this.put(live, turn, key, { kind: event.type === 'text' ? 'assistant' : 'thought', text })
        if (event.type === 'text') turn.lastText = text
        return
      }
      case 'text-full':
        this.put(live, turn, `text:${event.id}`, { kind: 'assistant', text: event.text })
        turn.lastText = event.text
        return
      case 'plan':
        this.put(live, turn, 'plan', { kind: 'plan', entries: event.entries })
        return
      case 'notice':
        this.notice(live, turn, event.level, event.text)
        return
      case 'tool': {
        const key = `tool:${event.call.callId}`
        const old = turn.items.get(key)
        const base: ToolCall = old?.kind === 'tool' ? old.tool : { callId: event.call.callId, type: 'other', title: 'Araç', status: 'running' }
        const tool = { ...base, ...Object.fromEntries(Object.entries(event.call).filter(([, v]) => v !== undefined)) } as ToolCall
        // Reddedilen aracın CLI'dan gelen hata sonucu ret durumunu ezmesin.
        if (base.status === 'declined') tool.status = 'declined'
        if (tool.output) tool.output = clip(tool.output)
        tool.diffs = tool.diffs?.map((d) => ({ ...d, oldText: d.oldText && clip(d.oldText), newText: d.newText && clip(d.newText), patch: d.patch && clip(d.patch) }))
        this.put(live, turn, key, { kind: 'tool', tool })
        if (tool.type === 'command' && tool.command && !turn.commands.includes(tool.command) && !isReadOnlyCommand(tool.command)) turn.commands.push(tool.command)
        if (tool.type === 'edit' && (tool.status === 'done' || tool.status === 'running')) this.touch(id, turn, tool.paths ?? [], tool.status === 'done')
      }
    }
  }

  private touch(id: string, turn: Turn, paths: string[], report: boolean): void {
    let any = false
    for (const path of paths) {
      const full = resolveIn(turn.cwd, path)
      if (!isInside(full, turn.cwd)) continue
      const rel = relative(turn.cwd, full).normalize('NFC')
      turn.claimed.add(rel)
      if (report) turn.reported.add(rel)
      this.deps.conflicts.touch(id, turn.cwd, rel)
      if (report) this.wrote(id, full)
      any = true
    }
    if (any && this.deps.locksEnabled(this.get(id).projectId)) this.deps.locks.note(id, scopesFor(turn.cwd, paths))
    if (any) this.emitConflicts(this.get(id).projectId)
  }

  emitConflicts(projectId: string): void {
    this.deps.emit({ type: 'conflicts', projectId, conflicts: this.deps.conflicts.list(this.list(projectId).map((a) => a.id)) })
  }

  private notice(live: Live, turn: Turn, level: 'info' | 'warn' | 'error', text: string): void {
    this.put(live, turn, randomUUID(), { kind: 'notice', level, text })
  }

  private put(live: Live, turn: Turn, key: string, body: ItemBody): void {
    const old = turn.items.get(key)
    const item = { id: old?.id ?? randomUUID(), chatId: turn.chatId, turnId: turn.id, createdAt: old?.createdAt ?? Date.now(), ...body } as ChatItem
    turn.items.set(key, item)
    live.dirty.set(item.id, item)
    live.unsaved.set(item.id, item)
  }

  private touchItem(live: Live, item: ChatItem, turn: Turn): void {
    for (const [key, value] of turn.items) if (value.id === item.id) turn.items.set(key, item)
    live.dirty.set(item.id, item)
    live.unsaved.set(item.id, item)
  }

  private flush(): void {
    for (const [agentId, live] of this.lives) {
      if (!live.dirty.size) continue
      const items = [...live.dirty.values()]
      live.dirty.clear()
      this.deps.emit({ type: 'items', agentId, chatId: items[0].chatId, items })
    }
  }

  private save(): void {
    for (const live of this.lives.values()) {
      for (const item of live.unsaved.values()) {
        const { id, chatId, turnId, createdAt, ...body } = item
        this.deps.db.run(
          `INSERT INTO items (id, chat_id, turn_id, created_at, body) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM chats WHERE id = ?)
           ON CONFLICT(id) DO UPDATE SET body = excluded.body`, id, chatId, turnId, createdAt, JSON.stringify(body), chatId)
      }
      live.unsaved.clear()
    }
  }

  // ---- izinler

  private ruleKey(request: PermissionAsk): string {
    return request.type === 'command' ? `command:${request.command}` : request.type === 'mcp' || request.type === 'other' ? `${request.type}:${request.title}` : request.type
  }

  private wrote(agentId: string, path: string): void {
    this.writes.set(path.normalize('NFC').toLowerCase(), { agentId, at: Date.now() })
  }

  private activity(live: Live, id: string): AgentStatus {
    return live.pending.size ? 'waiting' : this.deps.locks.waiting(id).length ? 'blocked' : 'running'
  }

  lockState(projectId: string): LockState {
    const { locks } = this.deps
    const agents = this.list(projectId)
    const show = (agent: Agent, s: Scope): string => relative(this.cwd(agent), s.path) || '.'
    return {
      held: agents.flatMap((a) => locks.of(a.id).map((s) => ({ agentId: a.id, path: show(a, s), dir: s.dir }))),
      waits: agents.flatMap((a) => locks.waiting(a.id).map((w) => ({
        id: w.id, agentId: a.id, paths: w.scopes.map((s) => show(a, s)), blockers: locks.blockersOf(w), deadlock: locks.deadlocked(w), since: w.since,
      }))),
    }
  }

  /** Bekleyen ajanın durumu ve ekrandaki kilit listesi güncellenir. */
  locksChanged(): void {
    if (this.closed) return
    const projects = new Set<string>()
    for (const [id, live] of this.lives) {
      const row = this.deps.db.get('SELECT project_id FROM agents WHERE id = ?', id)
      if (row) projects.add(row.project_id)
      if (!live.turn || live.turn.stop || !['running', 'blocked'].includes(live.state.status)) continue
      const status = this.activity(live, id)
      if (status !== live.state.status) this.pushState(live, { status })
    }
    for (const projectId of projects) this.deps.emit({ type: 'locks', projectId, locks: this.lockState(projectId) })
  }

  /** Tur başladıktan sonra başka bir ajanın yazdığı dosyalar; her dosya bir turda bir kez geri çevrilir. */
  private staleFiles(id: string, turn: Turn, paths: string[]): string[] {
    return paths.filter((path) => {
      const last = this.writes.get(path.normalize('NFC').toLowerCase())
      return last && last.agentId !== id && last.at >= turn.startedAt && !turn.refreshed.has(path)
    })
  }

  private async ask(id: string, live: Live, request: PermissionAsk): Promise<Verdict> {
    const { locks, conflicts, db } = this.deps
    const agent = this.get(id)
    const cwd = this.cwd(agent)
    const { turn } = live
    const locking = Boolean(turn) && !request.internal && this.deps.locksEnabled(agent.projectId)
    const writes = request.type === 'command' && request.command ? commandWrites(request.command, request.cwd ? resolveIn(cwd, request.cwd) : cwd) : undefined
    const targets = request.type === 'edit' ? (request.paths ?? []).map((p) => resolveIn(cwd, p)) : writes?.paths ?? []
    let forced = false
    // Beklerken mod veya ayar değişebilir; karar her seferinde güncel ayarla verilir.
    const judge = () => {
      const now = this.get(id)
      return decide(request, {
        mode: now.config.mode, cwd, roots: [cwd, this.deps.sharedPath(agent.projectId), this.deps.attachments.path(id), ...now.config.extraRoots], denied: this.denied(now),
        editedBy: (path) => {
          if (forced || !isInside(path, cwd)) return undefined
          const other = conflicts.liveEditor(id, cwd, relative(cwd, path).normalize('NFC'))
          return other && this.get(other).name
        },
      })
    }
    const subject = request.command ?? (request.paths?.join(', ') || request.title)
    const log = (verdict: 'allow' | 'deny', by: 'policy' | 'user', reason: string): void =>
      db.insert('permission_log', { agent_id: id, at: Date.now(), type: request.type, subject: subject.slice(0, 2000), decision: verdict, by, reason })
    const stopped: Verdict = { allow: false, reason: 'Kullanıcı turu durdurdu.' }
    if (turn?.stop) return stopped

    let decision = judge()
    const scopes = locking && decision.verdict !== 'deny' ? scopesFor(cwd, targets) : []
    if (scopes.length) {
      const names = scopes.map((s) => relative(cwd, s.path) || '.').join(', ')
      const since = Date.now()
      const before = locks.of(id)
      const grant = await locks.acquire(id, scopes)
      if (turn!.stop || live.turn !== turn) {
        if (live.turn !== turn) locks.release(id, scopes)
        return stopped
      }
      if (grant === 'cancelled') {
        log('deny', 'user', `Klasör sırasından çıkarıldı: ${names}`)
        return { allow: false, reason: `Kullanıcı, başka bir ajanın çalıştığı ${names} için beklemeyi iptal etti.` }
      }
      forced = grant === 'forced'
      if (grant !== 'free') this.notice(live, turn!, 'info', forced ? `${names}: sıra beklenmeden devam edildi.` : `${names} için ${Math.max(1, Math.round((Date.now() - since) / 1000))} sn sıra bekledi.`)
      decision = judge()
      const stale = this.staleFiles(id, turn!, request.type === 'edit' ? targets : writes!.overwrites)
      if (stale.length && decision.verdict !== 'deny') {
        for (const path of stale) turn!.refreshed.set(path, true)
        turn!.used.push(...scopes)
        const files = stale.map((p) => relative(cwd, p)).join(', ')
        log('deny', 'policy', `Dosya bu tur sırasında başka bir ajan tarafından değişti: ${files}`)
        this.notice(live, turn!, 'info', `${files} başka bir ajan tarafından değiştirildi. Ajan güncel içeriği okuyup yeniden deneyecek.`)
        return { allow: false, reason: `${files} bu sırada başka bir ajan tarafından değiştirildi. Kullanıcı reddetmedi: dosyayı yeniden oku, diğer ajanın değişikliğini koru ve düzenlemeyi güncel içerikle yeniden dene.` }
      }
      const verdict = await this.permit(live, id, request, decision, log, [])
      if (verdict.allow) {
        turn!.used.push(...scopes)
        for (const path of targets) if (turn!.refreshed.has(path)) turn!.refreshed.set(path, false)
      } else {
        // Yazılmayan klasör boşuna kilitli kalmasın.
        const idle = scopes.filter((s) => !before.some((b) => overlaps(b, s)) && !turn!.used.some((u) => overlaps(u, s)))
        if (idle.length && !live.pending.size) locks.release(id, idle)
      }
      return verdict
    }
    const extra: string[] = []
    if (locking && writes?.broad) {
      for (const other of this.list(agent.projectId)) {
        const held = other.id === id ? [] : locks.of(other.id).filter((s) => isInside(s.path, cwd))
        if (held.length) extra.push(`${other.name} şu anda ${held.map((s) => relative(cwd, s.path) || '.').join(', ')} üzerinde çalışıyor; bu komut orayı da değiştirebilir`)
      }
    }
    return this.permit(live, id, request, decision, log, extra)
  }

  private async permit(
    live: Live, id: string, request: PermissionAsk, decision: ReturnType<typeof decide>, log: (verdict: 'allow' | 'deny', by: 'policy' | 'user', reason: string) => void, extra: string[],
  ): Promise<Verdict> {
    if (decision.verdict === 'deny') {
      const reason = decision.reasons.join('; ')
      log('deny', 'policy', reason)
      return { allow: false, reason: `AgentDock reddetti: ${reason}` }
    }
    const key = this.ruleKey(request)
    const remembered = live.allowed.has(key) && !decision.danger && decision.reasons.length === 0
    if (!request.escalation && !extra.length && (decision.verdict === 'allow' || remembered)) {
      log('allow', 'policy', remembered ? 'Bu oturum için izin verilmişti' : 'Politika')
      return { allow: true }
    }

    const reasons = [...decision.reasons, ...extra, ...(request.escalation ? [request.escalation] : [])]
    const permission: PermissionRequest = {
      id: randomUUID(), agentId: id, type: request.type, title: request.title, command: request.command, paths: request.paths ?? [], reasons,
      danger: decision.danger, diffs: request.diffs?.map((d) => ({ ...d, oldText: d.oldText && clip(d.oldText), newText: d.newText && clip(d.newText) })), createdAt: Date.now(),
    }
    const verdict = await new Promise<Verdict>((resolve) => {
      live.pending.set(permission.id, { request: permission, key, resolve })
      this.deps.emit({ type: 'permission', request: permission })
      this.pushState(live, { status: 'waiting' })
    })
    log(verdict.allow ? 'allow' : 'deny', 'user', verdict.allow ? reasons.join('; ') : verdict.reason)
    if (live.turn && !live.pending.size) this.pushState(live, { status: this.activity(live, id) })
    return verdict
  }

  answer(requestId: string, answer: PermissionAnswer): void {
    for (const live of this.lives.values()) {
      const entry = live.pending.get(requestId)
      if (!entry) continue
      live.pending.delete(requestId)
      if (answer === 'session') live.allowed.add(entry.key)
      this.deps.emit({ type: 'permission-done', id: requestId })
      entry.resolve(answer === 'deny' ? { allow: false, reason: 'Kullanıcı bu işleme izin vermedi.' } : { allow: true })
      return
    }
  }

  private denyAll(live: Live, reason: string): void {
    for (const [id, entry] of live.pending) {
      this.deps.emit({ type: 'permission-done', id })
      entry.resolve({ allow: false, reason })
    }
    live.pending.clear()
  }

  // ---- değişiklikler

  private async recordChanges(id: string, turn: Turn): Promise<void> {
    const { db, snapshots, conflicts } = this.deps
    if (!turn.startTree || !existsSync(turn.cwd)) return
    const end = await snapshots.take(turn.cwd)
    db.update('turns', turn.id, { start_tree: turn.startTree, end_tree: end })
    const agent = this.get(id)
    let count = 0
    for (const change of await snapshots.compare(turn.cwd, turn.startTree, end)) {
      const path = change.path
      const key = path.normalize('NFC')
      const others = [...turn.overlaps]
      const contested = others.some((o) => o.claimed.has(key) || mentions(o.commands, key))
      const mine = turn.reported.has(key) || (!contested && mentions(turn.commands, key))
      if (!mine && turn.userEdits.has(key)) continue
      if (!mine && contested && !mentions(turn.commands, key)) continue
      const attribution: AgentChange['attribution'] = mine ? 'tool' : turn.overlaps.size ? 'unsure' : 'solo'
      db.insert('changes', { id: randomUUID(), turn_id: turn.id, path, status: change.status, attribution, created_at: Date.now() })
      if (attribution !== 'unsure') {
        conflicts.touch(id, turn.cwd, key)
        this.wrote(id, join(turn.cwd, path))
      }
      count++
    }
    if (count) this.deps.emit({ type: 'changes', projectId: agent.projectId })
  }

  /** Kullanıcının uygulama editöründen yaptığı kayıt, çalışan ajana yazılmasın. */
  noteUserEdit(full: string): void {
    const path = realPath(full)
    for (const { turn } of this.lives.values()) {
      if (turn && isInside(path, turn.cwd)) turn.userEdits.add(relative(turn.cwd, path).normalize('NFC'))
    }
  }

  async dispose(): Promise<void> {
    this.closed = true
    clearInterval(this.flushTimer)
    clearInterval(this.saveTimer)
    this.save()
    for (const live of this.lives.values()) {
      clearTimeout(live.idle)
      this.deps.locks.cancel(live.state.agentId)
      this.denyAll(live, 'Uygulama kapanıyor.')
      this.closeAdapter(live)
    }
  }
}
