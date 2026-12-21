import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { DockEvent, ProjectState } from '@shared/api'
import type { Agent, AgentChange, AgentConfig, DiffPair, PermissionLogEntry, Project, ProviderId, Settings, Worktree } from '@shared/types'
import { Providers } from './agents/detect'
import { AgentManager } from './agents/manager'
import { Attachments } from './attachments'
import { Comms } from './comms'
import { ConflictTracker } from './conflicts'
import { Db } from './db'
import { FolderLocks } from './locks'
import * as git from './git'
import { DockMcp } from './mcp'
import { realPath } from './paths'
import { Usage } from './usage'
import { SharedFolder } from './shared'
import { Snapshots } from './snapshots'
import { Terminals } from './terminal'
import { Watchers } from './watcher'

export interface Vault {
  encrypt(text: string): Buffer
  decrypt(data: Buffer): string
}

const DEFAULTS: Settings = { theme: 'system', hubName: 'Liman', deniedPaths: ['~/.ssh', '~/.aws', '~/.gnupg', '~/.kube', '~/.netrc'], idleMinutes: 10, binaries: {} }

export interface CoreOptions {
  dataDir: string
  vault: Vault
  emit(event: DockEvent): void
  /** Dosyayı çöp kutusuna taşır. */
  trash(path: string): Promise<void>
  /** Görsel küçültme; Electron'da nativeImage. */
  resizeImage?: (path: string, edge: number) => Promise<Buffer>
  /** Testlerde gerçek CLI'lara kota sorusu gitmesin. */
  noUsage?: boolean
}

