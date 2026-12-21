import { mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { DockEvent } from '@shared/api'
import type { AgentConfig, PermissionAnswer, PermissionRequest } from '@shared/types'
import { Core } from '../src/main/core'

export const baseConfig: AgentConfig = { mode: 'ask', extraRoots: [], deniedPaths: [], sandbox: true, useApiKey: false }
export const fake: AgentConfig = {
  ...baseConfig, custom: { command: process.execPath, args: [resolve(import.meta.dirname, 'fixtures/acp-agent.mjs')], protocol: 'acp' },
}
export const steps = (...s: object[]): string => JSON.stringify(s)

export async function setup(answer: (r: PermissionRequest) => PermissionAnswer | null = () => 'once') {
  // Bazı CLI'lar geçici klasöre izin sormadan yazar; canlı testler gerçek bir proje konumu kullanır.
  const parent = process.env.AGENTDOCK_LIVE ? join(homedir(), 'agentdock-live-test') : tmpdir()
  mkdirSync(parent, { recursive: true })
  const base = realpathSync(mkdtempSync(join(parent, 'dock ı ')))
  const dir = join(base, 'proje')
  mkdirSync(dir)
  const events: DockEvent[] = []
  const requests: PermissionRequest[] = []
  const trashed: string[] = []
  const core: Core = new Core({
    dataDir: join(base, 'data'),
    noUsage: true,
    vault: { encrypt: (t) => Buffer.from(t).reverse(), decrypt: (b) => Buffer.from(b).reverse().toString() },
    trash: async (p) => { trashed.push(p); rmSync(p, { recursive: true }) },
    emit(event) {
      events.push(event)
      if (event.type !== 'permission') return
      requests.push(event.request)
      const a = answer(event.request)
      if (a) setImmediate(() => core.agents.answer(event.request.id, a))
    },
  })
  await core.start()
  const project = core.addProject(dir)
  core.openProject(project.id)
  const settled = async (id: string, timeout = 200_000): Promise<string> => {
    const end = Date.now() + timeout
    while (core.agents.isBusy(id) || core.agents.runtime(id).queued.length) {
      if (Date.now() > end) throw new Error(`Ajan bitmedi: ${JSON.stringify(core.agents.runtime(id))}`)
      await new Promise((r) => setTimeout(r, 25))
    }
    return core.agents.runtime(id).status
  }
  return {
    core, project, dir, base, events, requests, trashed, settled,
    text: (id: string) => core.agents.items(id).filter((i) => i.kind === 'assistant').map((i) => i.text).join('\n'),
    async close() {
      await core.dispose()
      await new Promise((r) => setTimeout(r, 100))
      rmSync(base, { recursive: true, force: true })
      if (process.env.AGENTDOCK_LIVE) try { rmdirSync(parent) } catch { /* başka test kullanıyor */ }
    },
  }
}
