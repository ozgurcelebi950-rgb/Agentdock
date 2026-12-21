import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { fake, setup } from '../helpers'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
let env: Awaited<ReturnType<typeof setup>>
afterEach(() => env?.close())

const start = async (...args: string[]) => {
  env = await setup()
  const custom = { ...fake.custom!, args: [...fake.custom!.args, ...args] }
  const a = await env.core.createAgent({ projectId: env.project.id, name: 'Bir', provider: 'custom', config: { ...fake, custom } })
  return { id: a.id, name: await env.core.attachments.add(a.id, 'ekran.png', PNG) }
}

it('eklenen görsel modele görsel olarak gider, sohbette kalır', async () => {
  const { id, name } = await start()
  env.core.agents.prompt(id, { text: '', files: [name] })
  expect(await env.settled(id)).toBe('done')
  expect(env.text(id)).toContain(`GÖRSEL image/png ${PNG.toString('base64')}`)
  expect(env.core.agents.items(id)[0]).toMatchObject({ kind: 'user', text: '', files: [name] })
  expect(env.core.agents.chats(id)[0].title).toBe('ekran.png')
})

it('görsel almayan CLI dosya yolunu görür', async () => {
  const { id, name } = await start('--kör')
  env.core.agents.prompt(id, { text: 'bak', files: [name] })
  expect(await env.settled(id)).toBe('done')
  expect(env.text(id)).not.toContain('GÖRSEL')
  expect(env.text(id)).toContain(join(env.core.attachments.path(id), name))
})

it('silinmiş görsel turu açık hatayla bitirir', async () => {
  const { id } = await start()
  env.core.agents.prompt(id, { text: 'bak', files: ['yok.png'] })
  expect(await env.settled(id)).toBe('error')
  expect(env.core.agents.runtime(id).error).toContain('yok.png')
})

it('ek ortak klasöre girmez; sohbetle ve ajanla birlikte silinir', async () => {
  const { id, name } = await start()
  const kept = await env.core.attachments.add(id, 'ekran.png', PNG)
  expect(kept).toBe('ekran 2.png')
  env.core.agents.prompt(id, { text: 'bak', files: [name] })
  await env.settled(id)
  expect(await env.core.shared.list(env.project.id)).toEqual([])
  const dir = env.core.attachments.path(id)
  env.core.agents.deleteChat(id, env.core.agents.get(id).chatId)
  await expect.poll(() => existsSync(join(dir, name))).toBe(false)
  expect(existsSync(join(dir, kept))).toBe(true)
  await env.core.removeAgent(id)
  expect(existsSync(dir)).toBe(false)
})

it('görsel olmayan ek yoluyla iletilir', async () => {
  const { id } = await start()
  const name = await env.core.attachments.add(id, '../not.txt', Buffer.from('selam'))
  env.core.agents.prompt(id, { text: 'oku', files: [name] })
  expect(await env.settled(id)).toBe('done')
  expect(env.text(id)).toContain(join(env.core.attachments.path(id), 'not.txt'))
})
