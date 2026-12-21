import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import * as files from '../../src/main/files'
import * as git from '../../src/main/git'
import { wrap } from '../../src/main/seatbelt'
import { baseConfig, fake, setup, steps } from '../helpers'

let env: Awaited<ReturnType<typeof setup>>
afterEach(() => env?.close())

const agent = (name: string, config = fake, worktree = false) => env.core.createAgent({ projectId: env.project.id, name, provider: 'custom', config, worktree })
const sh = (cmd: string): string => execFileSync('/bin/sh', ['-c', cmd], { cwd: env.dir, encoding: 'utf8' })
const makeRepo = (): void => {
  writeFileSync(join(env.dir, 'a.txt'), '1\n2\n3\n')
  sh('git init -q -b main && git -c user.name=t -c user.email=t@t add . && git -c user.name=t -c user.email=t@t commit -qm ilk && git config user.name t && git config user.email t@t')
}

it('izin verilen düzenleme yazılır, kaydedilir, incelenir ve geri alınır', async () => {
  env = await setup()
  const a = await agent('Bir')
  env.core.agents.prompt(a.id, { text: steps({ say: 'merhaba' }, { write: 'yeni.txt', text: 'içerik\n' }) })
  expect(await env.settled(a.id)).toBe('done')
  expect(env.requests).toHaveLength(1)
  expect(env.text(a.id)).toBe('merhaba')
  const [change] = env.core.changes(env.project.id)
  expect(change).toMatchObject({ path: 'yeni.txt', status: 'added', attribution: 'tool', state: 'open' })
  expect(await env.core.changeDiff(change.id)).toMatchObject({ before: '', after: 'içerik\n' })
  expect(await env.core.revertChanges([change.id])).toEqual({ reverted: ['yeni.txt'], failed: [] })
  expect(existsSync(join(env.dir, 'yeni.txt'))).toBe(false)
  expect(existsSync(join(env.dir, '.git'))).toBe(false)
})

it('reddedilen düzenleme yazılmaz; salt okunur modda hiç sorulmaz', async () => {
  env = await setup(() => 'deny')
  const a = await agent('Bir')
  env.core.agents.prompt(a.id, { text: steps({ write: 'x.txt', text: 'x' }) })
  await env.settled(a.id)
  env.core.agents.update(a.id, { config: { mode: 'readonly' } })
  env.core.agents.prompt(a.id, { text: steps({ write: 'y.txt', text: 'x' }) })
  await env.settled(a.id)
  expect(env.requests).toHaveLength(1)
  expect(existsSync(join(env.dir, 'x.txt')) || existsSync(join(env.dir, 'y.txt'))).toBe(false)
  expect(env.core.permissionLog(env.project.id).map((l) => [l.decision, l.by])).toEqual([['deny', 'policy'], ['deny', 'user']])
})

it('bu oturum izni tekrar sormaz', async () => {
  env = await setup(() => 'session')
  const a = await agent('Bir')
  env.core.agents.prompt(a.id, { text: steps({ write: 'x.txt', text: '1' }, { write: 'y.txt', text: '2' }) })
  await env.settled(a.id)
  expect(env.requests).toHaveLength(1)
  expect(readFileSync(join(env.dir, 'y.txt'), 'utf8')).toBe('2')
})

it('ajanlar eş zamanlı çalışır; biri izin beklerken diğeri biter', async () => {
  env = await setup(() => null)
  const all = await Promise.all(['A', 'B', 'C', 'D', 'E'].map((n) => agent(n)))
  env.core.agents.prompt(all[0].id, { text: steps({ write: 'bekle.txt', text: 'x' }) })
  for (const a of all.slice(1)) env.core.agents.prompt(a.id, { text: steps({ sleep: 400 }, { say: a.name }) })
  for (const a of all.slice(1)) expect(await env.settled(a.id)).toBe('done')
  expect(env.core.agents.runtime(all[0].id).status).toBe('waiting')
  await env.core.agents.stop(all[0].id)
  expect(await env.settled(all[0].id)).toBe('idle')
  expect(existsSync(join(env.dir, 'bekle.txt'))).toBe(false)
})

it('durdurma ve kuyruk', async () => {
  env = await setup()
  const a = await agent('Bir')
  env.core.agents.prompt(a.id, { text: steps({ sleep: 800 }, { say: 'olmamalı' }) })
  env.core.agents.prompt(a.id, { text: steps({ say: 'kuyruk' }) })
  await new Promise((r) => setTimeout(r, 400))
  await env.core.agents.stop(a.id)
  expect(await env.settled(a.id)).toBe('idle')
  expect(env.text(a.id)).toBe('')
})

