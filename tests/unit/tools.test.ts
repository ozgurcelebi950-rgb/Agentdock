import { describe, expect, it } from 'vitest'
import type { ChatItem, ToolCall } from '@shared/types'
import { cleanTitle, groupItems, groupLabel } from '../../src/renderer/src/lib/tools'

let n = 0
const tool = (over: Partial<ToolCall> = {}): ChatItem => {
  const id = `i${++n}`
  return { id, chatId: 'c', turnId: 't', createdAt: n, kind: 'tool', tool: { callId: id, type: 'fetch', title: 'Web araması x', status: 'done', ...over } }
}
const say = (): ChatItem => ({ id: `i${++n}`, chatId: 'c', turnId: 't', createdAt: n, kind: 'assistant', text: 'a' })
const shape = (items: ChatItem[]): (string | number)[] => groupItems(items).map((r) => (r.kind === 'group' ? r.tools.length : r.kind))
const label = (...tools: Partial<ToolCall>[]): string => groupLabel(tools.map((t) => (tool(t) as ChatItem & { kind: 'tool' }).tool))

describe('araç satırları', () => {
  it('ham kaçışlı arama başlığını okunur yapar', () => {
    const t = (title: string, type: ToolCall['type'] = 'read'): string => cleanTitle({ callId: '1', type, title, status: 'done' })
    expect(t('"\\"Ali Veli\\" Tıp" on Web')).toBe('Web araması "Ali Veli" Tıp')
    expect(t('"\\"Ali\\""')).toBe('"Ali"')
    expect(t('WebSearch "Ali" Tıp', 'fetch')).toBe('Web araması "Ali" Tıp')
    expect(t('src/app.ts')).toBe('src/app.ts')
  })
  it('komutlara dokunmaz', () => {
    expect(cleanTitle({ callId: '1', type: 'command', title: '"a \\"b\\""', status: 'done' })).toBe('"a \\"b\\""')
  })
  it('yalnızca ardışık, aynı türde, biten satırları birleştirir', () => {
    expect(shape([tool(), tool(), tool()])).toEqual([3])
    expect(shape([tool()])).toEqual(['tool'])
    expect(shape([tool(), say(), tool()])).toEqual(['tool', 'assistant', 'tool'])
    expect(shape([tool(), tool(), tool({ type: 'edit' })])).toEqual([2, 'tool'])
    expect(shape([])).toEqual([])
  })
  it('hatalı, reddedilen ve süren satırlar açıkta kalır', () => {
    for (const status of ['failed', 'declined', 'running', 'pending'] as const) expect(shape([tool(), tool(), tool({ status }), tool(), tool()])).toEqual([2, 'tool', 2])
  })
  it('web araması ile dosya okumayı ayırır', () => {
    expect(shape([tool({ type: 'read', title: '"a" on Web' }), tool({ type: 'read', title: '"b" on Web' }), tool({ type: 'read', title: 'a.ts' })])).toEqual([2, 'tool'])
  })
  it('özet metni', () => {
    expect(label({}, {})).toBe('2 web araması')
    expect(label({}, { title: 'WebFetch https://a.b' })).toBe('2 web işlemi')
    expect(label({ type: 'edit' }, { type: 'edit' })).toBe('2 düzenleme')
    expect(label({ type: 'command' }, { type: 'command' })).toBe('2 komut')
  })
})
