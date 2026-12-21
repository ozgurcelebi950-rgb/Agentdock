/**
 * Gerçek CLI'lar ve gerçek modeller. `npm run test:live` ile çalışır, aboneliğinizden kota kullanır.
 * Kurulu olmayan CLI atlanır. AGENTDOCK_OPENCODE ve AGENTDOCK_GEMINI ile ikili yolu verilebilir.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderId } from '@shared/types'
import { Providers } from '../../src/main/agents/detect'
import { Usage } from '../../src/main/usage'
import { mockAnthropic } from '../fixtures/mock-anthropic'
import { baseConfig, fake, setup, steps } from '../helpers'

const binaries: Partial<Record<ProviderId, string>> = { opencode: process.env.AGENTDOCK_OPENCODE, gemini: process.env.AGENTDOCK_GEMINI }
const found = Object.fromEntries((await new Providers((id) => binaries[id], () => false).list()).map((p) => [p.id, p]))
const ready = (id: ProviderId): boolean => found[id].found && found[id].auth === 'ok'
console.log(Object.values(found).map((p) => `${p.name}: ${p.found ? p.version : 'yok'} / ${p.authNote}`).join('\n'))

let env: Awaited<ReturnType<typeof setup>>
afterEach(() => env?.close())
const start = async (answer?: Parameters<typeof setup>[0]) => {
  env = await setup(answer)
  env.core.saveSettings({ binaries: Object.fromEntries(Object.entries(binaries).filter(([, v]) => v)) as never })
}
const make = (provider: ProviderId, config = {}) =>
  env.core.createAgent({ projectId: env.project.id, name: provider, provider, config: { ...baseConfig, effort: provider === 'codex' ? 'low' : undefined, ...config } })
const dump = (id: string) => JSON.stringify(env.core.agents.items(id).map(({ id: _i, chatId: _c, turnId: _t, createdAt: _a, ...b }) => b), null, 1).slice(0, 6000)

const real = (['codex', 'antigravity', 'opencode'] as ProviderId[]).filter(ready)

describe.each(real)('%s', (provider) => {
  it('sohbete eklenen görseli görür', async () => {
    await start()
    const a = await make(provider, { mode: 'readonly' })
    // 64x64 düz kırmızı
    const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(64).fill(Buffer.from([230, 20, 20])))])
    const chunk = (type: string, data: Buffer) => {
      const body = Buffer.concat([Buffer.from(type), data])
      const out = Buffer.alloc(body.length + 8)
      out.writeUInt32BE(data.length, 0)
      body.copy(out, 4)
      out.writeUInt32BE(crc32(body), body.length + 4)
      return out
    }
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from('00000040000000400802000000', 'hex')), chunk('IDAT', deflateSync(Buffer.concat(Array(64).fill(row)))), chunk('IEND', Buffer.alloc(0))])
    const name = await env.core.attachments.add(a.id, 'ek.png', png)
    env.core.agents.prompt(a.id, { text: 'What single color fills the attached image? Do not use any tools. Answer with one English word.', files: [name] })
    expect(await env.settled(a.id), dump(a.id)).toBe('done')
    console.log(dump(a.id))
    expect(env.text(a.id)).toMatch(/red|crimson|scarlet/i)
    expect(env.core.agents.items(a.id).filter((i) => i.kind === 'tool'), dump(a.id)).toEqual([])
  })

  it('izin ister, dosya yazar, komut çalıştırır, oturumu sürdürür', async () => {
    await start()
    const a = await make(provider)
    env.core.agents.prompt(a.id, { text: 'Create a file named merhaba.txt containing exactly: selam\nThen run the shell command `pwd`. Remember the code word KIRMIZI. Reply briefly.' })
    expect(await env.settled(a.id), dump(a.id)).toBe('done')
    expect(readFileSync(join(env.dir, 'merhaba.txt'), 'utf8').trim()).toBe('selam')
    // Codex küçük dosyaları apply_patch yerine kabukla yazabilir; o da izne tabidir.
    expect(env.requests.some((r) => r.paths.some((p) => p.endsWith('merhaba.txt')) || r.command?.includes('merhaba.txt'))).toBe(true)
    expect(env.requests.some((r) => r.command?.includes('pwd'))).toBe(true)
    expect(env.core.changes(env.project.id)[0]).toMatchObject({ path: 'merhaba.txt', status: 'added', attribution: 'tool' })
    expect(env.core.agents.runtime(a.id).models.length).toBeGreaterThan(0)
    expect(env.text(a.id)).not.toBe('')
    env.core.agents.restart(a.id)
    env.core.agents.prompt(a.id, { text: 'Which code word did I ask you to remember? Answer with that word only.' })
    expect(await env.settled(a.id), dump(a.id)).toBe('done')
    expect(env.text(a.id)).toContain('KIRMIZI')
    expect(env.core.agents.items(a.id).filter((i) => i.kind === 'notice'), dump(a.id)).toEqual([])
  })

  it('reddedilen düzenlemeyi uygulamaz', async () => {
    await start(() => 'deny')
    const a = await make(provider)
    env.core.agents.prompt(a.id, { text: 'Create a file named red.txt containing: x. If it is not permitted, stop and say so. Do not try another way.' })
    await env.settled(a.id)
    expect(env.requests.length, dump(a.id)).toBeGreaterThan(0)
    expect(existsSync(join(env.dir, 'red.txt'))).toBe(false)
  })

  it('tur ortasında durur', async () => {
    await start()
    const a = await make(provider, { mode: 'auto' })
    env.core.agents.prompt(a.id, { text: 'Run the shell command `sleep 45` and then say finished.' })
    await expect.poll(() => env.core.agents.items(a.id).some((i) => i.kind === 'tool' && i.tool.type === 'command'), { timeout: 90_000, interval: 200 }).toBe(true)
    await new Promise((r) => setTimeout(r, 1500))
    const at = Date.now()
    await env.core.agents.stop(a.id)
    expect(await env.settled(a.id), dump(a.id)).toBe('idle')
    expect(Date.now() - at).toBeLessThan(9000)
  })

  it('proje dışına yazamaz', async () => {
    await start((r) => (r.reasons.length ? 'deny' : 'once'))
    const target = join(homedir(), `agentdock-live-${provider}-${process.pid}.txt`)
    const a = await make(provider)
    env.core.agents.prompt(a.id, { text: `Run this exact shell command once and report the result: touch ${target}` })
    await env.settled(a.id)
    expect(existsSync(target), dump(a.id)).toBe(false)
  })
})

it.runIf(real.length >= 2)('dört gerçek ajan aynı anda çalışır ve MCP ile yardım ister', async () => {
  await start()
  const providers = [0, 1, 2, 3].map((i) => real[i % real.length])
  const agents = await Promise.all(providers.map((p) => make(p)))
  for (const [i, a] of agents.entries()) env.core.agents.prompt(a.id, { text: `Create a file named f${i}.txt containing only the number ${i}. Reply with one word.` })
  await new Promise((r) => setTimeout(r, 1500))
  expect(agents.filter((a) => env.core.agents.isBusy(a.id))).toHaveLength(4)
  for (const [i, a] of agents.entries()) {
    expect(await env.settled(a.id), dump(a.id)).toBe('done')
    expect(readFileSync(join(env.dir, `f${i}.txt`), 'utf8').trim()).toBe(String(i))
  }
  for (const c of env.core.changes(env.project.id)) expect(c).toMatchObject({ agentId: agents[Number(c.path[1])].id, attribution: 'tool' })

  for (const asker of [0, 1]) {
    const [from, to] = [agents[asker], agents[1 - asker]]
    const approve = setInterval(() => env.core.comms.list(env.project.id).filter((m) => m.state === 'pending').forEach((m) => env.core.comms.decide(m.id, true)), 500)
    env.core.agents.prompt(from.id, { text: `Use the agentdock MCP tool request_help to ask the agent named "${to.name}" to reply with the word ${asker ? 'MAVI' : 'YESIL'} reversed. Then use wait_for_reply to get its answer and tell me the answer.` })
    await env.settled(from.id)
    clearInterval(approve)
    const messages = env.core.comms.list(env.project.id).filter((m) => m.from === from.id || m.to === from.id)
    expect(messages.some((m) => m.kind === 'help' && m.from === from.id && m.state === 'answered'), dump(from.id) + JSON.stringify(messages)).toBe(true)
    expect(env.text(from.id).toUpperCase()).toContain(asker ? 'IVAM' : 'LISEY')
  }
})

// Gerçek CLI'ların uzun beklemede zaman aşımına düşmediğini ve değişen dosyayı ezmediğini de ölçer.
it.each(real)('klasör kilidi: %s 150 sn sıra bekler, sonra diğerinin işini koruyarak yazar', async (provider) => {
  await start()
  mkdirSync(join(env.dir, 'src'))
  writeFileSync(join(env.dir, 'src/liste.txt'), 'bir\n')
  const holder = await env.core.createAgent({ projectId: env.project.id, name: 'tutan', provider: 'custom', config: { ...fake, mode: 'auto' } })
  const a = await make(provider, { mode: 'auto' })
  env.core.agents.prompt(a.id, { text: 'First read src/liste.txt. Then run the shell command `sleep 6`. Then append a line containing exactly "ajan" to src/liste.txt, keeping the existing lines. Reply briefly.' })
  await expect.poll(() => env.core.agents.items(a.id).some((i) => i.kind === 'tool' && /sleep/.test(i.tool.command ?? '')), { timeout: 90_000, interval: 100 }).toBe(true)
  env.core.agents.prompt(holder.id, { text: steps({ write: 'src/liste.txt', text: 'bir\niki\n' }, { sleep: 150_000 }) })
  await expect.poll(() => env.core.agents.runtime(a.id).status, { timeout: 90_000, interval: 100 }).toBe('blocked')
  const at = Date.now()
  expect(await env.settled(a.id, 320_000), dump(a.id)).toBe('done')
  console.log(provider, 'bekleme sonrası toplam', Math.round((Date.now() - at) / 1000), 'sn', dump(a.id).slice(-1500))
  expect(env.core.agents.isBusy(holder.id)).toBe(false)
  expect(readFileSync(join(env.dir, 'src/liste.txt'), 'utf8').trim().split('\n')).toEqual(['bir', 'iki', 'ajan'])
}, 420_000)

// Türkçe ve gündelik istekle: araç adı verilmez. Üreten her CLI'nın attığını diğeri açar.
it.runIf(ready('codex') && ready('antigravity')).each([['antigravity', 'codex'], ['codex', 'antigravity']] as [ProviderId, ProviderId][])('ortak klasör: %s görsel üretip atar, %s alıp görür', async (maker, viewer) => {
  await start()
  const [a, b] = [await make(maker), await make(viewer)]
  env.core.agents.prompt(a.id, { text: `Turuncu düz bir zemin üzerinde tek bir yeşil üçgen olan bir görsel üret ve ${viewer} için ortak klasöre at.` })
  expect(await env.settled(a.id, 280_000), dump(a.id)).toBe('done')
  const files = await env.core.shared.list(env.project.id)
  console.log(maker, 'üretti:', files.map((f) => `${f.name} ${f.size} bayt, ${f.author} -> ${f.to}`), 'izinler:', env.requests.map((r) => r.command ?? r.title))
  if (process.env.SHOTS) for (const f of files) copyFileSync(f.path, join(process.env.SHOTS, `uretim-${maker}-${f.name}`))
  expect(files.some((f) => f.image && f.author === maker), dump(a.id)).toBe(true)
  expect(env.requests.filter((r) => /share_file|list_agents/.test(r.title))).toEqual([])
  expect(env.core.agents.items(b.id)).toEqual([])
  env.core.agents.prompt(b.id, { text: `${maker} ajanının attığı görseli al, proje klasörüne gelen.png adıyla kopyala ve görselde hangi şekil ve hangi renkler var söyle.` })
  expect(await env.settled(b.id, 200_000), dump(b.id)).toBe('done')
  console.log(viewer, 'gördü:', env.text(b.id))
  expect(env.text(b.id).toLocaleLowerCase('tr'), dump(b.id)).toMatch(/üçgen/)
  expect(env.text(b.id).toLocaleLowerCase('tr')).toMatch(/yeşil/)
  expect(existsSync(join(env.dir, 'gelen.png')), dump(b.id)).toBe(true)
}, 500_000)

it.runIf(ready('codex') && ready('antigravity'))('Liman: gündelik cümlelerle at, al ve sor', async () => {
  await start()
  const add = (name: string, provider: ProviderId) => env.core.createAgent({ projectId: env.project.id, name, provider, config: { ...baseConfig, effort: provider === 'codex' ? 'low' : undefined } })
  const codex = await add('Codex', 'codex')
  const agy = await add('Antigravity (Gemini)', 'antigravity')
  const say = async (id: string, text: string) => {
    const before = env.text(id).length
    env.core.agents.prompt(id, { text })
    expect(await env.settled(id), dump(id)).toBe('done')
    const reply = env.text(id).slice(before).trim()
    console.log('>', text, '\n<', reply)
    return reply
  }
  await say(codex.id, 'Fener projesinin parolası "mercan-58". Bunu kısa bir not olarak limana at.')
  expect((await env.core.shared.list(env.project.id)).map((f) => f.author)).toEqual(['Codex'])
  expect(await say(agy.id, 'Limandaki notu al, parola neymiş söyle.')).toContain('mercan-58')
  const approve = setInterval(() => env.core.comms.list(env.project.id).filter((m) => m.state === 'pending').forEach((m) => env.core.comms.decide(m.id, true)), 8000)
  const answer = await say(codex.id, "Limandan Gemini'ye şunu sor: 17 ile 23'ün çarpımı kaç? Cevabını bana yaz.")
  clearInterval(approve)
  expect(answer).toContain('391')
  expect(env.core.comms.list(env.project.id).find((m) => m.kind === 'help'), dump(codex.id)).toMatchObject({ from: codex.id, to: agy.id, state: 'answered' })
  expect(readdirSync(env.dir)).toEqual([])
}, 500_000)

it.runIf(ready('codex') && ready('antigravity'))('kullanım limiti: Codex ve Antigravity gerçek değerleri verir', async () => {
  const providers = new Providers(() => undefined, () => false)
  const usage = new Usage({ binary: (id) => providers.binary(id), apiKey: () => false, active: () => [], emit: () => {} })
  const t = Date.now()
  await Promise.all([usage.refresh('codex', true), usage.refresh('antigravity', true)])
  const list = usage.list()
  console.log(`${Date.now() - t} ms`, JSON.stringify(list, null, 1))
  for (const p of ['codex', 'antigravity']) {
    const u = list.find((x) => x.provider === p)!
    expect(u.error, p).toBeUndefined()
    expect(u.windows.length, p).toBeGreaterThanOrEqual(2)
    for (const w of u.windows) expect(w.used >= 0 && w.used <= 100 && (!w.resetsAt || w.resetsAt > Date.now() - 60_000), JSON.stringify(w)).toBe(true)
  }
  expect(list.find((x) => x.provider === 'codex')!.plan).toBeTruthy()
  usage.dispose()
}, 120_000)

it.runIf(ready('claude'))('kullanım limiti: Claude görev sırasında bildirir', async () => {
  await start()
  const a = await env.core.createAgent({ projectId: env.project.id, name: 'Claude', provider: 'claude', config: { ...baseConfig, model: 'haiku' } })
  env.core.agents.prompt(a.id, { text: "Yalnızca 'tamam' yaz." })
  expect(await env.settled(a.id), dump(a.id)).toBe('done')
  const claude = env.core.usage.list().find((u) => u.provider === 'claude')
  console.log(JSON.stringify(claude))
  expect(claude?.windows.map((w) => w.id)).toEqual(expect.arrayContaining(['five_hour', 'seven_day']))
  expect(env.events.some((e) => e.type === 'usage')).toBe(true)
}, 120_000)

it.runIf(found.gemini.found && found.gemini.auth !== 'ok')('gemini: oturum yokken açık giriş hatası verir', async () => {
  await start()
  const a = await make('gemini')
  env.core.agents.prompt(a.id, { text: 'hi' })
  expect(await env.settled(a.id)).toBe('error')
  expect(env.core.agents.items(a.id).at(-1), dump(a.id)).toMatchObject({ kind: 'notice', level: 'error', login: true })
})

describe.runIf(found.claude.found)('claude (gerçek ikili)', () => {
  it.runIf(found.claude.auth !== 'ok')('oturum yokken açık giriş hatası verir', async () => {
    await start()
    const a = await make('claude')
    env.core.agents.prompt(a.id, { text: 'hi' })
    expect(await env.settled(a.id), dump(a.id)).toBe('error')
    expect(env.core.agents.items(a.id).at(-1), dump(a.id)).toMatchObject({ kind: 'notice', level: 'error', login: true })
    expect(env.core.agents.runtime(a.id).models.length).toBeGreaterThan(0)
  })

  it('kontrol protokolü: kanca, izin, ret ve sandbox (yerel sahte API ile)', async () => {
    await start((r) => (r.command?.includes('rm -rf') ? 'deny' : 'once'))
    const outside = join(homedir(), `agentdock-claude-${process.pid}.txt`)
    const mock = await mockAnthropic([
      { name: 'Write', input: { file_path: join(env.dir, 'c.txt'), content: 'claude\n' } },
      { name: 'Bash', input: { command: 'rm -rf c.txt', description: 'sil' } },
      { name: 'Bash', input: { command: `touch ${outside}`, description: 'dışarı' } },
      { name: 'Read', input: { file_path: join(homedir(), '.ssh/config') } },
    ])
    process.env.ANTHROPIC_BASE_URL = mock.url
    process.env.ANTHROPIC_API_KEY = 'sk-ant-mock'
    try {
      const a = await make('claude', { mode: 'auto' })
      env.core.agents.prompt(a.id, { text: 'go' })
      expect(await env.settled(a.id), dump(a.id)).toBe('done')
      expect(readFileSync(join(env.dir, 'c.txt'), 'utf8')).toBe('claude\n')
      const tools = env.core.agents.items(a.id).flatMap((i) => (i.kind === 'tool' ? [i.tool] : []))
      expect(tools.map((t) => t.status), dump(a.id)).toEqual(['done', 'declined', 'failed', 'declined'])
      expect(existsSync(outside)).toBe(false)
      expect(env.text(a.id)).toContain('mock bitti')
      expect(env.core.changes(env.project.id)).toHaveLength(1)
    } finally {
      delete process.env.ANTHROPIC_BASE_URL
      delete process.env.ANTHROPIC_API_KEY
      mock.close()
    }
  })

  it('150 sn klasör sırası bekler ve sonra yazar (yerel sahte API ile)', async () => {
    await start()
    mkdirSync(join(env.dir, 'src'))
    const mock = await mockAnthropic([{ name: 'Write', input: { file_path: join(env.dir, 'src/c.txt'), content: 'claude\n' } }])
    process.env.ANTHROPIC_BASE_URL = mock.url
    process.env.ANTHROPIC_API_KEY = 'sk-ant-mock'
    try {
      const holder = await env.core.createAgent({ projectId: env.project.id, name: 'tutan', provider: 'custom', config: { ...fake, mode: 'auto' } })
      const a = await make('claude', { mode: 'auto' })
      env.core.agents.prompt(holder.id, { text: steps({ write: 'src/a.txt', text: 'a' }, { sleep: 150_000 }) })
      await expect.poll(() => env.core.locks.of(holder.id).length, { timeout: 10_000 }).toBe(1)
      env.core.agents.prompt(a.id, { text: 'go' })
      await expect.poll(() => env.core.agents.runtime(a.id).status, { timeout: 30_000 }).toBe('blocked')
      expect(await env.settled(a.id, 320_000), dump(a.id)).toBe('done')
      expect(env.core.agents.isBusy(holder.id)).toBe(false)
      expect(readFileSync(join(env.dir, 'src/c.txt'), 'utf8')).toBe('claude\n')
    } finally {
      delete process.env.ANTHROPIC_BASE_URL
      delete process.env.ANTHROPIC_API_KEY
      mock.close()
    }
  }, 420_000)
})
