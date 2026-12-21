import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') || path.startsWith('~\\') ? join(homedir(), path.slice(1)) : path
}

/** Sembolik bağları çözer; henüz var olmayan yollarda var olan en yakın üst klasörü çözer. */
export function realPath(path: string): string {
  let current = resolve(path)
  const rest: string[] = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) break
    rest.unshift(basename(current))
    current = parent
  }
  try {
    return join(realpathSync.native(current), ...rest)
  } catch {
    return join(current, ...rest)
  }
}

/** macOS ve Windows dosya sistemleri varsayılan olarak büyük/küçük harfe duyarsızdır. */
const fold = (path: string): string => path.normalize('NFC').toLowerCase()

export function isInside(path: string, root: string): boolean {
  const rel = relative(fold(root), fold(path))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export function resolveIn(cwd: string, path: string): string {
  return realPath(resolve(cwd, expandHome(path)))
}

/** Arayüzden gelen göreli yolu kök klasörün içinde tutar. */
export function guard(root: string, path: string): string {
  const base = realPath(root)
  const full = realPath(resolve(base, path))
  if (!isInside(full, base)) throw new Error('Yol proje klasörünün dışında.')
  return full
}

/** Arayüze giden göreli yollar her sistemde `/` ile ayrılır. */
export const toSlash = (path: string): string => (sep === '/' ? path : path.split(sep).join('/'))
