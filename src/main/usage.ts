import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import type { DockEvent } from '@shared/api'
import type { ProviderId, ProviderUsage, UsageWindow } from '@shared/types'
import { RpcProcess } from './agents/process'
import { childEnv } from './env'
import { exec } from './exec'

/** CLI'nın kendisinin sorgulanabildiği sağlayıcılar. Claude yalnızca konuşma sırasında bildirir. */
const QUERYABLE: ProviderId[] = ['codex', 'antigravity']
const EVERY = 5 * 60_000
const MIN_GAP = 20_000

const duration = (mins?: number | null): string => {
  if (!mins) return 'Limit'
  if (mins === 10080) return 'Haftalık'
  if (mins % 1440 === 0) return `${mins / 1440} günlük`
  if (mins % 60 === 0) return `${mins / 60} saatlik`
  return `${mins} dakikalık`
}

/** Codex app-server `RateLimitSnapshot` veya `GetAccountRateLimitsResponse`. */
export function parseCodex(raw: any): Omit<ProviderUsage, 'provider' | 'updatedAt'> {
  const snapshots: any[] = raw?.rateLimitsByLimitId ? Object.values(raw.rateLimitsByLimitId) : [raw?.rateLimits ?? raw].filter(Boolean)
  const windows: UsageWindow[] = []
  for (const s of snapshots) {
    const group = s.limitName ?? (s.limitId && s.limitId !== 'codex' ? s.limitId : undefined)
    for (const key of ['primary', 'secondary'] as const) {
      const w = s[key]
      if (!w || typeof w.usedPercent !== 'number') continue
      windows.push({ id: `${s.limitId ?? 'codex'}:${key}`, group, label: duration(w.windowDurationMins), used: w.usedPercent, resetsAt: w.resetsAt ? w.resetsAt * 1000 : undefined })
    }
  }
  const main = raw?.rateLimits ?? snapshots[0]
  return { windows, plan: main?.planType ?? undefined, blocked: Boolean(main?.rateLimitReachedType) || raw?.ordinaryUsageAllowed === false }
}

const AGY_GROUPS: Record<string, string> = { 'Gemini Models': 'Gemini', 'Claude and GPT models': 'Claude ve GPT' }
const AGY_LABELS: [RegExp, string][] = [[/five hour/i, '5 saatlik'], [/weekly/i, 'Haftalık'], [/daily/i, 'Günlük']]

/** `agy usage` çıktısı: grup, ad, kalan yüzde, yenilenme zamanı; sekmeyle ayrılmış. */
export function parseAntigravity(text: string): Omit<ProviderUsage, 'provider' | 'updatedAt'> {
  const windows: UsageWindow[] = []
  for (const line of text.split('\n')) {
    const [group, name, left, reset] = line.split('\t').map((p) => p?.trim())
    const percent = /^(\d+(?:\.\d+)?)%$/.exec(left ?? '')
    if (!group || !name || !percent) continue
    const at = reset ? Date.parse(reset) : NaN
    windows.push({
      id: `${group}:${name}`, group: AGY_GROUPS[group] ?? group, label: AGY_LABELS.find(([re]) => re.test(name))?.[1] ?? name,
      used: Math.max(0, Math.min(100, Math.round(100 - Number(percent[1])))), resetsAt: Number.isNaN(at) ? undefined : at,
    })
  }
  if (!windows.length) throw new Error(text.trim().split('\n')[0] || 'Antigravity kullanım bilgisi vermedi.')
  // Kısa pencere önce; Codex ve Claude ile aynı sıra.
  const rank = (w: UsageWindow): number => ['5 saatlik', 'Günlük', 'Haftalık'].indexOf(w.label) >>> 0
  windows.sort((a, b) => (a.group === b.group ? rank(a) - rank(b) : 0))
  return { windows, blocked: windows.some((w) => w.used >= 100) }
}

const CLAUDE_LABELS: Record<string, string> = { five_hour: '5 saatlik', seven_day: 'Haftalık', seven_day_opus: 'Haftalık (Opus)', seven_day_sonnet: 'Haftalık (Sonnet)' }

const claudeWindow = (type: string, w: any): UsageWindow | undefined => {
  let used = Number(w?.utilization)
  if (!Number.isFinite(used)) used = w?.status === 'rejected' ? 100 : NaN
  else if (used <= 1) used *= 100
  if (!Number.isFinite(used)) return undefined
  const resets = Number(w.resetsAt ?? w.resets_at)
  return { id: type, label: CLAUDE_LABELS[type] ?? type, used: Math.round(used), resetsAt: Number.isFinite(resets) && resets > 0 ? resets * 1000 : undefined }
}

/** Claude stream-json `rate_limit_event.rate_limit_info`: `unifiedWindows` bütün pencereleri 0-1 oranla verir. */
export function parseClaude(info: any): UsageWindow[] {
  if (!info || typeof info !== 'object') return []
  if (info.unifiedWindows && typeof info.unifiedWindows === 'object') {
    return Object.entries(info.unifiedWindows).map(([type, w]) => claudeWindow(type, w)).filter((w): w is UsageWindow => Boolean(w))
  }
  const one = claudeWindow(String(info.rateLimitType ?? 'limit'), info)
  return one ? [one] : []
}

interface UsageDeps {
  binary(id: ProviderId): Promise<string | undefined>
  /** Sağlayıcı API anahtarıyla mı kullanılıyor: abonelik limiti yoktur. */
  apiKey(id: ProviderId): boolean
  /** Ajanı olan sağlayıcılar. */
  active(): ProviderId[]
  emit(event: DockEvent): void
  /** Son değerlerin saklandığı dosya. */
  file?: string
}

