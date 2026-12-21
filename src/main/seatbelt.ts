import { homedir, tmpdir } from 'node:os'
import { realPath } from './paths'

const quote = (path: string): string => `"${path.replace(/[\\"]/g, '\\$&')}"`

/** CLI'ların oturum, önbellek ve giriş bilgisi için yazması gereken yerler. */
function stateDirs(): string[] {
  const home = homedir()
  return [
    '.claude', '.codex', '.gemini', '.antigravity', '.config', '.cache', '.npm', '.bun', '.local/share', '.local/state', '.opencode',
    'Library/Caches', 'Library/Keychains', 'Library/Logs', 'Library/Application Support/Claude', 'Library/Application Support/opencode',
  ].map((dir) => `${home}/${dir}`)
}

/**
 * Süreç ağacının tamamına uygulanan macOS profili: yazma yalnızca izinli köklere,
 * yasaklı yollara ne okuma ne yazma. Seatbelt'te son eşleşen kural kazanır.
 */
export function profile(roots: string[], denied: string[]): string {
  const writable = [...roots, ...stateDirs(), tmpdir(), '/tmp', '/var/folders', '/dev'].map(realPath)
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${[...new Set(writable)].map((p) => `(subpath ${quote(p)})`).join(' ')})`,
    `(allow file-write* (regex #"^${homedir().replace(/[.\\+*?()[\]{}|^$]/g, '\\$&')}/\\.claude\\.json"))`,
  ]
  if (denied.length) lines.push(`(deny file-read* file-write* ${denied.map((p) => `(subpath ${quote(realPath(p))})`).join(' ')})`)
  return lines.join('\n')
}

/** Seatbelt yalnızca macOS'ta var; diğer sistemlerde komut olduğu gibi çalışır (arayüz bunu söyler). */
export const sandboxAvailable = process.platform === 'darwin'

export function wrap(command: string, args: string[], roots: string[], denied: string[]): { command: string; args: string[] } {
  if (!sandboxAvailable) return { command, args }
  return { command: '/usr/bin/sandbox-exec', args: ['-p', profile(roots, denied), command, ...args] }
}