it('aynı dosyayı düzenleyen ikinci ajan için kilit kapalıyken çakışma sorulur', async () => {
  env = await setup((r) => (r.reasons.length ? 'deny' : 'once'))
  env.core.updateProject(env.project.id, { folderLocks: false })
  const config = { ...fake, mode: 'edit' as const }
  const [a, b] = [await agent('A', config), await agent('B', config)]
  env.core.agents.prompt(a.id, { text: steps({ write: 'ortak.txt', text: 'A' }, { sleep: 2500 }) })
  await expect.poll(() => existsSync(join(env.dir, 'ortak.txt')), { timeout: 5000 }).toBe(true)
  env.core.agents.prompt(b.id, { text: steps({ write: 'ortak.txt', text: 'B' }) })
  await Promise.all([env.settled(a.id), env.settled(b.id)])
  expect(env.requests).toHaveLength(1)
  expect(env.requests[0].reasons[0]).toContain('A de düzenliyor')
  expect(readFileSync(join(env.dir, 'ortak.txt'), 'utf8')).toBe('A')
})

it('eş zamanlı turlarda değişiklik doğru ajana yazılır', async () => {
  env = await setup()
  const config = { ...fake, mode: 'auto' as const }
  const [a, b] = [await agent('A', config), await agent('B', config)]
  env.core.agents.prompt(a.id, { text: steps({ write: 'a.txt', text: 'A' }, { sleep: 900 }) })
  env.core.agents.prompt(b.id, { text: steps({ write: 'b.txt', text: 'B' }, { sleep: 900 }) })
  await Promise.all([env.settled(a.id), env.settled(b.id)])
  const changes = env.core.changes(env.project.id).map((c) => [c.agentId, c.path])
  expect(changes).toHaveLength(2)
  expect(changes).toContainEqual([a.id, 'a.txt'])
  expect(changes).toContainEqual([b.id, 'b.txt'])
})

it('Seatbelt izin sormadan proje dışına yazmayı ve yasaklı okumayı engeller', async () => {
  env = await setup()
  const target = join(homedir(), `agentdock-seatbelt-${process.pid}.txt`)
  const a = await agent('Kaçak')
  env.core.agents.prompt(a.id, { text: steps({ write: target, text: 'x', silent: true }) })
  await env.settled(a.id)
  expect(existsSync(target)).toBe(false)
  expect(env.text(a.id)).toContain('EPERM')
  writeFileSync(join(env.dir, 'gizli.txt'), 'sır')
  const w = wrap('/bin/cat', [join(env.dir, 'gizli.txt')], [env.dir], [join(env.dir, 'gizli.txt')])
  expect(() => execFileSync(w.command, w.args, { stdio: 'pipe' })).toThrow(/not permitted/)
})

it('worktree: ayrı klasörde çalışır, commit edilir, birleştirilir', async () => {
  env = await setup()
  makeRepo()
  const a = await agent('Dal İşi', { ...fake, mode: 'auto' }, true)
  const wt = a.config.worktree!
  env.core.agents.prompt(a.id, { text: steps({ write: 'dal.txt', text: 'dal' }) })
  await env.settled(a.id)
  expect(existsSync(join(env.dir, 'dal.txt'))).toBe(false)
  await expect(env.core.mergeWorktree(a.id)).rejects.toThrow('commit')
  await expect(env.core.removeAgent(a.id)).rejects.toThrow('commit edilmemiş')
  await git.commit(wt.path, ['dal.txt'], 'dal işi')
  expect((await env.core.mergeWorktree(a.id)).merged).toBe(true)
  expect(readFileSync(join(env.dir, 'dal.txt'), 'utf8')).toBe('dal')
  await env.core.removeAgent(a.id)
  expect(existsSync(wt.path)).toBe(false)
})

it('çakışan worktree birleştirmesi geri alınır', async () => {
  env = await setup()
  makeRepo()
  const a = await agent('Dal', fake, true)
  writeFileSync(join(a.config.worktree!.path, 'a.txt'), 'dal\n')
  await git.commit(a.config.worktree!.path, ['a.txt'], 'dal')
  writeFileSync(join(env.dir, 'a.txt'), 'ana\n')
  await git.commit(env.dir, ['a.txt'], 'ana')
  const result = await env.core.mergeWorktree(a.id)
  expect(result.merged).toBe(false)
  expect(result.message).toContain('a.txt')
  expect((await git.status(env.dir)).files).toEqual([])
})

