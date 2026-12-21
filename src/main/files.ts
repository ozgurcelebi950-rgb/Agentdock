import { mkdir, open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type { FileContent, FileEntry } from '@shared/types'
import { guard, realPath, toSlash } from './paths'

const HIDDEN = new Set(['.git', '.DS_Store'])
const MAX_FILE = 5 * 1024 * 1024

export async function list(root: string, dir: string): Promise<FileEntry[]> {
  const full = guard(root, dir)
  const base = realPath(root)
  const entries = await readdir(full, { withFileTypes: true })
  return entries
    .filter((e) => !HIDDEN.has(e.name))
    .map((e) => ({ name: e.name, path: toSlash(relative(base, join(full, e.name))), dir: e.isDirectory() }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'tr', { numeric: true }))
}

export async function read(root: string, path: string): Promise<FileContent> {
  const full = guard(root, path)
  const info = await stat(full)
  if (!info.isFile()) throw new Error('Bu bir dosya değil.')
  const base = { path, mtime: info.mtimeMs, content: '', binary: false, tooLarge: false }
  if (info.size > MAX_FILE) return { ...base, tooLarge: true }
  const data = await readFile(full)
  if (data.subarray(0, 8192).includes(0)) return { ...base, binary: true }
  return { ...base, content: data.toString('utf8') }
}

/** mtime verilirse dosya o zamandan beri değişmediyse yazar; ajan değişikliğinin üzerine sessizce yazılmaz. */
export async function write(root: string, path: string, content: string, mtime: number | null): Promise<{ mtime: number }> {
  const full = guard(root, path)
  const info = await stat(full).catch(() => null)
  if (mtime !== null && info && Math.abs(info.mtimeMs - mtime) > 1) throw new Error('STALE: Dosya siz düzenlerken diskte değişti.')
  const temp = join(dirname(full), `.${Date.now().toString(36)}.agentdock.tmp`)
  await writeFile(temp, content, { mode: info?.mode })
  await rename(temp, full)
  return { mtime: (await stat(full)).mtimeMs }
}

export async function create(root: string, path: string, dir: boolean): Promise<void> {
  const full = guard(root, path)
  if (dir) {
    await mkdir(full)
    return
  }
  await mkdir(dirname(full), { recursive: true })
  await (await open(full, 'wx')).close()
}