/** Sağlayıcıların abonelik limitleri. Değerler yalnızca CLI'dan gelir, tahmin edilmez. */
export class Usage {
  private state = new Map<ProviderId, ProviderUsage>()
  private running = new Map<ProviderId, Promise<void>>()
  private last = new Map<ProviderId, number>()
  private timers = new Set<NodeJS.Timeout>()
  private ticker?: NodeJS.Timeout

  constructor(private deps: UsageDeps) {
    // Claude limiti yalnızca konuşurken bildirir; son değer yeniden açılışta da görünsün.
    try {
      for (const u of JSON.parse(readFileSync(deps.file ?? '', 'utf8')) as ProviderUsage[]) if (Array.isArray(u.windows)) this.state.set(u.provider, u)
    } catch {
      // Dosya yoksa boş başlar.
    }
  }

  start(): void {
    const tick = (): void => void Promise.all(this.deps.active().filter((p) => QUERYABLE.includes(p)).map((p) => this.refresh(p)))
    tick()
    this.ticker = setInterval(tick, EVERY)
    this.ticker.unref?.()
  }

  list(): ProviderUsage[] {
    return [...this.state.values()]
  }

  /** Görev bitince CLI'nın sunucusu güncellensin diye biraz bekleyip okur. */
  turnEnded(provider: ProviderId): void {
    if (!QUERYABLE.includes(provider)) return
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      void this.refresh(provider, true)
    }, 2500)
    this.timers.add(timer)
  }

  refresh(provider: ProviderId, force = false): Promise<void> {
    if (!QUERYABLE.includes(provider)) return Promise.resolve()
    if (!force && Date.now() - (this.last.get(provider) ?? 0) < MIN_GAP) return this.running.get(provider) ?? Promise.resolve()
    const existing = this.running.get(provider)
    if (existing) return existing
    const job = this.read(provider).finally(() => this.running.delete(provider))
    this.running.set(provider, job)
    return job
  }

  /** CLI'nın konuşma sırasında kendiliğinden bildirdiği limit. */
  push(provider: ProviderId, raw: unknown): void {
    if (provider === 'codex') this.set(provider, parseCodex(raw))
    else if (provider === 'claude') {
      const fresh = parseClaude(raw)
      if (!fresh.length) return
      const ids = new Set(fresh.map((w) => w.id))
      const windows = [...(this.state.get('claude')?.windows.filter((w) => !ids.has(w.id)) ?? []), ...fresh].sort((a, b) => a.id.localeCompare(b.id))
      this.set('claude', { windows, blocked: (raw as any)?.status === 'rejected' || windows.some((w) => w.used >= 100) })
    }
  }

  private set(provider: ProviderId, data: Omit<ProviderUsage, 'provider' | 'updatedAt'>): void {
    const usage: ProviderUsage = { provider, updatedAt: Date.now(), ...data }
    this.state.set(provider, usage)
    this.deps.emit({ type: 'usage', usage })
    if (this.deps.file) {
      try {
        writeFileSync(this.deps.file, JSON.stringify(this.list()), { mode: 0o600 })
      } catch {
        // Kayıt yapılamazsa yalnızca bellekte kalır.
      }
    }
  }

  private async read(provider: ProviderId): Promise<void> {
    this.last.set(provider, Date.now())
    if (this.deps.apiKey(provider)) {
      this.set(provider, { windows: [], error: 'API anahtarıyla kullanılıyor. Abonelik limiti yok; ücret API hesabınızdan düşer.' })
      return
    }
    try {
      const bin = await this.deps.binary(provider)
      if (!bin) throw new Error('CLI bulunamadı.')
      this.set(provider, provider === 'codex' ? parseCodex(await readCodex(bin)) : parseAntigravity(await readAntigravity(bin)))
    } catch (error) {
      const old = this.state.get(provider)
      this.set(provider, { windows: old?.windows ?? [], plan: old?.plan, error: (error as Error).message.split('\n')[0].slice(0, 200) })
    }
  }

  dispose(): void {
    clearInterval(this.ticker)
    for (const t of this.timers) clearTimeout(t)
  }
}

async function readCodex(bin: string): Promise<unknown> {
  const rpc = new RpcProcess(() => {}, async () => undefined, () => {})
  try {
    rpc.start(bin, ['app-server'], homedir(), await childEnv())
    await rpc.call('initialize', { clientInfo: { name: 'agentdock', title: 'AgentDock', version: '0.5.0' }, capabilities: null }, 20_000)
    rpc.notify('initialized')
    return await rpc.call('account/rateLimits/read', undefined, 20_000)
  } finally {
    rpc.kill()
  }
}

async function readAntigravity(bin: string): Promise<string> {
  const { stdout, stderr, code } = await exec(bin, ['usage', '--json'], { cwd: homedir(), env: await childEnv(), timeout: 45_000 })
  const text = stdout.toString('utf8')
  let parsed: any
  try {
    parsed = JSON.parse(text.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? '')
  } catch {
    throw new Error(stderr.trim() || text.trim() || `agy usage ${code} koduyla çıktı.`)
  }
  if (parsed.status && parsed.status !== 'SUCCESS') throw new Error(parsed.error ?? parsed.response ?? parsed.status)
  return String(parsed.response ?? '')
}