const slug = (text: string): string =>
  text.toLowerCase().replaceAll('ı', 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'ajan'

/** Uygulamanın Electron'dan bağımsız çekirdeği. */
export class Core {
  readonly db: Db
  readonly agents: AgentManager
  readonly comms: Comms
  readonly mcp: DockMcp
  readonly terminals: Terminals
  readonly providers: Providers
  readonly snapshots: Snapshots
  readonly conflicts = new ConflictTracker()
  readonly locks = new FolderLocks(() => this.agents.locksChanged())
  readonly shared: SharedFolder
  readonly attachments: Attachments
  readonly watchers: Watchers
  readonly usage: Usage
  private openId?: string

  constructor(readonly options: CoreOptions) {
    mkdirSync(options.dataDir, { recursive: true, mode: 0o700 })
    const { emit } = options
    this.db = new Db(join(options.dataDir, 'agentdock.db'))
    this.snapshots = new Snapshots(join(options.dataDir, 'snapshots'))
    this.terminals = new Terminals(emit)
    this.shared = new SharedFolder(join(options.dataDir, 'shared'), this.db, (projectId) => emit({ type: 'shared', projectId }), options.resizeImage)
    this.attachments = new Attachments(join(options.dataDir, 'attachments'), options.resizeImage)
    this.watchers = new Watchers((root, paths) => {
      if (this.openId && root === this.shared.path(this.openId)) emit({ type: 'shared', projectId: this.openId })
      else emit({ type: 'files', root, paths })
    })
    this.providers = new Providers((id) => this.settings().binaries[id], (id) => Boolean(this.db.get('SELECT 1 FROM secrets WHERE key = ?', id)))
    this.comms = new Comms({
      db: this.db, emit,
      agents: (id) => this.agents.list(id),
      delivery: (id) => this.project(id).delivery,
      prompt: (agentId, prompt) => this.agents.prompt(agentId, prompt),
    })
    this.mcp = new DockMcp({
      comms: this.comms,
      agent: (id) => this.agents.get(id),
      agents: (id) => this.agents.list(id),
      statusOf: (id) => this.agents.runtime(id).status,
      project: (id) => this.project(id),
      changes: (id) => this.changes(id),
      shared: this.shared,
      hubName: () => this.settings().hubName,
      shareSource: (id, path) => this.agents.shareSource(id, path),
      onShared: (id, name) => this.agents.noteShared(id, name),
    })
    this.agents = new AgentManager({
      db: this.db, dataDir: options.dataDir, emit, providers: this.providers, snapshots: this.snapshots, conflicts: this.conflicts, locks: this.locks,
      locksEnabled: (id) => this.project(id).folderLocks,
      settings: () => this.settings(),
      secret: (id) => this.secret(id),
      sharedPath: (id) => this.shared.path(id),
      attachments: this.attachments,
      projectPath: (id) => this.project(id).path,
      mcp: (id) => this.mcp.credentials(id),
      inbox: (id) => this.comms.inbox(id),
      onTurnStart: (id, prompt) => this.comms.turnStarted(id, prompt.messageId),
      onTurnEnd: (id, prompt, status, text) => {
        this.comms.turnEnded(id, prompt, status === 'completed', text)
        const agent = this.agents.get(id)
        this.usage.turnEnded(agent.provider)
        const { queued, error } = this.agents.runtime(id)
        if (status !== 'stopped' && !queued.length) emit({ type: 'finished', agentId: id, projectId: agent.projectId, ok: status === 'completed', text: error ?? text })
      },
      onLimits: (id, data) => this.usage.push(this.agents.get(id).provider, data),
    })
    this.usage = new Usage({
      emit,
      file: join(options.dataDir, 'usage.json'),
      binary: (id) => this.providers.binary(id),
      apiKey: (id) => Boolean(this.secret(id)) && this.db.all('SELECT config FROM agents WHERE provider = ?', id).every((r) => JSON.parse(r.config).useApiKey),
      active: () => this.db.all('SELECT DISTINCT provider FROM agents').map((r) => r.provider),
    })
  }

  async start(): Promise<void> {
    await this.mcp.start()
    if (!this.options.noUsage) this.usage.start()
  }

  // ---- ayarlar

  settings(): Settings {
    const row = this.db.get("SELECT value FROM settings WHERE key = 'app'")
    return { ...DEFAULTS, ...(row ? JSON.parse(row.value) : {}) }
  }

  saveSettings(patch: Partial<Settings>): Settings {
    const old = this.settings()
    const next = { ...old, ...patch }
    this.db.run("INSERT INTO settings (key, value) VALUES ('app', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(next))
    // Ajanlar adı MCP yönergesinden öğrenir; süreç aynı oturumla yeniden açılınca güncellenir.
    if (next.hubName !== old.hubName) for (const row of this.db.all('SELECT id FROM agents')) this.agents.restart(row.id)
    return next
  }

  setSecret(provider: ProviderId, value: string | null): void {
    if (value === null) this.db.run('DELETE FROM secrets WHERE key = ?', provider)
    else {
      this.db.run('INSERT INTO secrets (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', provider, this.options.vault.encrypt(value))
    }
    for (const row of this.db.all('SELECT id FROM agents WHERE provider = ?', provider)) this.agents.restart(row.id)
  }

  private secret(provider: string): string | undefined {
    const row = this.db.get('SELECT value FROM secrets WHERE key = ?', provider)
    return row && this.options.vault.decrypt(Buffer.from(row.value))
  }

  // ---- projeler

  private toProject = (r: any): Project => ({
    id: r.id, name: r.name, path: r.path, createdAt: r.created_at, openedAt: r.opened_at, delivery: r.delivery, context: r.context, folderLocks: Boolean(r.folder_locks), layout: r.layout ? JSON.parse(r.layout) : null,
  })

  projects(): Project[] {
    return this.db.all('SELECT * FROM projects ORDER BY opened_at DESC').map(this.toProject)
  }

  project(id: string): Project {
    const row = this.db.get('SELECT * FROM projects WHERE id = ?', id)
    if (!row) throw new Error('Proje bulunamadı.')
    return this.toProject(row)
  }

  addProject(folder: string): Project {
    const path = realPath(folder)
    if (!statSync(path).isDirectory()) throw new Error('Bu bir klasör değil.')
    if (path === '/' || path === homedir()) throw new Error('Ana klasör veya disk kökü proje olarak açılamaz; bir alt klasör seçin.')
    const existing = this.db.get('SELECT * FROM projects WHERE path = ?', path)
    if (existing) return this.toProject(existing)
    const id = randomUUID()
    const now = Date.now()
    this.db.insert('projects', { id, name: basename(path).trim() || path, path, created_at: now, opened_at: now })
    return this.project(id)
  }

  openProject(id: string): ProjectState {
    const project = this.project(id)
    if (!existsSync(project.path)) throw new Error(`Proje klasörü bulunamadı: ${project.path}`)
    this.db.update('projects', id, { opened_at: Date.now() })
    this.openId = id
    const agents = this.agents.list(id)
    for (const change of this.changes(id)) {
      if (change.state === 'open' && change.attribution !== 'unsure' && !this.agents.isBusy(change.agentId)) this.conflicts.touch(change.agentId, change.cwd, change.path.normalize('NFC'), change.createdAt)
    }
    for (const agent of agents) if (!this.agents.isBusy(agent.id)) this.conflicts.endTurn(agent.id)
    this.watch()
    return {
      project: this.project(id), agents, runtimes: agents.map((a) => this.agents.runtime(a.id)), permissions: this.agents.permissions(id),
      changes: this.changes(id), conflicts: this.conflicts.list(agents.map((a) => a.id)), locks: this.agents.lockState(id), messages: this.comms.list(id),
      memory: this.comms.memory(id), terminals: this.terminals.list(id),
    }
  }

  private watch(): void {
    if (!this.openId) return
    const shared = this.shared.path(this.openId)
    mkdirSync(shared, { recursive: true, mode: 0o700 })
    this.watchers.set([...this.roots(this.openId).filter((r) => existsSync(r)), shared])
  }

  updateProject(id: string, patch: { name?: string; delivery?: string; context?: string; folderLocks?: boolean; layout?: unknown }): Project {
    const row: Record<string, string | number> = {}
    if (patch.name !== undefined) row.name = patch.name
    if (patch.delivery !== undefined) row.delivery = patch.delivery
    if (patch.context !== undefined) row.context = patch.context
    if (patch.folderLocks !== undefined) row.folder_locks = Number(patch.folderLocks)
    if (patch.layout !== undefined) row.layout = JSON.stringify(patch.layout)
    if (Object.keys(row).length) this.db.update('projects', id, row)
    // Kapatılınca bekleyenler serbest kalır.
    if (patch.folderLocks === false) for (const a of this.agents.list(id)) this.locks.release(a.id)
    return this.project(id)
  }

  /** Yalnızca AgentDock kaydını siler; proje klasörüne dokunmaz. */
  async removeProject(id: string): Promise<void> {
    const agents = this.agents.list(id)
    if (agents.some((a) => a.config.worktree)) throw new Error('Önce worktree kullanan ajanların worktree özelliğini kapatın; içlerinde kaydedilmemiş iş olabilir.')
    const { path } = this.project(id)
    for (const agent of agents) await this.agents.remove(agent.id)
    this.terminals.closeProject(id)
    this.snapshots.forget(path)
    if (this.openId === id) {
      this.openId = undefined
      this.watchers.set([])
    }
    const shared = this.shared.path(id)
    if (existsSync(shared)) await this.options.trash(shared)
    this.db.run('DELETE FROM projects WHERE id = ?', id)
  }

  /** Arayüzün erişebileceği klasörler: proje ve o projedeki ajan worktree'leri. */
  roots(projectId: string): string[] {
    return [this.project(projectId).path, ...this.agents.list(projectId).flatMap((a) => (a.config.worktree ? [realPath(a.config.worktree.path)] : []))]
  }

  checkRoot(projectId: string, root: string): string {
    if (!this.roots(projectId).includes(root)) throw new Error('Bu klasöre erişim izni yok.')
    return root
  }

  // ---- ajanlar

  async createAgent(input: { projectId: string; name: string; provider: ProviderId; config: AgentConfig; worktree?: boolean }): Promise<Agent> {
    const names = this.agents.list(input.projectId).map((a) => a.name.toLocaleLowerCase('tr'))
    let name = input.name.trim()
    for (let i = 2; names.includes(name.toLocaleLowerCase('tr')); i++) name = `${input.name.trim()} ${i}`
    const worktree = input.worktree ? await this.makeWorktree(input.projectId, name) : undefined
    const config: AgentConfig = { ...input.config, worktree }
    const agent = this.agents.create({ ...input, name, config })
    this.watch()
    return agent
  }

  private async makeWorktree(projectId: string, name: string): Promise<Worktree> {
    const project = this.project(projectId)
    const id = randomUUID().slice(0, 6)
    const path = join(this.options.dataDir, 'worktrees', projectId, `${slug(name)}-${id}`)
    mkdirSync(join(path, '..'), { recursive: true })
    const branch = `agentdock/${slug(name)}-${id}`
    const base = await git.addWorktree(project.path, path, branch)
    return { path: realPath(path), branch, base }
  }

  async setWorktree(id: string, enable: boolean, force = false): Promise<Agent> {
    const agent = this.agents.get(id)
    if (this.agents.isBusy(id)) throw new Error('Ajan çalışırken worktree değiştirilemez.')
    if (enable === Boolean(agent.config.worktree)) return agent
    if (enable) {
      const worktree = await this.makeWorktree(agent.projectId, agent.name)
      this.agents.update(id, { config: { worktree } })
    } else {
      const { path } = agent.config.worktree!
      this.agents.restart(id)
      await git.removeWorktree(this.project(agent.projectId).path, path, force)
      this.snapshots.forget(path)
      this.db.run("UPDATE changes SET state = 'accepted' WHERE turn_id IN (SELECT id FROM turns WHERE cwd = ?)", path)
      this.conflicts.clearAgent(id)
      this.agents.update(id, { config: { worktree: undefined } })
      this.options.emit({ type: 'changes', projectId: agent.projectId })
    }
    // CLI oturumları çalışma klasörüne bağlıdır; klasör değişince yeni sohbet gerekir.
    const next = this.agents.newChat(id)
    this.watch()
    return next
  }

  async removeAgent(id: string, deleteWorktree = false): Promise<void> {
    const agent = this.agents.get(id)
    if (agent.config.worktree) {
      await this.agents.stop(id)
      await git.removeWorktree(this.project(agent.projectId).path, agent.config.worktree.path, deleteWorktree)
      this.snapshots.forget(agent.config.worktree.path)
    }
    await this.agents.remove(id)
    rmSync(join(this.options.dataDir, `mcp-${id}.json`), { force: true })
    this.agents.emitConflicts(agent.projectId)
    this.options.emit({ type: 'changes', projectId: agent.projectId })
    this.watch()
  }

  async mergeWorktree(agentId: string): Promise<{ merged: boolean; message: string }> {
    const agent = this.agents.get(agentId)
    if (!agent.config.worktree) throw new Error('Bu ajan worktree kullanmıyor.')
    if ((await git.status(agent.config.worktree.path)).files.length) throw new Error('Önce worktree içindeki değişiklikleri commit edin.')
    return git.mergeBranch(this.project(agent.projectId).path, agent.config.worktree.branch)
  }

  permissionLog(projectId: string): PermissionLogEntry[] {
    return this.db.all(
      `SELECT l.*, a.name AS agent_name FROM permission_log l JOIN agents a ON a.id = l.agent_id WHERE a.project_id = ? ORDER BY l.id DESC LIMIT 300`, projectId,
    ).map((r) => ({ id: r.id, agentId: r.agent_id, agentName: r.agent_name, at: r.at, type: r.type, subject: r.subject, decision: r.decision, by: r.by, reason: r.reason }))
  }

  // ---- ajan değişiklikleri

  private toChange = (r: any): AgentChange => ({
    id: r.id, turnId: r.turn_id, agentId: r.agent_id, cwd: r.cwd, path: r.path, status: r.status, attribution: r.attribution, state: r.state, createdAt: r.created_at,
  })

  changes(projectId: string): AgentChange[] {
    return this.db.all(
      `SELECT c.*, t.agent_id, t.cwd FROM changes c JOIN turns t ON t.id = c.turn_id JOIN agents a ON a.id = t.agent_id
       WHERE a.project_id = ? ORDER BY c.rowid DESC LIMIT 500`, projectId).map(this.toChange)
  }

  private change(id: string) {
    const row = this.db.get('SELECT c.*, t.agent_id, t.cwd, t.start_tree, t.end_tree, a.project_id FROM changes c JOIN turns t ON t.id = c.turn_id JOIN agents a ON a.id = t.agent_id WHERE c.id = ?', id)
    if (!row) throw new Error('Değişiklik bulunamadı.')
    return row
  }

  changeDiff(id: string): Promise<DiffPair> {
    const c = this.change(id)
    return this.snapshots.diff(c.cwd, c.start_tree, c.end_tree, c.path)
  }

  private closeChange(c: any, state: 'accepted' | 'reverted'): void {
    this.db.update('changes', c.id, { state })
    const open = this.db.get("SELECT 1 FROM changes x JOIN turns t ON t.id = x.turn_id WHERE t.agent_id = ? AND t.cwd = ? AND x.path = ? AND x.state = 'open'", c.agent_id, c.cwd, c.path)
    if (!open && !this.agents.isBusy(c.agent_id)) this.conflicts.clear(c.agent_id, c.cwd, c.path)
  }

  private changed(projectIds: Set<string>): void {
    for (const projectId of projectIds) {
      this.options.emit({ type: 'changes', projectId })
      this.agents.emitConflicts(projectId)
    }
  }

  acceptChanges(ids: string[]): void {
    const rows = ids.map((id) => this.change(id))
    for (const c of rows) if (c.state === 'open') this.closeChange(c, 'accepted')
    this.changed(new Set(rows.map((c) => c.project_id)))
  }

  /** En yeni değişiklikten başlayarak geri alır; aynı dosyanın ardışık değişiklikleri böyle çözülür. */
  async revertChanges(ids: string[]) {
    const rows = ids.map((id) => this.change(id)).sort((a, b) => b.created_at - a.created_at)
    const reverted: string[] = []
    const failed: { path: string; error: string }[] = []
    for (const c of rows) {
      if (c.state === 'reverted') continue
      try {
        await this.snapshots.revert(c.cwd, c.start_tree, c.end_tree, c.path)
        this.closeChange(c, 'reverted')
        reverted.push(c.path)
      } catch (error) {
        failed.push({ path: c.path, error: (error as Error).message })
      }
    }
    this.changed(new Set(rows.map((c) => c.project_id)))
    return { reverted, failed }
  }

  async dispose(): Promise<void> {
    this.watchers.dispose()
    this.usage.dispose()
    this.terminals.dispose()
    await this.agents.dispose()
    this.mcp.stop()
    this.db.close()
  }
}
