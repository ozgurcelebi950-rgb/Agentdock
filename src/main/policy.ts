import type { PermissionMode, ToolType } from '@shared/types'
import { isInside, resolveIn } from './paths'

export interface PolicyContext {
  mode: PermissionMode
  cwd: string
  roots: string[]
  denied: string[]
  /** Yolu şu anda düzenleyen başka bir ajan varsa adı. */
  editedBy?: (path: string) => string | undefined
}

export interface PolicyRequest {
  type: ToolType
  command?: string
  paths?: string[]
  /** AgentDock'un kendi MCP araçları. */
  internal?: boolean
}

export interface Decision {
  verdict: 'allow' | 'ask' | 'deny'
  reasons: string[]
  danger: boolean
}

const SEP = String.raw`(?:^|[;&|({\n\`]|\$\(|\b(?:sudo|env|xargs|exec|command|nohup|time|then|do|else)\s+(?:-\S+\s+)*)\s*(?:\w+=\S*\s+)*(?:\S*/)?`
const cmd = (body: string): RegExp => new RegExp(SEP + body, 'i')

const DANGEROUS: [RegExp, string][] = [
  [cmd(String.raw`rm\s+(?:\S+\s+)*-(?:\w*[rf]|-recursive|-force)`), 'Dosyaları geri alınamaz biçimde siler'],
  [cmd(String.raw`(?:sudo|doas|su)\b`), 'Yönetici yetkisi ister'],
  [cmd(String.raw`(?:mkfs\S*|diskutil|fdisk|newfs\S*)\b`), 'Disk yapısını değiştirir'],
  [cmd(String.raw`dd\s.*\bof=`), 'Ham disk veya dosya yazar'],
  [cmd(String.raw`(?:shred|srm)\b`), 'Dosyaları geri alınamaz biçimde siler'],
  [/\bfind\b[^|;&]*\s-(?:delete|exec(?:dir)?|ok)\b/i, 'Toplu dosya işlemi yapar'],
  [cmd(String.raw`git\s+(?:-\S+\s+(?:\S+\s+)?)*push\b.*(?:\s-\w*f|--force|--delete|--mirror|\s[+:]\S)`), 'Uzak depodaki geçmişi değiştirir'],
  [cmd(String.raw`git\s+(?:-\S+\s+(?:\S+\s+)?)*push\b`), 'Kodu uzak depoya gönderir'],
  [cmd(String.raw`git\s+(?:-\S+\s+(?:\S+\s+)?)*(?:reset\s+.*--hard|clean\b|checkout\s+(?:.*\s)?(?:--\s|\.)|restore\b|stash\s+(?:drop|clear)|branch\s+.*-D|filter-branch|filter-repo)`), 'Kaydedilmemiş değişiklikleri veya geçmişi siler'],
  [/\b(?:curl|wget)\b[^;&]*\|\s*(?:sudo\s+)?(?:\S*\/)?(?:ba|z|da|k)?sh\b/i, 'İnternetten indirilen betiği çalıştırır'],
  [/\b(?:curl|wget)\b[^;&]*\|\s*(?:sudo\s+)?(?:\S*\/)?(?:python3?|node|ruby|perl)\b/i, 'İnternetten indirilen betiği çalıştırır'],
  [/\b(?:ba|z|da)?sh\s+(?:-c\s+)?["']?(?:<\(|\$\()\s*(?:curl|wget)/i, 'İnternetten indirilen betiği çalıştırır'],
  [cmd(String.raw`(?:curl|wget)\b.*(?:\s-(?:d|F|T)\b|--data|--form|--upload-file|--post)`), 'Dışarıya veri gönderir'],
  [cmd(String.raw`(?:chmod|chown)\s+(?:\S+\s+)*(?:-\w*R|777)`), 'Dosya izinlerini topluca değiştirir'],
  [cmd(String.raw`(?:killall|pkill|shutdown|reboot|halt)\b`), 'Çalışan süreçleri veya sistemi kapatır'],
  [cmd(String.raw`(?:launchctl|crontab|defaults\s+(?:write|delete)|csrutil|spctl|tccutil|systemsetup|nvram|security)\b`), 'Sistem veya güvenlik ayarına dokunur'],
  [cmd(String.raw`osascript\b`), 'Başka uygulamaları kontrol edebilir'],
  [cmd(String.raw`(?:npm|pnpm|yarn|cargo|gem|twine|vsce)\s+(?:publish|upload|push|unpublish)\b`), 'Herkese açık paket yayınlar'],
  [cmd(String.raw`(?:terraform|pulumi)\s+(?:apply|destroy|up)\b`), 'Canlı altyapıyı değiştirir'],
  [cmd(String.raw`kubectl\s+(?:delete|apply|drain)\b`), 'Canlı altyapıyı değiştirir'],
  [/\bdrop\s+(?:table|database|schema)\b|\btruncate\s+table\b/i, 'Veritabanı verisini siler'],
  [/>\s*\/dev\/(?:disk|rdisk)/i, 'Ham diske yazar'],
  [/:\s*\(\s*\)\s*\{.*\|.*&\s*\}/, 'Sistemi kilitleyen süreç çoğaltması'],
  [/\beval\b|\bbase64\s+(?:-\w*d|--decode)\b.*\|/i, 'Gizlenmiş komut çalıştırabilir'],
  [/>>?\s*["']?(?:~|\$HOME|\/Users\/[^/\s]+)\/\.(?:zshrc|zprofile|bashrc|bash_profile|profile|ssh|gitconfig)/i, 'Kabuk veya SSH yapılandırmasını değiştirir'],
]

export function dangerReasons(command: string): string[] {
  const text = command.replace(/\\\n/g, ' ')
  return [...new Set(DANGEROUS.filter(([re]) => re.test(text)).map(([, reason]) => reason))]
}

/** `/bin/zsh -lc '…'` sarmalını açar; kullanıcı asıl komutu görsün. */
export function unwrapShell(command: string): string {
  const match = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(command.trim())
  if (!match) return command
  return match[1] === "'" ? match[2].replaceAll(`'\\''`, "'").replaceAll(`'"'"'`, "'") : match[2].replace(/\\(["\\$`])/g, '$1')
}

const READERS = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'pwd', 'grep', 'rg', 'stat', 'file', 'du', 'tree', 'which', 'basename', 'dirname', 'diff', 'cmp', 'nl', 'uname', 'date', 'echo'])
const GIT_READERS = new Set(['status', 'log', 'diff', 'show', 'blame', 'ls-files', 'rev-parse', 'shortlog', 'describe'])

/** Yalnızca emin olunan durumlarda true döner: tek komut, yönlendirme ve ikame yok. */
export function isReadOnlyCommand(command: string): boolean {
  const text = command.trim()
  if (!text || /[;&|<>`$\n\\(){}]/.test(text)) return false
  const [name, sub, ...rest] = text.split(/\s+/)
  if (name === 'git') return GIT_READERS.has(sub) && !rest.some((a) => /^--(?:output|ext-diff|textconv)/.test(a))
  if (name === 'rg') return !/\s--(?:pre|hostname-bin)\b/.test(text)
  if (name === 'tree') return !/\s-o\b/.test(text)
  if (name === 'file') return !/\s(?:-C|--compile)\b/.test(text)
  return READERS.has(name)
}

/** Komuttaki yol gibi görünen parçalar. Kesin çözümleme değildir; asıl sınırı Seatbelt uygular. */
export function commandPaths(command: string, cwd: string): string[] {
  const home = process.env.HOME ?? ''
  return (command.match(/"[^"]*"|'[^']*'|[^\s;&|<>()]+/g) ?? [])
    .map((t) => t.replace(/^["']|["']$/g, '').replace(/^\$\{?HOME\}?/, home).replace(/^--?[\w-]+=/, ''))
    .filter((t) => /^(?:\/|~|\.\.?\/|\.\.$|\.)/.test(t) || t.includes('/'))
    .filter((t) => !/^\w+:\/\//.test(t))
    .map((t) => resolveIn(cwd, t))
}

export function decide(req: PolicyRequest, ctx: PolicyContext): Decision {
  const reasons: string[] = []
  let danger = false
  let ask = false
  if (req.internal) return { verdict: 'allow', reasons, danger }

  const roots = ctx.roots.map((r) => resolveIn(ctx.cwd, r))
  const denied = ctx.denied.map((r) => resolveIn(ctx.cwd, r))
  const paths = (req.paths ?? []).map((p) => resolveIn(ctx.cwd, p))
  const touched = req.type === 'command' && req.command ? [...paths, ...commandPaths(req.command, ctx.cwd)] : paths

  const blocked = touched.find((p) => denied.some((d) => isInside(p, d)))
  if (blocked) return { verdict: 'deny', reasons: [`Yasaklı yol: ${blocked}`], danger: true }

  if (ctx.mode === 'readonly') {
    if (req.type === 'edit') return { verdict: 'deny', reasons: ['Ajan salt okunur modda'], danger }
    if (req.type === 'command' && !isReadOnlyCommand(req.command ?? '')) {
      return { verdict: 'deny', reasons: ['Salt okunur modda yalnızca okuma komutları çalışır'], danger }
    }
    if (req.type === 'mcp' || req.type === 'other') ask = true
  }

  if (req.type === 'edit') {
    if (paths.length === 0) {
      ask = true
      reasons.push('Hangi dosyanın değişeceği bildirilmedi')
    }
    const outside = paths.find((p) => !roots.some((r) => isInside(p, r)))
    if (outside) {
      ask = danger = true
      reasons.push(`İzinli klasörlerin dışında: ${outside}`)
    }
    if (paths.some((p) => /\/\.git(?:\/|$)/.test(p))) {
      ask = danger = true
      reasons.push('Git iç dosyalarını değiştirir')
    }
    for (const path of paths) {
      const other = ctx.editedBy?.(path)
      if (other) {
        ask = true
        reasons.push(`Çakışma: bu dosyayı ${other} de düzenliyor`)
      }
    }
    if (ctx.mode === 'ask') ask = true
  }

  if (req.type === 'command') {
    const found = dangerReasons(req.command ?? '')
    if (!req.command) reasons.push('Komut metni bildirilmedi')
    if (found.length) danger = true
    reasons.push(...found)
    const readOnly = isReadOnlyCommand(req.command ?? '')
    const outside = touched.find((p) => !roots.some((r) => isInside(p, r)) && !/^\/(?:usr|bin|opt|dev|private\/tmp|tmp)(?:\/|$)/.test(p))
    if (outside) {
      ask = true
      reasons.push(`Proje dışına erişir: ${outside}`)
    }
    if (found.length || !req.command || ctx.mode === 'ask' || (ctx.mode === 'edit' && !readOnly)) ask = true
  }

  if (req.type === 'read') {
    const outside = paths.find((p) => !roots.some((r) => isInside(p, r)))
    if (outside) {
      ask = true
      reasons.push(`Proje dışından okur: ${outside}`)
    }
  }

  if ((req.type === 'fetch' && ctx.mode === 'ask') || (req.type === 'mcp' && ctx.mode !== 'auto')) ask = true
  return { verdict: ask ? 'ask' : 'allow', reasons, danger }
}
