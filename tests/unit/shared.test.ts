import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, expect, it } from 'vitest'
import { fake, setup } from '../helpers'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
let env: Awaited<ReturnType<typeof setup>>
const clients: Client[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close()
  await env.close()
})

async function agent(name: string, worktree = false) {
  const a = await env.core.createAgent({ projectId: env.project.id, name, provider: 'custom', config: fake, worktree })
  const { url, token } = env.core.mcp.credentials(a.id)!
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  clients.push(client)
  return async (tool: string, args: object = {}): Promise<{ content: any[]; isError?: boolean }> => (await client.callTool({ name: tool, arguments: args as Record<string, unknown> })) as any
}

it('bir ajanın bıraktığı görseli diğeri görür; metin ve asıl dosya da erişilebilir', async () => {
  env = await setup()
  const [ada, bora] = [await agent('Ada'), await agent('Bora')]
  writeFileSync(join(env.dir, 'kedi.png'), PNG)
  writeFileSync(join(env.dir, 'not.md'), 'mavi kedi')
  expect((await ada('share_file', { path: 'kedi.png', to: 'Bora', note: 'bir kedi' })).content[0].text).toContain('"kedi.png" is now in Liman')
  await ada('share_file', { path: 'not.md' })
  const list = JSON.parse((await bora('list_shared_files')).content[0].text)
  expect(list.find((f: any) => f.name === 'kedi.png')).toMatchObject({ from: 'Ada', to: 'Bora', note: 'bir kedi', image: true })
  const image = await bora('read_shared_file', { name: 'kedi.png' })
  expect(image.content[1]).toEqual({ type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' })
  expect(image.content[0].text).toContain(join(env.core.shared.path(env.project.id), 'kedi.png'))
  expect((await bora('read_shared_file', { name: 'not.md' })).content[0].text).toContain('mavi kedi')
  expect(env.events.some((e) => e.type === 'shared')).toBe(true)
})

it('aynı ad üzerine yazmaz; uzantısı yanlış görselin türü içerikten bulunur; büyük görsel küçültülür', async () => {
  env = await setup()
  const ada = await agent('Ada')
  writeFileSync(join(env.dir, 'a.jpg'), PNG)
  await ada('share_file', { path: 'a.jpg' })
  expect((await ada('share_file', { path: 'a.jpg' })).content[0].text).toContain('"a 2.jpg"')
  expect((await ada('read_shared_file', { name: 'a.jpg' })).content[1].mimeType).toBe('image/png')
  const big = join(env.dir, 'big.bmp')
  execFileSync('/usr/bin/sips', ['-s', 'format', 'bmp', '-z', '2400', '3000', join(env.dir, 'a.jpg'), '--out', big], { stdio: 'ignore' })
  expect(statSync(big).size).toBeGreaterThan(5_000_000)
  await ada('share_file', { path: 'big.bmp' })
  const { mime, data } = await env.core.shared.image(env.project.id, 'big.bmp', 1568, 1_500_000)
  expect(mime).toBe('image/jpeg')
  expect(data.length).toBeLessThan(1_500_000)
})

it('yasaklı, proje dışı ve giriş bilgisi dosyaları paylaşılamaz; klasörün dışı okunamaz', async () => {
  env = await setup()
  const ada = await agent('Ada')
  writeFileSync(join(env.dir, 'gizli.txt'), 'x')
  env.core.saveSettings({ deniedPaths: [join(env.dir, 'gizli.txt')] })
  symlinkSync('/etc/hosts', join(env.dir, 'bag.txt'))
  for (const path of ['gizli.txt', 'bag.txt', '/etc/hosts', join(homedir(), '.gemini/projects.json'), join(homedir(), '.codex/auth.json'), '.']) {
    expect((await ada('share_file', { path })).isError, path).toBe(true)
  }
  expect(await env.core.shared.list(env.project.id)).toEqual([])
  symlinkSync('/etc/hosts', join(env.core.shared.path(env.project.id), 'bag.txt'))
  for (const name of ['../../agentdock.db', 'bag.txt', 'yok.png']) expect((await ada('read_shared_file', { name })).isError, name).toBe(true)
})

it('elle bırakılan ve kullanıcının eklediği dosyalar listelenir; proje çıkarılınca klasör çöpe gider', async () => {
  env = await setup()
  await env.core.shared.add(env.project.id, new Uint8Array(PNG), { name: '../x/resim.png', author: 'Kullanıcı' })
  const dir = env.core.shared.path(env.project.id)
  mkdirSync(join(dir, 'alt'))
  writeFileSync(join(dir, 'elle.txt'), 'x')
  const files = await env.core.shared.list(env.project.id)
  expect(files.map((f) => [f.name, f.author]).sort()).toEqual([['elle.txt', undefined], ['resim.png', 'Kullanıcı']])
  expect(readFileSync(join(dir, 'resim.png')).equals(PNG)).toBe(true)
  await env.core.removeProject(env.project.id)
  expect([existsSync(dir), env.trashed]).toEqual([false, [dir]])
})

it('metin dosyasız bırakılır; alıcı kısa adla bulunur, belirsizse sorulur', async () => {
  env = await setup()
  const ada = await agent('Ada')
  await agent('Antigravity (Gemini)')
  await ada('share_file', { content: 'özet', name: 'özet.md', to: 'gemini' })
  expect((await env.core.shared.list(env.project.id))[0]).toMatchObject({ name: 'özet.md', author: 'Ada', to: 'Antigravity (Gemini)' })
  expect((await ada('share_file', { path: 'a', content: 'b' })).isError).toBe(true)
  await agent('Gemini 2')
  const result = await ada('request_help', { to: 'Gemini', request: 'x' })
  expect([result.isError, result.content[0].text]).toEqual([true, expect.stringContaining('birden fazla ajana uyuyor')])
})

it('ortak yerin adı değişince ajanlara yeni ad verilir', async () => {
  env = await setup()
  await agent('Ada')
  expect(clients[0].getInstructions()).toContain('called "Liman"')
  env.core.saveSettings({ hubName: 'Meydan' })
  await agent('Bora')
  expect(clients[1].getInstructions()).toContain('called "Meydan"')
  expect((await clients[1].listTools()).tools.find((t) => t.name === 'share_file')!.description).toContain('"Meydan"')
})
