import { afterEach, expect, it } from 'vitest'
import { finishedNotice } from '../../src/main/notice'
import { fake, setup, steps } from '../helpers'

let env: Awaited<ReturnType<typeof setup>> | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})
const agent = (config = fake) => env!.core.createAgent({ projectId: env!.project.id, name: 'Ada', provider: 'custom', config })
const finished = () => env!.events.filter((e) => e.type === 'finished')

it('tur bitince bir kez haber verir', async () => {
  env = await setup()
  const a = await agent()
  env.core.agents.prompt(a.id, { text: steps({ say: 'hazır' }) })
  await env.settled(a.id)
  expect(finished()).toEqual([{ type: 'finished', agentId: a.id, projectId: env.project.id, ok: true, text: 'hazır' }])
})

it('sırada mesaj varken değil, sonuncusu bitince haber verir', async () => {
  env = await setup()
  const a = await agent()
  env.core.agents.prompt(a.id, { text: steps({ say: 'bir' }, { sleep: 100 }) })
  env.core.agents.prompt(a.id, { text: steps({ say: 'iki' }) })
  await env.settled(a.id)
  expect(finished()).toMatchObject([{ text: 'iki' }])
})

it('kullanıcı durdurunca haber vermez', async () => {
  env = await setup()
  const a = await agent()
  env.core.agents.prompt(a.id, { text: steps({ sleep: 400 }, { say: 'x' }) })
  await new Promise((r) => setTimeout(r, 200))
  await env.core.agents.stop(a.id)
  await env.settled(a.id)
  expect(finished()).toEqual([])
})

it('hata ile biten turu hata olarak bildirir', async () => {
  env = await setup()
  const a = await agent({ ...fake, custom: { command: '/yok/boyle-komut', args: [], protocol: 'acp' } })
  env.core.agents.prompt(a.id, { text: 'selam' })
  expect(await env.settled(a.id)).toBe('error')
  expect(finished()).toMatchObject([{ ok: false, text: expect.stringContaining('Komut bulunamadı') }])
})

it('bildirim metni', () => {
  expect(finishedNotice('Ada', 'fener', { ok: true, text: '## Bitti\n\n`build` **geçti**.' })).toEqual({ title: 'Ada işini bitirdi', body: 'fener: Bitti build geçti.' })
  expect(finishedNotice('Ada', 'fener', { ok: false, text: 'Bağlantı koptu' })).toEqual({ title: 'Ada hata verdi', body: 'fener: Bağlantı koptu' })
  expect(finishedNotice('Ada', 'fener', { ok: true, text: ' ' }).body).toBe('fener')
  expect(finishedNotice('Ada', 'f', { ok: true, text: 'x'.repeat(500) }).body.length).toBe(200)
})
