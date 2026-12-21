import type { ChatItem, ToolCall } from '@shared/types'

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>
export interface ToolGroup { kind: 'group'; id: string; tools: ToolItem[] }
export type Row = ChatItem | ToolGroup

const SEARCH = /^(?:WebSearch|Web araması)(?=\s|$)/
const ON_WEB = / on Web$/
const NOUNS: Record<ToolCall['type'], string> = { edit: 'düzenleme', command: 'komut', read: 'okuma', fetch: 'web işlemi', mcp: 'araç çağrısı', other: 'işlem' }

/** Antigravity web aramasını okuma türünde bildirir. */
export const isWeb = (t: ToolCall): boolean => t.type === 'fetch' || (t.type === 'read' && ON_WEB.test(t.title))
const isSearch = (t: ToolCall): boolean => isWeb(t) && (SEARCH.test(t.title) || ON_WEB.test(t.title))

/** CLI'ların ham başlığını okunur yapar. Komutlar olduğu gibi gösterilir. */
export function cleanTitle(t: ToolCall): string {
  if (t.type === 'command') return t.title
  const web = isSearch(t)
  let text = web ? t.title.replace(SEARCH, '').replace(ON_WEB, '').trim() : t.title
  // Yalnızca JSON kaçışı içeren, baştan sona tırnaklı metin açılır.
  if (text.includes('\\"') && /^"(?:[^"\\]|\\.)*"$/.test(text)) text = text.slice(1, -1).replace(/\\(["\\])/g, '$1')
  return web ? `Web araması ${text}`.trim() : text
}

/** Art arda gelen, aynı türde ve bitmiş araç satırlarını birleştirir. */
export function groupItems(items: ChatItem[]): Row[] {
  const rows: Row[] = []
  let run: ToolItem[] = []
  const kind = (i: ToolItem): string => (isWeb(i.tool) ? 'fetch' : i.tool.type)
  const flush = (): void => {
    if (run.length > 1) rows.push({ kind: 'group', id: run[0].id, tools: run })
    else rows.push(...run)
    run = []
  }
  for (const item of items) {
    const joins = item.kind === 'tool' && item.tool.status === 'done'
    if (!joins || (run.length && kind(run[0]) !== kind(item))) flush()
    if (joins) run.push(item)
    else rows.push(item)
  }
  flush()
  return rows
}

export function groupLabel(tools: ToolCall[]): string {
  return `${tools.length} ${tools.every(isSearch) ? 'web araması' : NOUNS[isWeb(tools[0]) ? 'fetch' : tools[0].type]}`
}
