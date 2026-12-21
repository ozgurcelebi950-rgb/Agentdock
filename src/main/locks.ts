import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { dirname, relative } from 'node:path'
import { isInside, resolveIn, toSlash } from './paths'
import { isReadOnlyCommand } from './policy'

/** dir: klasör ve altındaki her şey. Değilse yalnızca o dosya. Yollar mutlaktır; worktree'ler bu yüzden birbirini kilitlemez. */
export interface Scope {
  path: string
  dir: boolean
}

export type Grant = 'free' | 'waited' | 'forced' | 'cancelled'

export interface Waiting {
  id: string
  agentId: string
  scopes: Scope[]
  since: number
  resolve(grant: Grant): void
}

const same = (a: string, b: string): boolean => isInside(a, b) && isInside(b, a)
const covers = (a: Scope, b: Scope): boolean => (a.dir ? isInside(b.path, a.path) : !b.dir && same(a.path, b.path))
export const overlaps = (a: Scope, b: Scope): boolean => covers(a, b) || covers(b, a)
const clash = (a: Scope[], b: Scope[]): boolean => a.some((x) => b.some((y) => overlaps(x, y)))

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Dosyanın klasörünü kilitler. Proje kökündeki dosyada yalnızca dosya kilitlenir; yoksa bütün proje dururdu. */
export function scopesFor(cwd: string, paths: string[]): Scope[] {
  const out: Scope[] = []
  for (const path of paths.map((p) => resolveIn(cwd, p))) {
    if (!isInside(path, cwd) || /\/(?:\.git|node_modules)(?:\/|$)/.test(`/${toSlash(relative(cwd, path))}`)) continue
    const parent = dirname(path)
    const scope = isDir(path) ? { path, dir: true } : same(parent, cwd) ? { path, dir: false } : { path: parent, dir: true }
    if (!out.some((s) => covers(s, scope))) out.push(scope)
  }
  return out
}

/** Yazma kilitleri ve bekleme sırası. Kilit, ajanın turu bitene kadar sürer. */
export class FolderLocks {
  private held = new Map<string, Scope[]>()
  private waits: Waiting[] = []

  constructor(private changed: () => void = () => {}) {}

  of(agentId: string): Scope[] {
    return this.held.get(agentId) ?? []
  }

  waiting(agentId?: string): Waiting[] {
    return agentId ? this.waits.filter((w) => w.agentId === agentId) : this.waits
  }

  /** Bu alanlardan birini tutan veya daha önce sıraya giren ajanlar. */
  private blockers(agentId: string, scopes: Scope[], before: Waiting[]): string[] {
    const mine = this.of(agentId)
    const needed = scopes.filter((s) => !mine.some((m) => covers(m, s)))
    if (!needed.length) return []
    const out = new Set<string>()
    for (const [id, held] of this.held) if (id !== agentId && clash(held, needed)) out.add(id)
    // Zaten bizi bekleyen birinin arkasına geçmek kilitlenme doğurur.
    for (const w of before) if (w.agentId !== agentId && clash(w.scopes, needed) && !clash(w.scopes, mine)) out.add(w.agentId)
    return [...out]
  }

  blockersOf(wait: Waiting): string[] {
    return this.blockers(wait.agentId, wait.scopes, this.waits.slice(0, this.waits.indexOf(wait)))
  }

  /** Beklenen ajan da (dolaylı olarak) bizi bekliyorsa kimse ilerleyemez. */
  deadlocked(wait: Waiting): boolean {
    const seen = new Set<string>()
    const visit = (agentId: string): boolean => {
      if (agentId === wait.agentId) return true
      if (seen.has(agentId)) return false
      seen.add(agentId)
      return this.waiting(agentId).some((w) => this.blockersOf(w).some(visit))
    }
    return this.blockersOf(wait).some(visit)
  }

