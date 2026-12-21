import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { commandWrites, FolderLocks, type Scope } from '../../src/main/locks'
import { fake, setup, steps } from '../helpers'

const dir = (path: string): Scope => ({ path, dir: true })
const file = (path: string): Scope => ({ path, dir: false })

describe('FolderLocks', () => {
  it('sıra: üst ve alt klasör çakışır, kardeş klasör çakışmaz, ilk gelen ilk alır', async () => {
    const locks = new FolderLocks()
    expect(await locks.acquire('a', [dir('/p/src')])).toBe('free')
    expect(await locks.acquire('b', [dir('/p/docs')])).toBe('free')
    const order: string[] = []
    const c = locks.acquire('c', [dir('/p/src/api')]).then((g) => order.push(`c:${g}`))
    const d = locks.acquire('d', [file('/p/src/x.ts')]).then((g) => order.push(`d:${g}`))
    const e = locks.acquire('e', [dir('/p/SRC/api')]).then((g) => order.push(`e:${g}`))
    locks.release('a')
    await Promise.all([c, d])
    expect(order).toEqual(['c:waited', 'd:waited'])
    locks.release('c')
    await e
    expect(locks.waiting()).toEqual([])
  })

  it('tuttuğu klasöre yeniden yazan ajan, sırada bekleyen olsa da beklemez', async () => {
    const locks = new FolderLocks()
    await locks.acquire('a', [dir('/p/src/api')])
    void locks.acquire('b', [dir('/p/src')])
    expect(await locks.acquire('a', [dir('/p/src/api/v1')])).toBe('free')
    expect(await locks.acquire('a', [dir('/p/src')])).toBe('free')
  })

  it('karşılıklı beklemeyi bulur ve elle çözülür', async () => {
    const locks = new FolderLocks()
    await locks.acquire('a', [dir('/p/x')])
    await locks.acquire('b', [dir('/p/y')])
    const a = locks.acquire('a', [dir('/p/y')])
    expect(locks.deadlocked(locks.waiting('a')[0])).toBe(false)
    const b = locks.acquire('b', [dir('/p/x')])
    expect(locks.waiting().every((w) => locks.deadlocked(w))).toBe(true)
    locks.settle(locks.waiting('b')[0].id, 'cancelled')
    expect(await b).toBe('cancelled')
    locks.release('b')
    expect(await a).toBe('waited')
  })
})

it('komutun yazdığı yollar', () => {
  const w = (c: string) => commandWrites(c, '/p').paths
  expect(w("printf '%s' 'a > b; rm c' > src/a.ts")).toEqual(['/p/src/a.ts'])
  expect(w('cd src/api && cat > b.ts <<\'EOF\'\nrm -rf docs > z\nEOF\ntouch c.ts')).toEqual(['/p/src/api/b.ts', '/p/src/api/c.ts'])
  expect(w('sed -i \'\' "s/a/b/" lib/x.js')).toContain('/p/lib/x.js')
  expect(w('rm -f src/gen/*.ts')).toEqual(['/p/src/gen'])
  expect(w('npm test 2>&1 | tail -5')).toEqual([])
  expect(w('cat src/a.ts | grep x 2>/dev/null')).toEqual([])
  expect(w('ls src && git diff docs/a.md')).toEqual([])
  expect(commandWrites('echo a >> log/x.txt', '/p')).toMatchObject({ paths: ['/p/log/x.txt'], overwrites: [], broad: false })
  for (const c of ['npm run format', 'npx prettier --write .', 'git checkout main', 'python3 - <<EOF\nx\nEOF', 'npx eslint . --fix']) expect(commandWrites(c, '/p').broad, c).toBe(true)
  for (const c of ['npm test', 'npm run build', 'git status', 'npx tsc --noEmit', 'git commit -m x']) expect(commandWrites(c, '/p').broad, c).toBe(false)
})

