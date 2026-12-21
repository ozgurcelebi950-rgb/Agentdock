// Gerçek Electron penceresini sürer. Ajan olarak ACP test süreci kullanılır; kota harcamaz.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'dock-e2e-')))
const dir = join(base, 'deniz feneri')
mkdirSync(join(dir, 'src'), { recursive: true })
writeFileSync(join(dir, 'src/app.ts'), 'export const port: number = 3000\n')
writeFileSync(join(dir, 'README.md'), '# Deniz feneri\n')
execFileSync('/bin/sh', ['-c', 'git init -qb main && git config user.name t && git config user.email t@t && git add . && git commit -qm "ilk commit"'], { cwd: dir })

const shots = process.env.SHOTS
const env = { ...process.env, AGENTDOCK_DATA: join(base, 'data') }
delete env.ELECTRON_RUN_AS_NODE
const app = await _electron.launch({ args: [resolve('.')], env })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const shot = async (name) => shots && page.screenshot({ path: join(shots, `${name}.png`) })
const step = (name) => console.log('✓', name)

try {
  await page.setViewportSize({ width: 1480, height: 900 })
  // Güvenlik: Node yüzeyi kapalı, yalnızca köprü açık.
  assert.deepEqual(await page.evaluate(() => [typeof window.require, typeof window.process, Object.keys(window.dock)]), ['undefined', 'undefined', ['platform', 'call', 'on']])
  const bad = await page.evaluate(() => Promise.allSettled([window.dock.call('yok', {}), window.dock.call('project.open', { id: 5 }), window.dock.call('__proto__', {})]))
  assert(bad.every((r) => r.status === 'rejected'))
  step('izole renderer ve doğrulanan IPC')

  await page.getByText('Bir proje klasörü açın').waitFor()
  await shot('1-acilis')
  await app.evaluate(({ dialog }, d) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] }) }, dir)
  await page.getByRole('button', { name: 'Klasör seç' }).click()
  await page.getByText('Bu projede henüz ajan yok').waitFor()
  await page.getByRole('button', { name: 'README.md' }).waitFor()
  step('proje açma ve dosya ağacı')

  const add = async (name, mode, worktree) => {
    await page.locator('header').getByRole('button', { name: 'Ajan ekle' }).click()
    const dialog = page.getByRole('dialog', { name: 'Ajan ekle' })
    await dialog.getByRole('button', { name: /Özel CLI/ }).click({ timeout: 40000 })
    await dialog.getByLabel('Komut', { exact: false }).first().fill(process.execPath)
    await dialog.getByLabel('Argümanlar').fill(`"${resolve('tests/fixtures/acp-agent.mjs')}"`)
    await dialog.getByLabel('Ad', { exact: true }).fill(name)
    await dialog.getByLabel('İzin modu').selectOption(mode)
    if (worktree) await dialog.getByLabel(/worktree/).check()
    if (name === 'Ada') await shot('2-ajan-ekle')
    await dialog.getByRole('button', { name: 'Ajanı ekle' }).click()
    await page.getByLabel(`${name} için mesaj`).waitFor()
  }
  const send = async (name, ...steps) => {
    await page.getByLabel(`${name} için mesaj`).fill(JSON.stringify(steps))
    await page.getByLabel(`${name} için mesaj`).press('Enter')
  }
  await add('Ada', 'ask')
  await add('Bora', 'auto')
  await add('Ceren', 'auto')
  await add('Deniz', 'auto', true)
  step('dört ajan paneli, biri worktree')

  await send('Ada', { say: 'Bağlantı noktasını değiştiriyorum.' }, { write: 'src/app.ts', text: 'export const port: number = 8080\n' })
  await send('Bora', { say: '## Uzun iş\n\n`build` sürüyor, **bekleyin**.' }, { sleep: 2500 }, { say: ' Bitti.' })
  await send('Deniz', { write: 'dal.txt', text: 'dal\n' })
  await page.getByRole('region', { name: 'İzin isteği' }).waitFor()
  assert.equal(await page.getByText('Çalışıyor').count() > 0, true)
  await shot('3-dort-ajan')
  await page.getByRole('button', { name: 'İzin ver', exact: true }).click()
  await page.waitForFunction(() => !/Çalışıyor|İzin bekliyor/.test(document.body.innerText))
  assert.equal(readFileSync(join(dir, 'src/app.ts'), 'utf8'), 'export const port: number = 8080\n')
  assert.equal(existsSync(join(dir, 'dal.txt')), false)
  step('izin kartı; biri beklerken diğerleri çalışır')

  await page.getByRole('button', { name: /^Ajan değişiklikleri/ }).click()
  const panel = page.getByRole('complementary', { name: 'Ajan etkinliği' })
  await panel.getByTitle('src/app.ts').click()
  await page.locator('.monaco-diff-editor').waitFor()
  await page.waitForFunction(() => document.querySelector('.monaco-diff-editor')?.textContent.includes('8080'))
  await page.waitForTimeout(500)
  await shot('4-degisiklik')
  await panel.locator('section').filter({ hasText: 'Ada' }).getByRole('button', { name: 'Geri al', exact: true }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Geri al' }).click()
  await page.waitForTimeout(800)
  assert.equal(readFileSync(join(dir, 'src/app.ts'), 'utf8'), 'export const port: number = 3000\n')
  step('ajan değişikliğini inceleme ve geri alma')

  await page.getByRole('button', { name: 'README.md' }).click()
  const editor = page.locator('.monaco-editor').last()
  await editor.waitFor()
  await page.waitForFunction(() => document.body.innerText.includes('feneri'))
  await editor.locator('.view-lines').click()
  await page.keyboard.press('Meta+ArrowDown')
  await page.keyboard.type('yeni satir')
  await page.keyboard.press('Meta+s')
  await page.waitForTimeout(500)
  assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /yeni satir/)
  step('editör ve kaydetme')

  await page.getByRole('tab', { name: 'Git' }).click()
  await page.getByLabel('Commit mesajı').fill('belge güncellendi')
  await page.getByRole('button', { name: '1 dosyayı commit et' }).click()
  await page.getByText('Commit edilmemiş değişiklik yok.').waitFor()
  await page.getByText('belge güncellendi').waitFor()
  step('git commit')

  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.locator('.xterm').waitFor()
  await page.waitForTimeout(2500)
  await page.keyboard.type('echo liman-$((40+2))\n')
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('liman-42'), undefined, { timeout: 15000 })
  step('terminal')

  await page.getByRole('button', { name: 'Ayarlar' }).click()
  await page.getByLabel('Tema').selectOption('dark')
  await shot('5-ayarlar')
  await page.getByRole('button', { name: 'Bitti' }).click()
  await page.waitForTimeout(400)
  await shot('6-koyu')
  step('ayarlar ve koyu tema')

  await send('Bora', { write: 'src/b.ts', text: 'b\n' }, { sleep: 4000 })
  await page.getByRole('button', { name: 'Kilitli: src' }).waitFor()
  await send('Ceren', { write: 'src/c.ts', text: 'c\n' })
  await page.getByRole('region', { name: 'Klasör sırası' }).waitFor()
  await page.getByText('Bora görevini bitirince kendiliğinden devam eder.').waitFor()
  assert.equal(existsSync(join(dir, 'src/c.ts')), false)
  await shot('9-kilit')
  await page.getByRole('region', { name: 'Klasör sırası' }).waitFor({ state: 'detached' })
  await page.waitForFunction(() => !/Çalışıyor|Sırada/.test(document.body.innerText))
  assert.equal(readFileSync(join(dir, 'src/c.ts'), 'utf8'), 'c\n')
  step('klasör kilidi: ikinci ajan bekler, sonra kendiliğinden yazar')

  // Bildirim: gerçek bildirim yerine başlıklar toplanır, odak taklit edilir.
  await app.evaluate(({ Notification, BrowserWindow }) => {
    globalThis.notices = []
    globalThis.focused = true
    Notification.prototype.show = function () { globalThis.notices.push(this) }
    BrowserWindow.getAllWindows()[0].isFocused = () => globalThis.focused
  })
  const titles = () => app.evaluate(() => globalThis.notices.map((n) => `${n.title} | ${n.body}`))
  const idle = async () => {
    await page.waitForTimeout(300)
    await page.waitForFunction(() => !/Çalışıyor|Başlıyor/.test(document.body.innerText))
    await page.waitForTimeout(200)
  }
  await send('Bora', { say: 'görünür' }, { sleep: 400 })
  await idle()
  assert.deepEqual(await titles(), [])
  await app.evaluate(() => { globalThis.focused = false })
  await send('Bora', { say: 'odaksız' }, { sleep: 400 })
  await idle()
  assert.deepEqual(await titles(), ['Bora işini bitirdi | deniz feneri: odaksız'])
  // Uygulama önde ama başka bir panel tam ekran: Bora görünmüyor.
  await app.evaluate(() => { globalThis.focused = true })
  await send('Bora', { sleep: 1500 }, { say: 'gizli' })
  await page.getByRole('button', { name: 'Paneli tam ekran yap' }).first().click()
  await page.getByLabel('Bora için mesaj').waitFor({ state: 'hidden' })
  await page.waitForTimeout(2200)
  assert.deepEqual((await titles()).slice(1), ['Bora işini bitirdi | deniz feneri: gizli'])
  await app.evaluate(() => { globalThis.notices[1].emit('click') })
  await page.getByLabel('Bora için mesaj').waitFor({ state: 'visible' })
  step('bitiş bildirimi: yalnızca ajan görünmüyorken; tıklayınca paneli açar')

  // Görsel: kullanıcı ekler, önizler; mesaj kutusuna bırakılan dosya da klasöre girer.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.getByRole('button', { name: 'Liman', exact: true }).click()
  await page.getByText('Burası boş.').waitFor()
  await page.getByLabel('Liman: dosya ekle').setInputFiles({ name: 'afiş.png', mimeType: 'image/png', buffer: process.env.SHOT_IMAGE ? readFileSync(process.env.SHOT_IMAGE) : png })
  await page.getByRole('button', { name: 'afiş.png görselini büyüt' }).click()
  await page.waitForFunction(() => document.querySelector('dialog img')?.naturalWidth > 0)
  await shot('10-onizleme')
  await page.getByRole('dialog').getByRole('button', { name: 'Kapat' }).last().click()
  await page.getByLabel('Ada için mesaj').evaluate((el, data) => {
    const dt = new DataTransfer()
    dt.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'bırakılan.png', { type: 'image/png' }))
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  }, png.toString('base64'))
  await page.getByRole('button', { name: 'bırakılan.png görselini büyüt' }).waitFor()
  // Görsel metne dönüşmez; mesaja küçük resim olarak eklenir ve ajana gerçekten gider.
  assert.equal(await page.getByLabel('Ada için mesaj').inputValue(), '')
  const remove = (n) => page.getByRole('button', { name: `${n} dosyasını mesajdan çıkar` })
  await remove('bırakılan.png').click()
  await remove('bırakılan.png').waitFor({ state: 'detached' })
  await page.getByLabel('Ada için mesaj').evaluate((el, data) => {
    const dt = new DataTransfer()
    dt.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  }, (process.env.SHOT_IMAGE ? readFileSync(process.env.SHOT_IMAGE) : png).toString('base64'))
  await remove('image.png').waitFor()
  await page.waitForFunction(() => document.querySelector('[aria-label="image.png görselini büyüt"] img')?.naturalWidth > 0)
  await shot('11a-yapistirma')
  await page.getByLabel('Ada için mesaj').press('Enter')
  await page.getByText(/GÖRSEL image\/(png|jpeg)/).waitFor()
  await remove('image.png').waitFor({ state: 'detached' })
  const sent = page.getByRole('button', { name: 'image.png görselini büyüt' })
  await sent.scrollIntoViewIfNeeded()
  await page.waitForFunction(() => document.querySelector('[aria-label="image.png görselini büyüt"] img')?.naturalWidth > 0)
  await shot('11b-gonderildi')
  // Sohbet ekleri ortak yere girmez.
  assert.deepEqual(await page.evaluate(async () => {
    const { projects } = await window.dock.call('app.state', {})
    return (await window.dock.call('shared.list', { projectId: projects[0].id })).map((f) => f.name.normalize('NFC'))
  }), ['afiş.png'])
  await shot('11-ortak')
  await page.getByRole('tab', { name: /^Mesajlar/ }).click()
  await page.getByText('Ajanlar henüz mesajlaşmadı.').waitFor()
  await page.getByRole('button', { name: 'Ayarlar' }).click()
  await page.getByLabel('Ortak yerin adı').fill('Meydan')
  await shot('12-ad')
  await page.getByRole('button', { name: 'Bitti' }).click()
  await page.getByRole('tab', { name: 'Meydan' }).waitFor()
  step('ortak yer: ekleme, önizleme; görsel bırakma, yapıştırma ve gönderme')

  await page.getByRole('button', { name: 'Paneli tam ekran yap' }).first().click()
  await page.getByRole('button', { name: 'Eski boyuta dön' }).first().click()
  await page.waitForTimeout(900)
  await page.reload()
  await page.getByText('Bağlantı noktasını değiştiriyorum.', { exact: true }).waitFor()
  for (const n of ['Ada', 'Bora', 'Ceren', 'Deniz']) await page.getByLabel(`${n} için mesaj`).waitFor()
  step('tam ekran; yenilemede yerleşim ve sohbet korunur')

  assert.deepEqual(errors, [])
  step('konsol hatasız')
} catch (error) {
  await shot('hata')
  console.error(errors)
  throw error
} finally {
  await app.close()
  rmSync(base, { recursive: true, force: true })
}
