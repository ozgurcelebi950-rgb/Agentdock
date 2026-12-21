import { dialog, nativeTheme, ipcMain, shell, type BrowserWindow, type WebFrameMain } from 'electron'
import { homedir } from 'node:os'
import { z } from 'zod'
import type { Api, In, Method, Out } from '@shared/api'
import type { Core } from './core'
import * as files from './files'
import * as git from './git'
import { guard } from './paths'
import { MAX_SHARED } from './shared'

const id = z.string().min(1).max(100)
const path = z.string().min(1).max(4096).refine((p) => !p.includes('\0'))
const relPath = z.string().max(4096).refine((p) => !p.includes('\0'))
const none = z.object({})
const provider = z.enum(['claude', 'codex', 'gemini', 'antigravity', 'opencode', 'custom'])
const inRoot = z.object({ projectId: id, root: path })
const onFile = inRoot.extend({ path })

const config = z.object({
  model: z.string().max(200).optional(),
  effort: z.string().max(40).optional(),
  mode: z.enum(['readonly', 'ask', 'edit', 'auto']),
  extraRoots: z.array(path).max(50),
  deniedPaths: z.array(path).max(200),
  sandbox: z.boolean(),
  useApiKey: z.boolean(),
  custom: z.object({ command: path, args: z.array(z.string().max(4000)).max(60), protocol: z.enum(['acp', 'oneshot']) }).optional(),
})

type Handlers = { [K in Method]: { input: z.ZodType<In<K>>; run(input: In<K>): Promise<Out<K>> | Out<K> } }

