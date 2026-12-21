import { Plus, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Agent, AgentConfig, CustomCommand, PermissionMode, ProviderId } from '@shared/types'
import { attempt, confirm, get, loadProviders, set, toast, useStore } from '../store'
import { MODES } from './labels'
import { openTerminal } from './TerminalPane'
import { Button, Check, Dialog, Field, IconButton } from './ui'
import { isMac } from '../lib/platform'

const api = window.dock
const CUSTOM: CustomCommand = { command: '', args: [], protocol: 'acp' }

/** Boşluk içeren argümanlar tırnakla yazılabilir. */
const splitArgs = (text: string): string[] => (text.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((a) => a.replace(/^(["'])(.*)\1$/, '$2'))
const joinArgs = (args: string[]): string => args.map((a) => (/\s|^$/.test(a) ? `"${a}"` : a)).join(' ')

function PathList({ label, hint, value, onChange }: { label: string; hint: string; value: string[]; onChange(v: string[]): void }) {
  return (
    <div className="mt-4">
      <div className="flex items-center"><span className="flex-1 font-medium">{label}</span>
        <Button className="h-6 px-2" onClick={async () => {
          const folder = await attempt(api.call('dialog.folder', {}))
          if (folder && !value.includes(folder)) onChange([...value, folder])
        }}><Plus size={12} />Klasör</Button></div>
      <p className="text-[12px] text-dim">{hint}</p>
      {value.map((p) => (
        <div key={p} className="mt-1 flex items-center rounded-md bg-raised pl-2.5"><span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={p}>{p}</span>
          <IconButton label={`${p} yolunu çıkar`} onClick={() => onChange(value.filter((x) => x !== p))}><X size={12} /></IconButton></div>
      ))}
    </div>
  )
}

function CustomFields({ value, onChange }: { value: CustomCommand; onChange(v: CustomCommand): void }) {
  const [args, setArgs] = useState(joinArgs(value.args))
  return (
    <>
      <Field label="Komut" hint="PATH üzerindeki ad veya tam yol."><input className="field font-mono" value={value.command} placeholder="aider" onChange={(e) => onChange({ ...value, command: e.target.value })} /></Field>
      <Field label="Argümanlar" hint={value.protocol === 'oneshot' ? 'Mesajınız {prompt} yerine yazılır. {prompt} yoksa standart girdiden verilir.' : 'Aracı ACP modunda başlatan argümanlar.'}>
        <input className="field font-mono" value={args} placeholder={value.protocol === 'oneshot' ? '--yes --message {prompt}' : 'acp'} onChange={(e) => (setArgs(e.target.value), onChange({ ...value, args: splitArgs(e.target.value) }))} />
      </Field>
      <Field label="Bağlantı türü" hint={value.protocol === 'oneshot' ? 'Her mesajda komut bir kez çalışır. Oturum hatırlamaz ve izin sormaz; yazma sınırını sandbox uygular.' : 'Agent Client Protocol. İzin, akış, oturum ve ajanlar arası mesaj desteklenir.'}>
        <select className="field" value={value.protocol} onChange={(e) => onChange({ ...value, protocol: e.target.value as 'acp' })}><option value="acp">ACP</option><option value="oneshot">Tek seferlik komut</option></select>
      </Field>
    </>
  )
}

export function AddAgent() {
  const project = useStore((s) => s.project)!
  const providers = useStore((s) => s.providers)
  const [provider, setProvider] = useState<ProviderId | null>(null)
  const [name, setName] = useState('')
  const [mode, setMode] = useState<PermissionMode>('ask')
  const [worktree, setWorktree] = useState(false)
  const [custom, setCustom] = useState(CUSTOM)
  const [busy, setBusy] = useState(false)
  const close = (): void => set({ dialog: null })
  const info = providers?.find((p) => p.id === provider)
  useEffect(() => {
    if (!provider && providers) setProvider((providers.find((p) => p.found && p.auth === 'ok') ?? providers.find((p) => p.found))?.id ?? null)
  }, [provider, providers])

  const create = async (): Promise<void> => {
    if (!provider) return
    setBusy(true)
    const config: AgentConfig = { mode, extraRoots: [], deniedPaths: [], sandbox: true, useApiKey: Boolean(info && info.auth === 'missing' && info.hasApiKey), custom: provider === 'custom' ? custom : undefined }
    const agent = await attempt(api.call('agent.create', { projectId: project.id, name: name.trim() || info?.name || custom.command.split('/').at(-1) || 'Ajan', provider, config, worktree }))
    setBusy(false)
    if (!agent) return
    close()
    get().dock?.openAgent(agent.id)
  }
  const card = (id: ProviderId, title: string, note: string, ok: boolean, disabled = false) => (
    <button key={id} type="button" disabled={disabled} aria-pressed={provider === id} onClick={() => setProvider(id)}
      className={`rounded-lg px-3 py-2.5 text-left disabled:opacity-55 ${provider === id ? 'bg-blue-soft ring-2 ring-blue' : 'bg-raised enabled:hover:bg-sunk'}`}>
      <span className="block font-semibold">{title}</span>
      <span className={`block text-[12px] leading-snug ${ok ? 'text-dim' : 'text-red'}`}>{note}</span>
    </button>
  )
  return (
    <Dialog title="Ajan ekle" width={620} onClose={close} footer={<><Button onClick={close}>Vazgeç</Button><Button kind="primary" disabled={busy || !provider || (provider === 'custom' && !custom.command.trim())} onClick={() => void create()}>Ajanı ekle</Button></>}>
      {!providers ? <p className="py-6 text-center text-dim">Kurulu CLI'lar aranıyor…</p> : (
        <div className="grid grid-cols-2 gap-2">
          {providers.map((p) => card(p.id, p.name, p.found ? p.authNote : `Kurulu değil. Kurulum: ${p.installHint}`, p.found && p.auth !== 'missing', !p.found))}
          {card('custom', 'Özel CLI', 'Kendi komutunuzu bağlayın', true)}
        </div>
      )}
      <div className="mt-2 flex gap-2">
        <Button onClick={() => void loadProviders(true)}>Yeniden tara</Button>
        {info?.found && info.auth === 'missing' && <Button kind="signal" onClick={() => (close(), void openTerminal(project.path, info.id))}>Terminalde giriş yap</Button>}
      </div>
      {provider === 'custom' && <div className="mt-4"><CustomFields value={custom} onChange={setCustom} /></div>}
      <Field label="Ad"><input className="field" maxLength={40} value={name} placeholder={info?.name ?? 'Ajan'} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="İzin modu" hint={MODES[mode].detail}><select className="field" value={mode} onChange={(e) => setMode(e.target.value as PermissionMode)}>{Object.entries(MODES).map(([id, m]) => <option key={id} value={id}>{m.text}</option>)}</select></Field>
      <Check checked={worktree} onChange={setWorktree} label="Ayrı Git worktree içinde çalışsın" hint="Ajan kendi dalında ve klasöründe çalışır, diğerleriyle dosya çakışması yaşamaz. Depoda en az bir commit gerekir." />
    </Dialog>
  )
}

export function AgentSettings({ agent }: { agent: Agent }) {
  const provider = useStore((s) => s.providers?.find((p) => p.id === agent.provider))
  const busy = useStore((s) => ['starting', 'running', 'waiting', 'blocked'].includes(s.runtimes[agent.id]?.status))
  const [name, setName] = useState(agent.name)
  const [config, setConfig] = useState(agent.config)
  const change = (patch: Partial<AgentConfig>): void => setConfig((c) => ({ ...c, ...patch }))
  const close = (): void => set({ dialog: null })
  const save = async (): Promise<void> => {
    const { extraRoots, deniedPaths, sandbox, useApiKey, custom } = config
    if (await attempt(api.call('agent.update', { id: agent.id, name, config: { extraRoots, deniedPaths, sandbox, useApiKey, ...(custom ? { custom } : {}) } }))) close()
  }
  const worktree = async (enable: boolean): Promise<void> => {
    if (!(await confirm({
      title: enable ? 'Worktree açılsın mı?' : 'Worktree kapatılsın mı?', action: enable ? 'Aç' : 'Kapat',
      detail: enable ? 'Yeni bir dal ve klasör oluşturulur. Ajan yeni bir sohbetle orada başlar.' : `Klasör kaldırılır, ${agent.config.worktree?.branch} dalı kalır. Ajan ana projede yeni bir sohbetle başlar.`,
    }))) return
    if (await attempt(api.call('agent.worktree', { id: agent.id, enable }))) {
      close()
      toast(enable ? 'Worktree hazır.' : 'Worktree kapatıldı.')
    }
  }
  const turnOffSandbox = async (on: boolean): Promise<void> => {
    if (on || await confirm({ title: 'Sandbox kapatılsın mı?', detail: 'Bu ajanın çalıştırdığı komutlar, izin verdiğiniz andan sonra diskinizdeki her yere yazabilir ve yasaklı yolları okuyabilir. İzin soruları sürer, ama çekirdek düzeyindeki sınır kalkar.', action: 'Sandbox’ı kapat', danger: true })) change({ sandbox: on })
  }
  return (
    <Dialog title={`${agent.name} ayarları`} onClose={close} footer={<><Button onClick={close}>Vazgeç</Button><Button kind="primary" disabled={!name.trim()} onClick={() => void save()}>Kaydet</Button></>}>
      <Field label="Ad"><input className="field" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      {config.custom && <div className="mt-4"><CustomFields value={config.custom} onChange={(custom) => change({ custom })} /></div>}
      <PathList label="Ek izinli klasörler" hint="Proje klasörü her zaman izinlidir. Başka yere yazma isteği sorulur." value={config.extraRoots} onChange={(extraRoots) => change({ extraRoots })} />
      <PathList label="Yasaklı yollar" hint="Ayarlar’daki genel listeye eklenir." value={config.deniedPaths} onChange={(deniedPaths) => change({ deniedPaths })} />
      {agent.provider === 'codex'
        ? <p className="mt-4 rounded-md bg-raised px-3 py-2 text-dim">{isMac ? 'Codex kendi macOS sandbox’ını kullanır: yalnızca izinli klasörlere yazar ve ağ kapalıdır.' : 'Codex kendi Windows sandbox’ını kullanır (Codex tarafında deneysel).'} Yasaklı yollarda AgentDock komut metnini denetler, ancak Codex’in sandbox’ı okumayı engellemez.</p>
        : !isMac ? <p className="mt-4 rounded-md bg-yellow-soft px-3 py-2">Windows’ta AgentDock sandbox kuramaz. Bir komuta izin verdiğinizde komut diskinizde her yere yazabilir. Bu yüzden “Her şeyi sor” modu önerilir.</p>
        : <Check checked={config.sandbox} onChange={(v) => void turnOffSandbox(v)} label="macOS sandbox ile sınırla" hint="İzinli klasörlerin dışına yazmayı ve yasaklı yolları okumayı işletim sistemi engeller." />}
      {provider?.apiKeyEnv && <Check checked={config.useApiKey} disabled={!provider.hasApiKey} onChange={(useApiKey) => change({ useApiKey })} label="Abonelik yerine API anahtarı kullan" hint={provider.hasApiKey ? 'Kullanım API hesabınızdan ücretlendirilir.' : 'Önce Ayarlar bölümünde bu sağlayıcı için anahtar kaydedin.'} />}
      <Check checked={Boolean(agent.config.worktree)} disabled={busy} onChange={(v) => void worktree(v)} label="Ayrı Git worktree içinde çalışsın" hint={agent.config.worktree ? agent.config.worktree.path : 'Değişiklik hemen uygulanır ve yeni sohbet başlatır.'} />
    </Dialog>
  )
}
