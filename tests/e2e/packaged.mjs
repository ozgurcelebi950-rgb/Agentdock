// DMG'deki paketli uygulamayı GERÇEK Codex ve Antigravity oturumlarıyla sürer (kota harcar).
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { _electron, chromium } from 'playwright-core'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'dock-pkg-')))
const dir = join(homedir(), 'agentdock-live-test')
assert(!existsSync(dir), `${dir} zaten var`)
mkdirSync(dir)
writeFileSync(join(dir, 'README.md'), '# deneme\n')
execFileSync('git', ['init', '-q'], { cwd: dir })
const data = join(base, 'data'), mount = join(base, 'mnt')
const step = (name) => console.log('✓', name)
const shots = process.env.SHOTS
let child, browser
try {
  // Klasör seçme penceresi paketlide taklit edilemez; proje kaydını geliştirme sürümü oluşturur.
  const env = { ...process.env, AGENTDOCK_DATA: data }
  delete env.ELECTRON_RUN_AS_NODE
  const dev = await _electron.launch({ args: [resolve('.')], env })
  const first = await dev.firstWindow()
  await dev.evaluate(({ dialog }, d) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] }) }, dir)
  await first.getByRole('button', { name: 'Klasör seç' }).click()
  await first.getByText('Bu projede henüz ajan yok').waitFor()
  await dev.close()

  const dmg = resolve('release', readdirSync('release').filter((f) => f.endsWith('.dmg')).sort().at(-1))
  execFileSync('hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-mountpoint', mount], { stdio: 'ignore' })
  execFileSync('ditto', [join(mount, 'AgentDock.app'), join(base, 'AgentDock.app')])
  execFileSync('hdiutil', ['detach', mount], { stdio: 'ignore' })
  step('DMG bağlandı ve uygulama kopyalandı')

  // Finder'dan açılış gibi: kabuk PATH'i yok.
  child = spawn(join(base, 'AgentDock.app/Contents/MacOS/AgentDock'), [`--user-data-dir=${data}`, '--remote-debugging-port=9377'],
    { env: { HOME: homedir(), USER: process.env.USER, TMPDIR: process.env.TMPDIR, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, stdio: 'ignore' })
  for (let i = 0; !browser && i < 40; i++) browser = await chromium.connectOverCDP('http://127.0.0.1:9377').catch(() => sleep(500))
  const page = browser.contexts()[0].pages()[0]
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.getByText('Bu projede henüz ajan yok').waitFor()
  step('paketli uygulama açıldı, proje kaydı okundu')
  const memory = (label) => {
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,%cpu=']).toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number))
    const own = new Set([child.pid])
    for (let grew = true; grew;) { grew = false; for (const [p, pp] of rows) if (own.has(pp) && !own.has(p)) grew = own.add(p) }
    const mine = rows.filter(([p]) => own.has(p))
    console.log(`  ${label}: ${mine.length} süreç, ${Math.round(mine.reduce((s, r) => s + r[2], 0) / 1024)} MB RSS, %${mine.reduce((s, r) => s + r[3], 0).toFixed(1)} CPU`)
  }
  await sleep(4000)
  memory('ajansız')

  const add = async (kind, name, mode) => {
    await page.locator('header').getByRole('button', { name: 'Ajan ekle' }).click()
    const dialog = page.getByRole('dialog', { name: 'Ajan ekle' })
    await dialog.getByRole('button', { name: kind }).click({ timeout: 40000 })
    await dialog.getByLabel('Ad', { exact: true }).fill(name)
    await dialog.getByLabel('İzin modu').selectOption(mode)
    await dialog.getByRole('button', { name: 'Ajanı ekle' }).click()
    await page.getByLabel(`${name} için mesaj`).waitFor()
  }
  const send = async (name, text) => {
    await page.getByLabel(`${name} için mesaj`).fill(text)
    await page.getByLabel(`${name} için mesaj`).press('Enter')
  }
  await add(/^Codex/, 'Kodeks', 'ask')
  await add(/^Antigravity/, 'Gravite', 'ask')
  await add(/^Codex/, 'Kodeks2', 'auto')
  await add(/^Antigravity/, 'Gravite2', 'auto')
  await send('Kodeks', 'Create a file named codex.txt containing exactly: merhaba codex. Do nothing else.')
  await send('Gravite', 'Create a file named gravite.txt containing exactly: merhaba gravite. Do nothing else.')
  await send('Kodeks2', 'Create a file named codex2.txt containing exactly: iki. Do nothing else.')
  await send('Gravite2', 'Create a file named gravite2.txt containing exactly: iki. Do nothing else.')
  const cards = page.getByRole('region', { name: 'İzin isteği' })
  let asked = 0, shown = false
  const files = ['codex.txt', 'gravite.txt', 'codex2.txt', 'gravite2.txt']
  for (let i = 0; i < 240; i++) {
    const n = await cards.count()
    if (n && !shown) { shown = true; await sleep(3000); memory('dört gerçek ajan'); if (shots) await page.screenshot({ path: join(shots, '7-gercek.png') }) }
    if (n) {
      assert.equal(existsSync(join(dir, 'codex.txt')) && existsSync(join(dir, 'gravite.txt')), false)
      await cards.first().getByRole('button', { name: 'İzin ver', exact: true }).click()
      asked++
    }
    if (files.every((f) => existsSync(join(dir, f))) && !/Çalışıyor|İzin bekliyor/.test(await page.evaluate(() => document.body.innerText))) break
    await sleep(1000)
  }
  if (shots) await page.screenshot({ path: join(shots, '8-gercek-bitti.png') })
  for (const f of files) console.log(`  ${f}: ${existsSync(join(dir, f)) ? JSON.stringify(readFileSync(join(dir, f), 'utf8')) : 'YOK'}`)
  assert(files.every((f) => existsSync(join(dir, f))))
  assert(asked >= 2, `izin kartı sayısı: ${asked}`)
  step(`dört gerçek ajan aynı anda çalıştı; ${asked} izin kartı onaylandı`)
  // Limit göstergesi: değerler CLI'dan gelir, sayfada uydurma yok.
  const chips = page.getByRole('button', { name: /^Kullanım limiti: .*%\d+/ })
  await page.waitForFunction(() => [...document.querySelectorAll('button[aria-label^="Kullanım limiti: "]')].filter((b) => /%\d/.test(b.textContent)).length >= 4, null, { timeout: 30_000 })
  for (const label of await chips.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))) console.log(`  ${label}`)
  await chips.nth(1).click()
  await page.getByText(/Antigravity kullanım limiti|Codex kullanım limiti/).waitFor()
  await page.getByRole('progressbar').first().waitFor()
  if (shots) await page.screenshot({ path: join(shots, '9-limit.png') })
  await page.keyboard.press('Escape')
  step('limit göstergesi: Codex ve Antigravity değerleri panellerde')
  await sleep(5000)
  memory('dört ajan boşta')

  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.locator('.xterm').waitFor()
  await sleep(2500)
  await page.keyboard.type('echo liman-$((40+2))\n')
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('liman-42'))
  step('paketli uygulamada terminal')
  await page.getByRole('button', { name: 'README.md' }).click()
  await page.waitForFunction(() => document.querySelector('.monaco-editor .view-lines')?.textContent.includes('deneme'))
  step('paketli uygulamada editör')
  assert.deepEqual(errors, [])
  step('konsol hatasız')
} finally {
  await browser?.close().catch(() => {})
  if (child) {
    const exited = new Promise((r) => child.once('exit', r))
    child.kill('SIGTERM')
    await Promise.race([exited, sleep(8000)])
    if (child.exitCode === null && child.signalCode === null) { console.log('! SIGTERM yetmedi'); child.kill('SIGKILL') }
  }
  await sleep(1000)
  rmSync(base, { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
}
