import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { DockEvent } from '@shared/api'
import { parseAntigravity, parseClaude, parseCodex, Usage } from '../../src/main/usage'

// Gerçek CLI çıktılarından alınmış örnekler.
const CODEX = {
  ordinaryUsageAllowed: true,
  rateLimits: { limitId: 'codex', limitName: null, primary: { usedPercent: 3, windowDurationMins: 300, resetsAt: 1797735568 }, secondary: { usedPercent: 1, windowDurationMins: 10080, resetsAt: 1798322368 }, planType: 'plus', rateLimitReachedType: null },
  rateLimitsByLimitId: {
    codex: { limitId: 'codex', limitName: null, primary: { usedPercent: 3, windowDurationMins: 300, resetsAt: 1797735568 }, secondary: { usedPercent: 1, windowDurationMins: 10080, resetsAt: 1798322368 }, planType: 'plus' },
  },
}
const AGY = 'Gemini Models\tWeekly Limit Remaining\t76%\t2026-12-24T22:06:37Z\nGemini Models\tFive Hour Limit Remaining\t90%\t2026-12-20T01:30:08Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t\n'

it('Codex limitleri: pencere süresinden ad, saniyeden milisaniyeye', () => {
  expect(parseCodex(CODEX)).toEqual({
    plan: 'plus', blocked: false,
    windows: [
      { id: 'codex:primary', group: undefined, label: '5 saatlik', used: 3, resetsAt: 1797735568000 },
      { id: 'codex:secondary', group: undefined, label: 'Haftalık', used: 1, resetsAt: 1798322368000 },
    ],
  })
  // Konuşma sırasında gelen bildirim yalnızca tek bir anlık görüntüdür.
  expect(parseCodex({ ...CODEX.rateLimits, rateLimitReachedType: 'rate_limit_reached' }).blocked).toBe(true)
})

it('Antigravity: kalan yüzde kullanılana çevrilir, gruplar ayrılır', () => {
  const { windows } = parseAntigravity(AGY)
  expect(windows.map((w) => [w.group, w.label, w.used])).toEqual([['Gemini', '5 saatlik', 10], ['Gemini', 'Haftalık', 24], ['Claude ve GPT', '5 saatlik', 0], ['Claude ve GPT', 'Haftalık', 0]])
  expect(windows[0].resetsAt).toBe(Date.parse('2026-12-20T01:30:08Z'))
  expect(windows[2].resetsAt).toBeUndefined()
  expect(() => parseAntigravity('Not signed in\n')).toThrow('Not signed in')
})

// Claude 2.1.352'nin gerçek çıktısı.
const CLAUDE = { status: 'allowed', resetsAt: 1797729600, rateLimitType: 'five_hour', overageStatus: 'rejected', isUsingOverage: false, unifiedWindows: { five_hour: { utilization: 0.55, resetsAt: 1797729600, status: 'allowed' }, seven_day: { utilization: 0.13, resetsAt: 1798081200, status: 'allowed' } } }

it('Claude: bütün pencereler unifiedWindows içinden, oran yüzdeye çevrilir', () => {
  expect(parseClaude(CLAUDE)).toEqual([
    { id: 'five_hour', label: '5 saatlik', used: 55, resetsAt: 1797729600000 },
    { id: 'seven_day', label: 'Haftalık', used: 13, resetsAt: 1798081200000 },
  ])
  expect(parseClaude({ rateLimitType: 'seven_day', utilization: 0.63 })[0].used).toBe(63)
  expect(parseClaude({ rateLimitType: 'seven_day', status: 'rejected' })[0].used).toBe(100)
  expect(parseClaude({ status: 'allowed' })).toEqual([])
})

it('servis: okur, yayınlar, API anahtarında okumaz, hata eski değeri korur', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  const events: DockEvent[] = []
  let key = false
  const usage = new Usage({ binary: async () => undefined, apiKey: () => key, active: () => ['codex'], emit: (e) => events.push(e) })
  usage.push('codex', CODEX.rateLimits)
  expect(usage.list()[0].windows).toHaveLength(2)
  await usage.refresh('codex', true)
  expect(usage.list()[0]).toMatchObject({ error: 'CLI bulunamadı.', plan: 'plus', windows: [{ used: 3 }, { used: 1 }] })
  key = true
  await usage.refresh('codex', true)
  expect(usage.list()[0]).toMatchObject({ windows: [], error: expect.stringContaining('API anahtarıyla') })
  usage.push('claude', CLAUDE)
  usage.push('claude', { rateLimitType: 'seven_day', utilization: 0.6 })
  expect(usage.list().find((u) => u.provider === 'claude')!.windows.map((w) => [w.id, w.used])).toEqual([['five_hour', 55], ['seven_day', 60]])
  // Kotasız sağlayıcılar sorulmaz.
  await usage.refresh('opencode', true)
  expect(usage.list().some((u) => u.provider === 'opencode')).toBe(false)
  expect(events.every((e) => e.type === 'usage')).toBe(true)
  usage.dispose()
  vi.useRealTimers()
})

it('son değerler dosyada saklanır, yeniden açılışta okunur', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'usage-')), 'usage.json')
  const deps = { binary: async () => undefined, apiKey: () => false, active: () => [], emit: () => {}, file }
  new Usage(deps).push('claude', CLAUDE)
  expect(new Usage(deps).list()[0]).toMatchObject({ provider: 'claude', windows: [{ used: 55 }, { used: 13 }] })
  writeFileSync(file, 'bozuk')
  expect(new Usage(deps).list()).toEqual([])
})