it('git: durum, seçili commit, geri alma', async () => {
  env = await setup()
  makeRepo()
  writeFileSync(join(env.dir, 'a.txt'), 'değişti\n')
  writeFileSync(join(env.dir, 'çift ad.txt'), 'yeni\n')
  expect((await git.status(env.dir)).files).toEqual([{ path: 'a.txt', status: 'modified' }, { path: 'çift ad.txt', status: 'untracked' }])
  expect(await git.diff(env.dir, 'a.txt')).toMatchObject({ before: '1\n2\n3\n', after: 'değişti\n' })
  const c = await git.commit(env.dir, ['çift ad.txt'], 'ekle')
  expect((await git.status(env.dir)).files.map((f) => f.path)).toEqual(['a.txt'])
  await git.discard(env.dir, ['a.txt'], async () => {})
  expect(readFileSync(join(env.dir, 'a.txt'), 'utf8')).toBe('1\n2\n3\n')
  await git.revertCommit(env.dir, c.hash)
  expect(existsSync(join(env.dir, 'çift ad.txt'))).toBe(false)
  expect(await git.log(env.dir)).toHaveLength(3)
})

it('sonradan değişen dosyada geri alma diğer satırları korur, çakışırsa dokunmaz', async () => {
  env = await setup()
  const lines = (edit: Record<number, string>): string => Array.from({ length: 20 }, (_, i) => edit[i] ?? `satır ${i}`).join('\n') + '\n'
  writeFileSync(join(env.dir, 'f.txt'), lines({}))
  const a = await agent('A', { ...fake, mode: 'auto' })
  env.core.agents.prompt(a.id, { text: steps({ write: 'f.txt', text: lines({ 2: 'AJAN' }) }) })
  await env.settled(a.id)
  const [change] = env.core.changes(env.project.id)
  writeFileSync(join(env.dir, 'f.txt'), lines({ 2: 'BAŞKA' }))
  expect((await env.core.revertChanges([change.id])).failed).toHaveLength(1)
  expect(readFileSync(join(env.dir, 'f.txt'), 'utf8')).toBe(lines({ 2: 'BAŞKA' }))
  writeFileSync(join(env.dir, 'f.txt'), lines({ 2: 'AJAN', 17: 'KULLANICI' }))
  expect((await env.core.revertChanges([change.id])).reverted).toEqual(['f.txt'])
  expect(readFileSync(join(env.dir, 'f.txt'), 'utf8')).toBe(lines({ 17: 'KULLANICI' }))
})

it('dosya yazma: eski sürümün üzerine yazmaz', async () => {
  env = await setup()
  writeFileSync(join(env.dir, 'a.txt'), '1')
  const f = await files.read(env.dir, 'a.txt')
  await new Promise((r) => setTimeout(r, 20))
  writeFileSync(join(env.dir, 'a.txt'), '2')
  await expect(files.write(env.dir, 'a.txt', '3', f.mtime)).rejects.toThrow('STALE')
  await files.write(env.dir, 'a.txt', '3', null)
  expect(readFileSync(join(env.dir, 'a.txt'), 'utf8')).toBe('3')
})

it('sohbet geçmişi ve oturum yeniden açılışta korunur', async () => {
  env = await setup()
  const a = await agent('A')
  env.core.agents.prompt(a.id, { text: steps({ say: 'ilk' }) })
  await env.settled(a.id)
  const first = env.core.agents.get(a.id).chatId
  env.core.agents.newChat(a.id)
  expect(env.core.agents.items(a.id)).toEqual([])
  env.core.agents.selectChat(a.id, first)
  expect(env.text(a.id)).toBe('ilk')
  expect(env.core.agents.chats(a.id).find((c) => c.id === first)?.sessionId).toBe('s1')
  env.core.agents.prompt(a.id, { text: steps({ say: 'sürdü' }) })
  expect(await env.settled(a.id)).toBe('done')
  expect(env.core.agents.items(a.id).filter((i) => i.kind === 'notice')).toEqual([])
})

it('tek seferlik özel CLI', async () => {
  env = await setup()
  const a = await agent('Kedi', { ...baseConfig, custom: { command: '/bin/cat', args: [], protocol: 'oneshot' } })
  env.core.agents.prompt(a.id, { text: 'şu metin' })
  expect(await env.settled(a.id)).toBe('done')
  expect(env.text(a.id)).toBe('şu metin')
})
