import { app, BrowserWindow, dialog, Menu, nativeImage, nativeTheme, net, Notification, protocol, safeStorage, session, shell, type WebFrameMain } from 'electron'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { DockEvent } from '@shared/api'
import { Core } from './core'
import { registerIpc } from './ipc'
import { finishedNotice } from './notice'
import { isInside } from './paths'

const DEV_URL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const ORIGIN = DEV_URL ? new URL(DEV_URL).origin : 'app://agentdock'
const RENDERER = resolve(import.meta.dirname, '../renderer')

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
  "connect-src 'self'", "worker-src 'self' blob:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ')

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

// Testler gerçek kullanıcı verisine dokunmasın.
if (!app.isPackaged && process.env.AGENTDOCK_DATA) app.setPath('userData', process.env.AGENTDOCK_DATA)

let window: BrowserWindow | undefined
let core: Core | undefined
let quitting = false

const isTrusted = (frame: WebFrameMain | null): boolean =>
  Boolean(frame && window && !window.isDestroyed() && frame === window.webContents.mainFrame && frame.url.startsWith(`${ORIGIN}/`))

/** Arayüzde o an görünen ajan panelleri. */
let visible: string[] = []
/** Tutulmayan bildirim çöpe gider ve tıklaması çalışmaz. */
const notices = new Set<Notification>()

function openAgent(agentId: string, projectId: string): void {
  const go = (): void => emit({ type: 'open-agent', agentId, projectId })
  if (window) {
    if (window.isMinimized()) window.restore()
    window.show()
    go()
  } else {
    createWindow()
    window!.webContents.once('did-finish-load', go)
  }
  app.focus({ steal: true })
}

function show(agentId: string, projectId: string, text: { title: string; body: string }): void {
  const notice = new Notification(text)
  const drop = (): void => void notices.delete(notice)
  notices.add(notice)
  notice.on('click', () => {
    drop()
    // Ajan bu arada silinmiş olabilir.
    if (core?.agents.list(projectId).some((a) => a.id === agentId)) openAgent(agentId, projectId)
  })
  notice.on('failed', (_event, error) => {
    drop()
    console.error('Bildirim gösterilemedi:', error)
  })
  notice.show()
}

function notify(event: DockEvent): void {
  if (!core || quitting) return
  const focused = Boolean(window?.isFocused())
  if (event.type === 'permission' && !focused) {
    const agent = core.agents.get(event.request.agentId)
    show(agent.id, agent.projectId, { title: `${agent.name} izin bekliyor`, body: event.request.title.slice(0, 200) })
  } else if (event.type === 'finished' && !(focused && visible.includes(event.agentId))) {
    show(event.agentId, event.projectId, finishedNotice(core.agents.get(event.agentId).name, core.project(event.projectId).name, event))
  }
}

function emit(event: DockEvent): void {
  if (window && !window.isDestroyed()) window.webContents.send('dock:event', event)
  notify(event)
}

/** Windows pencere düğmeleri üst şeridin üzerinde durur; rengi temaya uyar. */
const overlay = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#ececec' : '#161616', height: 44 })

function createWindow(): void {
  window = new BrowserWindow({
    width: 1480, height: 940, minWidth: 940, minHeight: 600, show: false,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 15 } }
      // Windows: başlık çubuğu arayüzün üst şeridine gömülür, pencere düğmeleri sağda kalır.
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: overlay() }),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0d0d0d' : '#e6e6e6',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false,
    },
  })
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => {
    window = undefined
    visible = []
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  void window.loadURL(DEV_URL ?? 'app://agentdock/index.html')
}

function menu(): void {
  // Windows'ta menü çubuğu gösterilmez; düzenleme kısayolları menüsüz de çalışır.
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    return
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'Görünüm', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }])] },
    { role: 'windowMenu' },
  ]))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    window?.restore()
    window?.focus()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('activate', () => {
    if (!window && core) createWindow()
  })
  app.on('before-quit', (event) => {
    if (quitting || !core) return
    event.preventDefault()
    const busy = core.projects().flatMap((p) => core!.agents.list(p.id)).filter((a) => core!.agents.isBusy(a.id))
    if (busy.length && !process.env.AGENTDOCK_DATA) {
      const choice = dialog.showMessageBoxSync({
        message: `${busy.length} ajan hâlâ çalışıyor`, detail: `${busy.map((a) => a.name).join(', ')}. Çıkarsanız turları yarıda kesilir.`, buttons: ['Çık', 'Vazgeç'], defaultId: 1, cancelId: 1,
      })
      if (choice === 1) return
    }
    quitting = true
    // Alt süreçlerin SIGTERM sonrası SIGKILL almasına zaman tanınır.
    void core.dispose().finally(() => setTimeout(() => app.quit(), busy.length ? 2700 : 300))
  })

  if (process.platform === 'win32') app.setAppUserModelId('dev.agentdock.app')
  void app.whenReady().then(async () => {
    protocol.handle('app', async (request) => {
      const url = new URL(request.url)
      const file = resolve(RENDERER, `.${decodeURIComponent(url.pathname)}`)
      if (url.host !== 'agentdock' || !isInside(file, RENDERER)) return new Response('Not found', { status: 404 })
      const response = await net.fetch(pathToFileURL(file).toString())
      const headers = new Headers(response.headers)
      headers.set('Content-Security-Policy', CSP)
      headers.set('X-Content-Type-Options', 'nosniff')
      return new Response(response.body, { status: response.status, headers })
    })
    // Arayüzün kamera, konum, bildirim gibi izinlere ihtiyacı yok.
    session.defaultSession.setPermissionRequestHandler((_contents, permission, done) => done(permission === 'clipboard-sanitized-write'))
    session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write')

    core = new Core({
      dataDir: join(app.getPath('userData'), 'dock'),
      emit,
      trash: (path) => shell.trashItem(path),
      resizeImage: async (path, edge) => {
        const image = nativeImage.createFromPath(path)
        if (image.isEmpty()) throw new Error('Görsel okunamadı.')
        const { width, height } = image.getSize()
        const scale = Math.min(1, edge / Math.max(width, height))
        return (scale < 1 ? image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' }) : image).toJPEG(82)
      },
      vault: {
        encrypt: (text) => {
          if (!safeStorage.isEncryptionAvailable()) throw new Error(`${process.platform === 'darwin' ? 'macOS Keychain' : 'Sistem anahtar deposu'} kullanılamıyor; anahtar kaydedilmedi.`)
          return safeStorage.encryptString(text)
        },
        decrypt: (data) => safeStorage.decryptString(data),
      },
    })
    await core.start()
    nativeTheme.themeSource = core.settings().theme
    if (process.platform === 'win32') nativeTheme.on('updated', () => window?.setTitleBarOverlay(overlay()))
    registerIpc(core, () => window, isTrusted, (agentIds) => (visible = agentIds))
    menu()
    createWindow()
  }).catch((error: Error) => {
    dialog.showErrorBox('AgentDock başlatılamadı', error.stack ?? error.message)
    quitting = true
    app.quit()
  })
}