  private take(agentId: string, scopes: Scope[]): void {
    const held = this.of(agentId)
    const fresh = scopes.filter((s) => !held.some((h) => covers(h, s)))
    if (fresh.length) this.held.set(agentId, [...held.filter((h) => !fresh.some((f) => covers(f, h))), ...fresh])
  }

  /** Boşsa hemen alır, değilse sırası gelince çözülür. */
  async acquire(agentId: string, scopes: Scope[]): Promise<Grant> {
    if (!scopes.length) return 'free'
    if (!this.blockers(agentId, scopes, this.waits).length) {
      this.take(agentId, scopes)
      this.changed()
      return 'free'
    }
    return new Promise((resolve) => {
      this.waits.push({ id: randomUUID(), agentId, scopes, since: Date.now(), resolve })
      this.changed()
    })
  }

  /** Sormadan yazan araçlar için: boşsa kilitler, doluysa dokunmaz. */
  note(agentId: string, scopes: Scope[]): void {
    const free = scopes.filter((s) => !this.blockers(agentId, [s], this.waits).length)
    if (!free.length || free.every((s) => this.of(agentId).some((h) => covers(h, s)))) return
    this.take(agentId, free)
    this.changed()
  }

  release(agentId: string, only?: Scope[]): void {
    const held = this.held.get(agentId)
    if (!held) return
    const rest = only ? held.filter((h) => !only.some((o) => covers(o, h))) : []
    if (rest.length) this.held.set(agentId, rest)
    else this.held.delete(agentId)
    this.advance()
  }

  /** Beklemeyi bitirir. forced: kilidi almadan devam eder. */
  settle(waitId: string, grant: 'forced' | 'cancelled'): void {
    const wait = this.waits.find((w) => w.id === waitId)
    if (!wait) return
    this.waits = this.waits.filter((w) => w !== wait)
    wait.resolve(grant)
    this.advance()
  }

  cancel(agentId: string): void {
    for (const w of this.waiting(agentId)) this.settle(w.id, 'cancelled')
  }

  private advance(): void {
    for (let i = 0; i < this.waits.length;) {
      const wait = this.waits[i]
      if (this.blockersOf(wait).length) i++
      else {
        this.waits.splice(i, 1)
        this.take(wait.agentId, wait.scopes)
        wait.resolve('waited')
      }
    }
    this.changed()
  }
}

// ---- kabuk komutlarının yazdığı yerler

const WRITERS = /^(?:rm|rmdir|mv|cp|touch|mkdir|tee|ln|install|truncate|chmod|rsync|unlink|patch|ditto)$/
/** Hangi dosyalara yazacağı komuttan anlaşılmayan, ama çok dosya değiştirebilen komutlar. */
const BROAD = [
  /\b(?:prettier|biome|dprint|rustfmt|gofmt|goimports|black|isort|autopep8|yapf|clang-format|swiftformat|ktlint)\b/i,
  /\b(?:eslint|ruff|stylelint|rubocop|clippy)\b.*(?:--fix|\s-[aA]\b|\sformat\b)/i,
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:format|fmt|lint:fix|fix|codegen|generate|install|i|add|remove|uninstall|update|upgrade|ci)\b/i,
  /\b(?:cargo|go|dart|deno|mix|terraform)\s+(?:fmt|fix|generate)\b/i,
  /\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:checkout|switch|stash|reset|pull|merge|rebase|cherry-pick|revert|apply|am|clean|restore)\b/i,
  /\b(?:python3?|node|ruby|perl|deno|bun)\s+(?:\S+\s+)*(?:-c|-e|-i|-p?i\S*|-)(?:\s|$)/i,
  /\b(?:python3?|node|ruby|perl|(?:ba|z)?sh)\b[^;&|\n]*<</i,
  /\bfind\b.*\s-(?:delete|exec)/i,
  /\bxargs\b/i,
]

interface Word {
  text: string
  /** Önündeki yönlendirme: > veya >> */
  to?: string
}

