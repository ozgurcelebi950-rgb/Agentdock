import { useState } from 'react'
import type { ProviderId, ProviderInfo, Settings } from '@shared/types'
import { attempt, confirm, get, loadProviders, set, toast, useStore } from '../store'
import { openTerminal } from './TerminalPane'
import { Button, Check, Dialog, Field } from './ui'
import { isMac } from '../lib/platform'

const api = window.dock
const save = async (patch: Partial<Settings>): Promise<void> => {
  const settings = await attempt(api.call('app.settings', patch))
  if (settings) set({ settings })
}

function Provider({ p }: { p: ProviderInfo }) {
  const settings = useStore((s) => s.settings)
  const project = useStore((s) => s.project)
  const [key, setKey] = useState('')
  const [path, setPath] = useState(settings.binaries[p.id] ?? '')
  const saveKey = async (value: string | null): Promise<void> => {
    if (value === null && !(await confirm({ title: 'API anahtarı silinsin mi?', detail: `${p.name} anahtarı bu Mac’ten silinir. Anahtarı kullanan ajanlar çalışmaz.`, action: 'Sil', danger: true }))) return
    if (await attempt(api.call('app.secret', { provider: p.id, value }).then(() => true))) {
      setKey('')
      toast(value ? 'Anahtar şifrelenerek kaydedildi.' : 'Anahtar silindi.')
      await loadProviders()
    }
  }
  const savePath = async (): Promise<void> => {
    const binaries: Partial<Record<ProviderId, string>> = { ...settings.binaries, [p.id]: path.trim() }
    if (!path.trim()) delete binaries[p.id]
    await save({ binaries })
    await loadProviders(true)
  }
  return (
    <details className="mt-1.5 rounded-lg bg-raised px-3 py-2">
      <summary className="flex list-none items-center gap-2">
        <span className="font-semibold">{p.name}</span>
        <span className={`min-w-0 flex-1 truncate text-[12px] ${p.found && p.auth !== 'missing' ? 'text-dim' : 'text-red'}`}>{p.authNote}</span>
        <span className="text-[12px] text-dim">{p.version?.replace(/[^\d.].*$/, '') || p.version?.match(/\d[\w.-]*/)?.[0]}</span>
      </summary>
      <div className="mt-2">
        {p.path && <p className="selectable font-mono text-[12px] break-all text-dim">{p.path}</p>}
        {!p.found && <p>Kurulum: <code className="selectable font-mono text-[12px]">{p.installHint}</code></p>}
        {p.found && project && <Button className="mt-2" onClick={() => (set({ dialog: null }), void openTerminal(project.path, p.id))}>Terminalde giriş yap</Button>}
        <Field label="CLI yolu" hint="Boş bırakırsanız otomatik bulunur."><div className="flex gap-1.5"><input className="field font-mono" value={path} onChange={(e) => setPath(e.target.value)} /><Button className="h-auto" disabled={path.trim() === (settings.binaries[p.id] ?? '')} onClick={() => void savePath()}>Uygula</Button></div></Field>
        {p.apiKeyEnv && (
          <Field label="API anahtarı" hint={`${isMac ? 'macOS Keychain' : 'Windows’un kullanıcı hesabına bağlı şifrelemesi (DPAPI)'} ile şifrelenir ve yalnızca ilgili CLI sürecine verilir. Kullanmak için ajan ayarlarında açın.`}>
            <div className="flex gap-1.5">
              <input type="password" autoComplete="off" className="field" value={key} placeholder={p.hasApiKey ? 'Kayıtlı anahtar var' : p.apiKeyEnv} onChange={(e) => setKey(e.target.value)} />
              <Button className="h-auto" disabled={!key.trim()} onClick={() => void saveKey(key.trim())}>Kaydet</Button>
              {p.hasApiKey && <Button className="h-auto" onClick={() => void saveKey(null)}>Sil</Button>}
            </div>
          </Field>
        )}
      </div>
    </details>
  )
}

export function SettingsDialog() {
  const settings = useStore((s) => s.settings)
  const providers = useStore((s) => s.providers)
  const project = useStore((s) => s.project)
  const [hub, setHub] = useState(settings.hubName)
  const [denied, setDenied] = useState(settings.deniedPaths.join('\n'))
  const close = async (): Promise<void> => {
    if (hub.trim() !== get().settings.hubName) {
      await save({ hubName: hub.trim() })
      if (hub.trim() !== get().settings.hubName) return
    }
    const deniedPaths = denied.split('\n').map((l) => l.trim()).filter(Boolean)
    if (deniedPaths.join() !== get().settings.deniedPaths.join()) {
      const removed = get().settings.deniedPaths.filter((p) => !deniedPaths.includes(p))
      if (removed.length && !(await confirm({ title: 'Koruma kaldırılsın mı?', detail: `Ajanlar şu yollara erişebilecek: ${removed.join(', ')}`, action: 'Kaldır', danger: true }))) return
      await save({ deniedPaths })
    }
    set({ dialog: null })
  }
  return (
    <Dialog title="Ayarlar" width={640} onClose={() => void close()} footer={<Button kind="primary" onClick={() => void close()}>Bitti</Button>}>
      <Field label="Tema"><select className="field" value={settings.theme} onChange={(e) => void save({ theme: e.target.value as Settings['theme'] })}><option value="system">Sistemle aynı</option><option value="light">Açık</option><option value="dark">Koyu</option></select></Field>
      <Field label="Ortak yerin adı" hint={`Ajanların dosya ve mesaj bıraktığı yer. Sohbette bu adı kullanın: “${hub.trim() || 'Liman'} içine at”, “${hub.trim() || 'Liman'} üzerinden Gemini’ye sor”.`}><input className="field" maxLength={24} value={hub} onChange={(e) => setHub(e.target.value)} /></Field>
      {project && <Check checked={project.folderLocks} label="Klasör kilidi" hint={`${project.name}: Aynı klasöre yazmak isteyen ajanlar sıraya girer. Okuma serbesttir. Worktree kullanan ajanlar beklemez.`}
        onChange={async (folderLocks) => {
          const next = await attempt(api.call('project.update', { id: project.id, folderLocks }))
          if (next) set((s) => ({ project: next, projects: s.projects.map((p) => (p.id === next.id ? next : p)) }))
        }} />}
      <div className="mt-4"><span className="font-medium">Yapay zekâ CLI’ları</span>{providers ? providers.map((p) => <Provider key={p.id} p={p} />) : <p className="py-3 text-dim">Aranıyor…</p>}</div>
      <Field label="Bütün ajanlara yasaklı yollar" hint="Her satıra bir yol. Yeni ajan süreçlerinde geçerli olur."><textarea className="field font-mono" rows={5} value={denied} onChange={(e) => setDenied(e.target.value)} /></Field>
      <Field label="Boştaki ajan sürecini kapat" hint="Bellek boşalır. Sonraki mesajda oturum kaldığı yerden sürer.">
        <select className="field" value={settings.idleMinutes} onChange={(e) => void save({ idleMinutes: Number(e.target.value) })}>{[[5, '5 dakika sonra'], [10, '10 dakika sonra'], [30, '30 dakika sonra'], [0, 'Hiçbir zaman']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </Field>
    </Dialog>
  )
}