describe('ajanlar', () => {
  let env: Awaited<ReturnType<typeof setup>>
  afterEach(() => env?.close())
  const auto = { ...fake, mode: 'auto' as const }
  const make = (name: string, config: typeof fake = auto, worktree = false) => env.core.createAgent({ projectId: env.project.id, name, provider: 'custom', config, worktree })
  const start = async (...args: Parameters<typeof setup>) => {
    env = await setup(...args)
    for (const d of ['src/api', 'docs']) mkdirSync(join(env.dir, d), { recursive: true })
    writeFileSync(join(env.dir, 'src/api/eski.ts'), 'ilk')
  }
  const state = () => env.core.agents.lockState(env.project.id)
  const until = (check: () => unknown) => expect.poll(() => Boolean(check()), { timeout: 8000, interval: 20 }).toBe(true)
  const read = (p: string) => readFileSync(join(env.dir, p), 'utf8')

  it('ikinci ajan aynı klasör için bekler, başka klasörde beklemez; tur bitince devam eder', async () => {
    await start()
    const [a, b, c] = [await make('A'), await make('B'), await make('C')]
    env.core.agents.prompt(a.id, { text: steps({ write: 'src/api/a.ts', text: 'A' }, { sleep: 1500 }, { write: 'src/api/a2.ts', text: 'A' }) })
    await until(() => state().held.length)
    env.core.agents.prompt(b.id, { text: steps({ write: 'src/api/b.ts', text: 'B' }) })
    env.core.agents.prompt(c.id, { text: steps({ write: 'docs/c.md', text: 'C' }) })
    await until(() => state().waits.length)
    expect(env.core.agents.runtime(b.id).status).toBe('blocked')
    expect(state().waits[0]).toMatchObject({ agentId: b.id, paths: ['src/api'], blockers: [a.id], deadlock: false })
    expect(await env.settled(c.id)).toBe('done')
    expect(env.core.agents.isBusy(a.id)).toBe(true)
    expect(existsSync(join(env.dir, 'src/api/b.ts'))).toBe(false)
    expect(await env.settled(b.id)).toBe('done')
    expect(env.core.agents.isBusy(a.id)).toBe(false)
    expect([read('src/api/a2.ts'), read('src/api/b.ts'), read('docs/c.md')]).toEqual(['A', 'B', 'C'])
    expect(state()).toEqual({ held: [], waits: [] })
    expect(env.requests).toEqual([])
  })

  it('beklerken değişen dosyanın üzerine yazmaz, ajana yeniden okumasını söyler', async () => {
    await start()
    const [a, b] = [await make('A'), await make('B')]
    env.core.agents.prompt(a.id, { text: steps({ write: 'src/api/eski.ts', text: 'A işi' }, { sleep: 900 }) })
    await until(() => state().held.length)
    env.core.agents.prompt(b.id, { text: steps({ write: 'src/api/eski.ts', text: 'B ezdi' }) })
    await env.settled(b.id)
    expect(read('src/api/eski.ts')).toBe('A işi')
    expect(env.text(b.id)).toContain('DÜZ: Siz sıra beklerken başka bir ajan şu dosyaları değiştirdi: src/api/eski.ts')
  })

  it('aynı turda yeniden deneyen ajan yazar ve ek mesaj almaz', async () => {
    await start()
    const [a, b] = [await make('A'), await make('B')]
    env.core.agents.prompt(a.id, { text: steps({ write: 'src/api/eski.ts', text: 'A' }, { sleep: 600 }) })
    await until(() => state().held.length)
    env.core.agents.prompt(b.id, { text: steps({ write: 'src/api/eski.ts', text: 'ezer' }, { write: 'src/api/eski.ts', text: 'A+B' }) })
    await env.settled(b.id)
    expect(read('src/api/eski.ts')).toBe('A+B')
    expect(env.text(b.id)).toBe('')
  })

  it('kabuk komutu da sıraya girer; geniş etkili komut sorulur', async () => {
    await start(() => 'deny')
    const [a, b] = [await make('A'), await make('B')]
    env.core.agents.prompt(a.id, { text: steps({ run: 'printf A > src/api/a.ts' }, { sleep: 1500 }) })
    await until(() => state().held.length)
    env.core.agents.prompt(b.id, { text: steps({ run: 'npm run format' }, { run: 'printf B > src/api/b.ts' }) })
    await until(() => state().waits.length)
    expect(env.requests).toHaveLength(1)
    expect(env.requests[0].reasons[0]).toContain('A şu anda src/api üzerinde çalışıyor')
    await env.settled(b.id)
    expect(env.core.agents.isBusy(a.id)).toBe(false)
    expect(read('src/api/b.ts')).toBe('B')
  })

  it('elle: beklemeden devam, vazgeçme, kilidi açma, durdurma', async () => {
    await start()
    const [a, b] = [await make('A'), await make('B')]
    env.core.agents.prompt(a.id, { text: steps({ write: 'src/api/a.ts', text: 'A' }, { sleep: 20_000 }) })
    await until(() => state().held.length)
    const wait = async (name: string) => {
      env.core.agents.prompt(b.id, { text: steps({ write: `src/api/${name}.ts`, text: name }) })
      await until(() => state().waits.length)
      return state().waits[0].id
    }
    env.core.locks.settle(await wait('zorla'), 'forced')
    await env.settled(b.id)
    env.core.locks.settle(await wait('vazgec'), 'cancelled')
    await env.settled(b.id)
    await wait('durdu')
    await env.core.agents.stop(b.id)
    expect(await env.settled(b.id)).toBe('idle')
    await wait('acildi')
    env.core.locks.release(a.id)
    await env.settled(b.id)
    expect(['zorla', 'vazgec', 'durdu', 'acildi'].map((n) => existsSync(join(env.dir, `src/api/${n}.ts`)))).toEqual([true, false, false, true])
  })

  it('kullanıcı reddederse klasör kilitli kalmaz; ayar kapanınca bekleyen ilerler', async () => {
    await start((r) => (r.paths[0]?.endsWith('red.ts') ? 'deny' : 'once'))
    const [a, b] = [await make('A', fake), await make('B')]
    env.core.agents.prompt(a.id, { text: steps({ write: 'docs/red.ts', text: 'x' }, { write: 'src/api/a.ts', text: 'A' }, { sleep: 20_000 }) })
    await until(() => state().held.some((h) => h.path === 'src/api') && existsSync(join(env.dir, 'src/api/a.ts')))
    expect(state().held.map((h) => h.path)).toEqual(['src/api'])
    env.core.agents.prompt(b.id, { text: steps({ write: 'src/api/b.ts', text: 'B' }) })
    await until(() => state().waits.length)
    env.core.updateProject(env.project.id, { folderLocks: false })
    expect(await env.settled(b.id)).toBe('done')
    expect(env.core.project(env.project.id).folderLocks).toBe(false)
  })
})