/** Tırnakları gözeterek basit komutlara böler. Tam bir kabuk çözümleyicisi değildir. */
function segments(command: string): { raw: string; words: Word[] }[] {
  const out: { raw: string; words: Word[] }[] = []
  let words: Word[] = [], raw = '', word: string | null = null, to: string | undefined, quote = ''
  const endWord = (): void => {
    if (word !== null) (words.push({ text: word, to }), (to = undefined))
    word = null
  }
  const end = (): void => {
    endWord()
    if (words.length) out.push({ raw: raw.trim(), words })
    words = []
    raw = ''
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote) {
      raw += c
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"' && i + 1 < command.length) (word += command[++i], (raw += command[i]))
      else word += c
    } else if (c === '"' || c === "'") (quote = c, (word ??= ''), (raw += c))
    else if (c === '\\' && i + 1 < command.length) {
      raw += c + command[++i]
      if (command[i] !== '\n') word = (word ?? '') + command[i]
    } else if (c === '>') {
      // 2>&1 ve &> biçimleri dosya adı taşımayabilir.
      if (word !== null && /^\d$/.test(word)) word = null
      endWord()
      raw += c
      to = '>'
      if (command[i + 1] === '>') (to = '>>', (raw += command[++i]))
      if (command[i + 1] === '|') raw += command[++i]
      if (command[i + 1] === '&') {
        to = undefined
        while (/[&\d-]/.test(command[i + 1] ?? '')) raw += command[++i]
      }
    } else if (c === '&' && command[i + 1] === '>') (endWord(), (raw += c))
    else if (/[;|&\n(){}]/.test(c)) end()
    else if (/\s/.test(c)) (endWord(), (raw += c))
    else (word = (word ?? '') + c, (raw += c))
  }
  end()
  return out
}

export interface CommandWrites {
  paths: string[]
  /** İçeriğin tümünü değiştiren hedefler; eski içeriğe göre yazılmış olabilir. */
  overwrites: string[]
  broad: boolean
}

export function commandWrites(command: string, cwd: string): CommandWrites {
  const paths = new Set<string>(), overwrites = new Set<string>()
  const broad = BROAD.some((re) => re.test(command))
  for (const m of command.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) paths.add(resolveIn(cwd, m[1].trim()))
  // Heredoc gövdesi komut değildir.
  const text = command.replace(/(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n\s*\3(?=\n|$)/g, '$1')
  let base = cwd
  for (const { raw, words } of segments(text)) {
    for (const w of words) {
      if (!w.to || !w.text || w.text.startsWith('/dev/')) continue
      const full = resolveIn(base, w.text)
      paths.add(full)
      if (w.to === '>') overwrites.add(full)
    }
    const plain = words.filter((w) => !w.to).map((w) => w.text)
    while (plain.length && (/^\w+=/.test(plain[0]) || /^(?:sudo|env|command|exec|nohup|time|then|do|else)$/.test(plain[0]))) plain.shift()
    const name = plain[0]?.split('/').at(-1) ?? ''
    const args = plain.slice(1).filter((a) => a && !a.startsWith('-'))
    if (name === 'cd') {
      if (args[0]) base = resolveIn(base, args[0])
      continue
    }
    if (!name || isReadOnlyCommand(raw)) continue
    const targets = WRITERS.test(name) ? args
      : name === 'sed' && plain.some((a) => /^-\w*i|^--in-place/.test(a)) ? args.slice(plain.some((a) => /^-\w*e$/.test(a)) ? 0 : 1)
      : name === 'git' && /^(?:mv|rm)$/.test(plain[1] ?? '') ? args.slice(1)
      : []
    for (const t of targets) {
      // Joker karakterli yolda sabit kalan klasör alınır.
      const glob = t.search(/[*?[]/)
      paths.add(resolveIn(base, glob < 0 ? t : t.slice(0, t.lastIndexOf('/', glob) + 1) || '.'))
    }
  }
  return { paths: [...paths], overwrites: [...overwrites], broad }
}