export function registerIpc(core: Core, window: () => BrowserWindow | undefined, isTrusted: (frame: WebFrameMain | null) => boolean, onVisible: (agentIds: string[]) => void): void {
  const root = (i: { projectId: string; root: string }): string => core.checkRoot(i.projectId, i.root)
  const pickFolder = async (title: string): Promise<string | null> => {
    const result = await dialog.showOpenDialog(window()!, { title, properties: ['openDirectory', 'createDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  }
  /** Worktree bilgisi yalnızca ana süreçte değişir. */
  const handlers: Handlers = {
    'app.state': { input: none, run: () => ({ settings: core.settings(), projects: core.projects(), home: homedir() }) },
    'app.settings': {
      input: z.object({
        theme: z.enum(['system', 'light', 'dark']), hubName: z.string().trim().min(2).max(24).regex(/^[\p{L}\p{N} _-]+$/u, 'Ad yalnızca harf, rakam ve boşluk içerebilir.'), deniedPaths: z.array(path).max(200), idleMinutes: z.number().int().min(0).max(1440), binaries: z.partialRecord(provider, relPath),
      }).partial(),
      run: (i) => {
        const next = core.saveSettings(i)
        nativeTheme.themeSource = next.theme
        return next
      },
    },
    'app.visible': { input: z.object({ agentIds: z.array(id).max(500) }), run: (i) => onVisible(i.agentIds) },
    'app.openExternal': {
      input: z.object({ url: z.url({ protocol: /^https?$/ }) }),
      run: async ({ url }) => {
        const { response } = await dialog.showMessageBox(window()!, { message: 'Bağlantı tarayıcıda açılsın mı?', detail: url, buttons: ['Aç', 'Vazgeç'], defaultId: 0, cancelId: 1 })
        if (response === 0) await shell.openExternal(url)
      },
    },
    'app.secret': { input: z.object({ provider, value: z.string().min(1).max(1000).nullable() }), run: (i) => core.setSecret(i.provider, i.value) },
    'usage.list': {
      input: z.object({ refresh: z.enum(['claude', 'codex', 'gemini', 'antigravity', 'opencode', 'custom']).optional() }),
      run: async (i) => {
        if (i.refresh) await core.usage.refresh(i.refresh, true)
        return core.usage.list()
      },
    },
    'providers.list': { input: z.object({ refresh: z.boolean().optional() }), run: (i) => core.providers.list(i.refresh) },

    'project.pick': {
      input: none,
      run: async () => {
        const folder = await pickFolder('Proje klasörü seçin')
        return folder ? core.addProject(folder) : null
      },
    },
    'project.open': { input: z.object({ id }), run: (i) => core.openProject(i.id) },
    'project.rename': { input: z.object({ id, name: z.string().trim().min(1).max(120) }), run: (i) => core.updateProject(i.id, i) },
    'project.remove': { input: z.object({ id }), run: (i) => core.removeProject(i.id) },
    'project.update': {
      input: z.object({ id, delivery: z.enum(['manual', 'auto']).optional(), context: z.string().max(100_000).optional(), folderLocks: z.boolean().optional(), layout: z.unknown().optional() }),
      run: (i) => core.updateProject(i.id, i),
    },
    'dialog.folder': { input: none, run: () => pickFolder('Klasör seçin') },

    'agent.create': {
      input: z.object({ projectId: id, name: z.string().trim().min(1).max(40), provider, config, worktree: z.boolean().optional() }),
      run: (i) => core.createAgent(i),
    },
    'agent.update': { input: z.object({ id, name: z.string().trim().min(1).max(40).optional(), config: config.partial().optional() }), run: (i) => core.agents.update(i.id, i) },
    'agent.remove': { input: z.object({ id, deleteWorktree: z.boolean().optional() }), run: (i) => core.removeAgent(i.id, i.deleteWorktree) },
    'agent.prompt': {
      input: z.object({ id, text: z.string().trim().max(500_000), files: z.array(z.string().min(1).max(500)).max(20).optional() }).refine((i) => i.text || i.files?.length, 'Mesaj boş.'),
      run: (i) => core.agents.prompt(i.id, { text: i.text, files: i.files }),
    },
    'agent.stop': { input: z.object({ id }), run: (i) => core.agents.stop(i.id) },
    'agent.unqueue': { input: z.object({ id, index: z.number().int().min(0) }), run: (i) => core.agents.unqueue(i.id, i.index) },
    'agent.connect': { input: z.object({ id }), run: (i) => core.agents.connect(i.id) },
    'agent.newChat': { input: z.object({ id }), run: (i) => core.agents.newChat(i.id) },
    'agent.chats': { input: z.object({ id }), run: (i) => core.agents.chats(i.id) },
    'agent.selectChat': { input: z.object({ id, chatId: id }), run: (i) => core.agents.selectChat(i.id, i.chatId) },
    'agent.deleteChat': { input: z.object({ id, chatId: id }), run: (i) => core.agents.deleteChat(i.id, i.chatId) },
    'agent.items': { input: z.object({ id }), run: (i) => core.agents.items(i.id) },
    'agent.worktree': { input: z.object({ id, enable: z.boolean(), force: z.boolean().optional() }), run: (i) => core.setWorktree(i.id, i.enable, i.force) },

    'permission.answer': { input: z.object({ id, answer: z.enum(['once', 'session', 'deny']) }), run: (i) => core.agents.answer(i.id, i.answer) },
    'lock.settle': { input: z.object({ id, action: z.enum(['force', 'skip']) }), run: (i) => core.locks.settle(i.id, i.action === 'force' ? 'forced' : 'cancelled') },
    'lock.release': { input: z.object({ agentId: id }), run: (i) => core.locks.release(i.agentId) },
    'permission.log': { input: z.object({ projectId: id }), run: (i) => core.permissionLog(i.projectId) },

    'changes.list': { input: z.object({ projectId: id }), run: (i) => core.changes(i.projectId) },
    'changes.diff': { input: z.object({ id }), run: (i) => core.changeDiff(i.id) },
    'changes.accept': { input: z.object({ ids: z.array(id).max(1000) }), run: (i) => core.acceptChanges(i.ids) },
    'changes.revert': { input: z.object({ ids: z.array(id).max(1000) }), run: (i) => core.revertChanges(i.ids) },

    'message.send': {
      input: z.object({ projectId: id, to: id, body: z.string().trim().min(1).max(20_000) }),
      run: (i) => void core.comms.send({ ...i, to: core.comms.resolve(i.projectId, i.to).id, from: 'user', kind: 'help' }),
    },
    'message.decide': { input: z.object({ id, approve: z.boolean() }), run: (i) => core.comms.decide(i.id, i.approve) },
    'message.list': { input: z.object({ projectId: id }), run: (i) => core.comms.list(i.projectId) },
    'memory.set': {
      input: z.object({ projectId: id, key: z.string().trim().min(1).max(100), value: z.string().max(20_000).nullable() }),
      run: (i) => core.comms.setMemory(i.projectId, i.key, i.value, 'Kullanıcı'),
    },
    'memory.list': { input: z.object({ projectId: id }), run: (i) => core.comms.memory(i.projectId) },

    'attach.add': {
      input: z.object({ agentId: id, name: z.string().min(1).max(500), data: z.instanceof(Uint8Array).refine((d) => d.length <= MAX_SHARED, 'Dosya 50 MB sınırını aşıyor.') }),
      run: (i) => core.attachments.add(core.agents.get(i.agentId).id, i.name, i.data),
    },
    'attach.image': { input: z.object({ agentId: id, name: z.string().max(500), large: z.boolean().optional() }), run: (i) => core.attachments.image(core.agents.get(i.agentId).id, i.name, i.large ? 2000 : 560, i.large ? 12_000_000 : 250_000) },
    'attach.remove': { input: z.object({ agentId: id, name: z.string().max(500) }), run: (i) => core.attachments.remove(core.agents.get(i.agentId).id, [i.name]) },

    'shared.list': { input: z.object({ projectId: id }), run: (i) => core.shared.list(core.project(i.projectId).id) },
    'shared.add': {
      input: z.object({ projectId: id, name: z.string().min(1).max(500), data: z.instanceof(Uint8Array).refine((d) => d.length <= MAX_SHARED, 'Dosya 50 MB sınırını aşıyor.') }),
      run: (i) => core.shared.add(core.project(i.projectId).id, i.data, { name: i.name, author: 'Kullanıcı' }),
    },
    'shared.image': { input: z.object({ projectId: id, name: z.string().max(500), large: z.boolean().optional() }), run: (i) => core.shared.image(core.project(i.projectId).id, i.name, i.large ? 2000 : 560, i.large ? 12_000_000 : 250_000) },
    'shared.trash': { input: z.object({ projectId: id, name: z.string().max(500) }), run: async (i) => core.options.trash(await core.shared.find(core.project(i.projectId).id, i.name)) },
    'shared.reveal': {
      input: z.object({ projectId: id, name: z.string().max(500).optional() }),
      run: async (i) => {
        const dir = await core.shared.open(core.project(i.projectId).id)
        if (i.name) shell.showItemInFolder(await core.shared.find(i.projectId, i.name))
        else await shell.openPath(dir)
      },
    },

    'files.list': { input: inRoot.extend({ dir: relPath }), run: (i) => files.list(root(i), i.dir) },
    'files.read': { input: onFile, run: (i) => files.read(root(i), i.path) },
    'files.write': {
      input: onFile.extend({ content: z.string().max(20_000_000), mtime: z.number().nullable() }),
      run: (i) => {
        core.agents.noteUserEdit(guard(root(i), i.path))
        return files.write(root(i), i.path, i.content, i.mtime)
      },
    },
    'files.create': {
      input: onFile.extend({ dir: z.boolean() }),
      run: (i) => {
        core.agents.noteUserEdit(guard(root(i), i.path))
        return files.create(root(i), i.path, i.dir)
      },
    },
    'files.trash': {
      input: onFile,
      run: (i) => {
        const full = guard(root(i), i.path)
        if (full === root(i)) throw new Error('Proje klasörünün kendisi silinemez.')
        core.agents.noteUserEdit(full)
        return core.options.trash(full)
      },
    },

    'git.status': { input: inRoot, run: (i) => git.status(root(i)) },
    'git.log': { input: inRoot, run: (i) => git.log(root(i)) },
    'git.diff': { input: onFile.extend({ from: path.optional() }), run: (i) => git.diff(root(i), i.path, i.from) },
    'git.init': { input: inRoot, run: (i) => git.init(root(i)) },
    'git.commit': { input: inRoot.extend({ paths: z.array(path).min(1).max(5000), message: z.string().trim().min(1).max(10_000) }), run: (i) => git.commit(root(i), i.paths, i.message) },
    'git.discard': { input: inRoot.extend({ paths: z.array(path).min(1).max(5000) }), run: (i) => git.discard(root(i), i.paths, core.options.trash) },
    'git.revert': { input: inRoot.extend({ hash: z.string() }), run: (i) => git.revertCommit(root(i), i.hash) },
    'git.mergeWorktree': { input: z.object({ agentId: id }), run: (i) => core.mergeWorktree(i.agentId) },

    'terminal.create': {
      input: inRoot.extend({ login: provider.optional() }),
      run: async (i) => {
        // Giriş komutunu renderer değil ana süreç belirler.
        const info = i.login && (await core.providers.list()).find((p) => p.id === i.login)
        return core.terminals.create(i.projectId, root(i), info && info.loginCommand ? { name: info.name, command: info.loginCommand } : undefined)
      },
    },
    'terminal.buffer': { input: z.object({ id }), run: (i) => core.terminals.buffer(i.id) },
    'terminal.write': { input: z.object({ id, data: z.string().max(1_000_000) }), run: (i) => core.terminals.write(i.id, i.data) },
    'terminal.resize': { input: z.object({ id, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(1000) }), run: (i) => core.terminals.resize(i.id, i.cols, i.rows) },
    'terminal.kill': { input: z.object({ id }), run: (i) => core.terminals.kill(i.id) },
  }

  ipcMain.handle('dock:call', async (event, method: unknown, input: unknown) => {
    try {
      if (!isTrusted(event.senderFrame)) throw new Error('Yetkisiz çağrı.')
      if (typeof method !== 'string' || !Object.hasOwn(handlers, method)) throw new Error('Bilinmeyen metot.')
      const handler = handlers[method as keyof Api] as { input: z.ZodType; run(input: unknown): unknown }
      const parsed = handler.input.safeParse(input ?? {})
      if (!parsed.success) throw new Error(`Geçersiz istek: ${z.prettifyError(parsed.error)}`)
      return { ok: true, value: await handler.run(parsed.data) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
