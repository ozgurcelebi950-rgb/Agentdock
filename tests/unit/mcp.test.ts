import { afterEach, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { fake, setup, steps } from '../helpers'

let env: Awaited<ReturnType<typeof setup>>
const clients: Client[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close()
  await env.close()
})

async function connect(agentId: string) {
  const { url, token } = env.core.mcp.credentials(agentId)!
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  clients.push(client)
  return async (name: string, args: Record<string, unknown> = {}): Promise<string> =>
    ((await client.callTool({ name, arguments: args })) as any).content[0].text
}
const pair = async () => {
  const make = (name: string) => env.core.createAgent({ projectId: env.project.id, name, provider: 'custom', config: fake })
  return [await make('Ada'), await make('Bora')]
}

it('belirteçsiz, tarayıcıdan veya yanlış host ile gelen istek reddedilir', async () => {
  env = await setup()
  const [a] = await pair()
  const { url, token } = env.core.mcp.credentials(a.id)!
  expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(401)
  expect((await fetch(url, { method: 'POST', body: '{}', headers: { authorization: `Bearer ${token}`, origin: 'https://kotu.example' } })).status).toBe(403)
  expect((await fetch(url.replace('127.0.0.1', 'localhost'), { method: 'POST', body: '{}', headers: { authorization: `Bearer ${token}` } }).catch(() => ({ status: 403 }))).status).toBe(403)
})

it('yardım isteği onay bekler; onaylanınca alıcı çalışır ve yanıt döner', async () => {
  env = await setup()
  const [a, b] = await pair()
  const ada = await connect(a.id)
  const sent = JSON.parse(await ada('request_help', { to: 'bora', request: steps({ say: 'cevap 42' }) }))
  expect(sent.state).toContain('approval')
  expect(env.core.agents.isBusy(b.id)).toBe(false)
  expect(await ada('wait_for_reply', { id: sent.id, seconds: 1 })).toContain('pending')
  const waiting = ada('wait_for_reply', { id: sent.id, seconds: 20 })
  env.core.comms.decide(sent.id, true)
  expect(await waiting).toBe('cevap 42')
  expect(env.core.comms.get(sent.id)?.state).toBe('answered')
})

it('reddedilen istek alıcıyı çalıştırmaz', async () => {
  env = await setup()
  const [a, b] = await pair()
  const ada = await connect(a.id)
  const sent = JSON.parse(await ada('request_help', { to: 'Bora', request: 'x' }))
  env.core.comms.decide(sent.id, false)
  expect(await ada('wait_for_reply', { id: sent.id, seconds: 5 })).toContain('rejected')
  expect(env.core.agents.items(b.id)).toEqual([])
})

it('bilgi mesajı kimseyi çalıştırmaz, sonraki isteğe eklenir; hafıza paylaşılır', async () => {
  env = await setup()
  const [a, b] = await pair()
  const ada = await connect(a.id)
  const bora = await connect(b.id)
  await ada('send_message', { to: 'Bora', message: 'port 3000' })
  await ada('memory_set', { key: 'db', value: 'postgres' })
  expect(env.core.agents.isBusy(b.id)).toBe(false)
  expect(JSON.parse(await bora('project_context')).memory).toEqual({ db: 'postgres' })
  env.core.agents.prompt(b.id, { text: steps({ say: 'ok' }) })
  await env.settled(b.id)
  expect(env.core.agents.items(b.id).some((i) => i.kind === 'notice' && i.text.includes('1 mesaj'))).toBe(true)
  expect(JSON.parse(await bora('read_messages'))).toEqual([])
})

it('otomatik iletim derinlik sınırında yeniden onaya düşer', async () => {
  env = await setup()
  const [a, b] = await pair()
  env.core.updateProject(env.project.id, { delivery: 'auto' })
  const send = (from: string, to: string) => env.core.comms.send({ projectId: env.project.id, from, to, kind: 'help', body: steps({ sleep: 50 }) })
  let [from, to] = [a.id, b.id]
  const states: string[] = []
  for (let i = 0; i < 4; i++) {
    const m = send(from, to)
    states.push(m.state)
    env.core.comms.turnStarted(to, m.id)
    ;[from, to] = [to, from]
  }
  expect(states.at(-1)).toBe('pending')
  expect(states[0]).not.toBe('pending')
  await Promise.all([env.settled(a.id), env.settled(b.id)])
})
