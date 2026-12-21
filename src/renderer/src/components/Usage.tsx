import { Gauge, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import type { Agent, ProviderId, ProviderUsage, UsageWindow } from '@shared/types'
import { ago } from '../lib/format'
import { useStore } from '../store'
import { IconButton, Popover } from './ui'

const api = window.dock
const NAMES: Partial<Record<ProviderId, string>> = { codex: 'Codex', antigravity: 'Antigravity', claude: 'Claude Code' }
const SHORT: Record<string, string> = { '5 saatlik': '5 sa', Haftalık: 'hafta' }
const TINY: Record<string, string> = { '5 saatlik': '5sa', Haftalık: 'hf' }
const PLANS: Record<string, string> = { plus: 'Plus', pro: 'Pro', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu', free: 'Ücretsiz', go: 'Go' }

const tone = (used: number): string => (used >= 90 ? 'text-red' : used >= 70 ? 'text-yellow' : 'text-dim')
const bar = (used: number): string => (used >= 90 ? 'bg-red' : used >= 70 ? 'bg-yellow' : 'bg-blue')

/** "2 sa 15 dk sonra (14:30)" */
export function until(at: number): string {
  const mins = Math.max(0, Math.round((at - Date.now()) / 60_000))
  const clock = new Date(at).toLocaleString('tr-TR', mins >= 1440 ? { weekday: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' })
  const span = mins < 60 ? `${mins} dk` : mins < 1440 ? `${Math.floor(mins / 60)} sa ${mins % 60} dk` : `${Math.floor(mins / 1440)} gün ${Math.floor((mins % 1440) / 60)} sa`
  return `${span} sonra (${clock})`
}

/** Antigravity'de Gemini ile Claude/GPT modellerinin kotası ayrıdır; ajanın modeline göre seçilir. */
export function relevant(usage: ProviderUsage, model?: string): UsageWindow[] {
  const groups = new Set(usage.windows.map((w) => w.group))
  if (groups.size < 2) return usage.windows
  const wanted = /claude|gpt|oss|sonnet|opus/i.test(model ?? '') ? 'Claude ve GPT' : 'Gemini'
  const own = usage.windows.filter((w) => w.group === wanted)
  return own.length ? own : usage.windows
}

function Window({ w }: { w: UsageWindow }) {
  return (
    <div className="py-1.5">
      <div className="flex items-baseline gap-2">
        <span className="font-medium">{w.label}</span>
        <span className="flex-1" />
        <span className={`tabular-nums ${tone(w.used)}`}>%{w.used} kullanıldı</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-sunk" role="progressbar" aria-label={`${w.label} limit`} aria-valuenow={w.used} aria-valuemin={0} aria-valuemax={100}>
        <div className={`h-full rounded-full ${bar(w.used)}`} style={{ width: `${Math.min(100, Math.max(w.used, 1))}%` }} />
      </div>
      {w.resetsAt && <p className="mt-1 text-[12px] text-dim">Yenilenme: {until(w.resetsAt)}</p>}
    </div>
  )
}

export function UsageDetails({ provider, model }: { provider: ProviderId; model?: string }) {
  const usage = useStore((s) => s.usage[provider])
  const [busy, setBusy] = useState(false)
  const refresh = async (): Promise<void> => {
    setBusy(true)
    try {
      await api.call('usage.list', { refresh: provider })
    } catch {
      // Hata usage.error olarak gelir.
    } finally {
      setBusy(false)
    }
  }
  const mine = usage ? relevant(usage, model) : []
  const others = usage?.windows.filter((w) => !mine.includes(w)) ?? []
  const group = mine[0]?.group
  return (
    <div className="px-2.5 py-2">
      <div className="flex items-center gap-2">
        <p className="font-semibold">{NAMES[provider]} kullanım limiti</p>
        {usage?.plan && <span className="rounded bg-sunk px-1.5 text-[12px] text-dim">{PLANS[usage.plan] ?? usage.plan}</span>}
        <span className="flex-1" />
        {provider !== 'claude' && <IconButton label="Limiti yenile" disabled={busy} onClick={() => void refresh()}><RefreshCw size={13} className={busy ? 'animate-spin' : ''} /></IconButton>}
      </div>
      {usage?.blocked && <p className="mt-1.5 rounded bg-red-soft px-2 py-1 text-red">Limit doldu. Yenilenene kadar bu CLI yanıt vermeyebilir.</p>}
      {group && <p className="mt-1.5 text-[12px] font-medium text-dim">{group} modelleri (bu ajanın modeli)</p>}
      {mine.map((w) => <Window key={w.id} w={w} />)}
      {others.length > 0 && <>
        <p className="mt-2 text-[12px] font-medium text-dim">{others[0].group ?? 'Diğer'} modelleri</p>
        {others.map((w) => <Window key={w.id} w={w} />)}
      </>}
      {usage?.error && <p className="selectable mt-1.5 text-[12px] text-red">{usage.error}</p>}
      {!usage && <p className="mt-1.5 text-dim">{provider === 'claude' ? 'Claude Code limitini ilk görevden sonra bildirir. Bir görev verince burada görünür.' : busy ? 'CLI’dan okunuyor…' : 'Henüz okunmadı.'}</p>}
      {usage && !usage.windows.length && !usage.error && <p className="mt-1.5 text-dim">CLI bu hesap için limit bildirmedi.</p>}
      <p className="mt-2 border-t border-line pt-1.5 text-[12px] text-dim">
        {usage ? `CLI’dan alındı, ${ago(usage.updatedAt)}.` : 'Değerler yalnızca CLI’dan gelir.'} Görev bitince ve 5 dakikada bir yenilenir.
      </p>
    </div>
  )
}

/** Ajan başlığındaki gösterge: ajanın kullandığı kotanın en dolu iki penceresi. */
export function UsageChip({ agent }: { agent: Agent }) {
  const usage = useStore((s) => s.usage[agent.provider])
  const model = useStore((s) => agent.config.model ?? s.runtimes[agent.id]?.currentModel)
  if (!NAMES[agent.provider] || agent.config.useApiKey) return null
  const windows = usage ? relevant(usage, model) : []
  const label = windows.length ? windows.map((w) => `${w.label} %${w.used}`).join(', ') : 'Limit bilgisi henüz yok'
  return (
    <Popover width={300} align="end" trigger={(open, toggle) => (
      <button type="button" aria-label={`Kullanım limiti: ${label}`} title={label} onClick={() => {
        if (!open && agent.provider !== 'claude' && (!usage || Date.now() - usage.updatedAt > 30_000)) void api.call('usage.list', { refresh: agent.provider }).catch(() => {})
        toggle()
      }} className={`inline-flex h-6 shrink-0 items-center gap-1.5 @max-[260px]/head:hidden rounded-md px-1.5 text-[12px] tabular-nums hover:bg-sunk ${usage?.blocked ? 'text-red' : 'text-dim'}`}>
        {!windows.length && <Gauge size={12} className="shrink-0" />}
        {windows.length ? windows.map((w) => (
          <span key={w.id} className={w.used >= 90 ? 'font-semibold text-red' : w.used >= 70 ? 'font-semibold text-ink' : ''}>
            <span className="@max-[520px]/head:hidden">{SHORT[w.label] ?? w.label} </span>
            <span className="hidden @max-[520px]/head:inline @max-[330px]/head:hidden">{TINY[w.label] ?? w.label} </span>
            %{w.used}
          </span>
        )) : <span className="text-dim">{usage?.error ? '!' : '–'}</span>}
      </button>
    )}>
      {() => <UsageDetails provider={agent.provider} model={model} />}
    </Popover>
  )
}
