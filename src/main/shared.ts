import { execFile } from 'node:child_process'
import { closeSync, constants, existsSync, openSync, readSync } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { promisify } from 'node:util'
import { isImage } from '@shared/images'
import type { SharedFile } from '@shared/types'
import type { Db } from './db'
import { realPath } from './paths'

const run = promisify(execFile)
export const MAX_SHARED = 50_000_000

/** Uzantı yanlış olabilir; tür ilk baytlardan anlaşılır. */
function sniff(path: string): string | undefined {
  const head = Buffer.alloc(12)
  const fd = openSync(path, 'r')
  try {
    readSync(fd, head, 0, 12, 0)
  } finally {
    closeSync(fd)
  }
  if (head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png'
  if (head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg'
  if (head.toString('latin1', 0, 4) === 'GIF8') return 'image/gif'
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return undefined
}

/** Görseli en çok `edge` piksel kenarlı JPEG'e çevirir. */
export type Resize = (path: string, edge: number) => Promise<Buffer>

/** Ad klasörün dışına çıkamaz; sembolik bağ kabul edilmez. */
export async function fileIn(dir: string, name: string, where: string): Promise<string> {
  const path = join(dir, basename(name))
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile()) throw new Error(`${where} "${basename(name)}" yok.`)
  return path
}

/** Dosyayı temizlenmiş ve klasörde kullanılmayan bir adla yazar, o adı döner. */
export async function saveNew(dir: string, wanted: string, source: string | Uint8Array): Promise<string> {
  const clean = basename(wanted.normalize('NFC')).replace(/[\0-\x1f:]/g, '').replace(/^\.+/, '').slice(0, 120) || 'dosya'
  const ext = extname(clean)
  for (let i = 1; ; i++) {
    const name = i === 1 ? clean : `${clean.slice(0, clean.length - ext.length)} ${i}${ext}`
    const target = join(dir, name)
    if (existsSync(target)) continue
    if (typeof source === 'string') await copyFile(source, target, constants.COPYFILE_EXCL)
    else await writeFile(target, source, { flag: 'wx' })
    return name
  }
}

/** Görseli en çok `edge` piksel kenarla verir. Küçük ve bilinen türdeki dosya olduğu gibi döner. */
export async function readImage(path: string, edge: number, limit: number, resize: Resize = sipsResize): Promise<{ mime: string; data: Buffer }> {
  const mime = sniff(path)
  if (mime && (await stat(path)).size <= limit) return { mime, data: await readFile(path) }
  try {
    return { mime: 'image/jpeg', data: await resize(path, edge) }
  } catch {
    throw new Error(`"${basename(path)}" görsel olarak açılamadı.`)
  }
}

/** Proje başına, bütün ajanların ve kullanıcının dosya bıraktığı klasör. Diskteki dosyalar esastır; tablo yalnızca kimin koyduğunu tutar. */
export class SharedFolder {
  constructor(
    private base: string,
    private db: Db,
    private changed: (projectId: string) => void,
    /** Verilmezse macOS'taki sips kullanılır. */
    private resize?: Resize,
  ) {}

  path(projectId: string): string {
    return join(realPath(this.base), projectId)
  }

  async open(projectId: string): Promise<string> {
    const dir = this.path(projectId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    return dir
  }

  async list(projectId: string): Promise<SharedFile[]> {
    const dir = await this.open(projectId)
    const rows = new Map(this.db.all('SELECT * FROM shared WHERE project_id = ?', projectId).map((r) => [r.name, r]))
    const out: SharedFile[] = []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue
      const info = await stat(join(dir, entry.name)).catch(() => null)
      if (!info) continue
      const row = rows.get(entry.name.normalize('NFC'))
      rows.delete(entry.name.normalize('NFC'))
      out.push({
        name: entry.name, path: join(dir, entry.name), size: info.size, image: isImage(entry.name), mtime: info.mtimeMs,
        author: row?.author, to: row?.to_name ?? undefined, note: row?.note ?? undefined, createdAt: row?.created_at ?? info.birthtimeMs,
      })
    }
    for (const name of rows.keys()) this.db.run('DELETE FROM shared WHERE project_id = ? AND name = ?', projectId, name)
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  async find(projectId: string, name: string): Promise<string> {
    return fileIn(this.path(projectId), name, 'Ortak klasörde')
  }

  async add(projectId: string, source: string | Uint8Array, meta: { name: string; author: string; to?: string; note?: string }): Promise<string> {
    const name = await saveNew(await this.open(projectId), meta.name, source)
    this.db.run('INSERT OR REPLACE INTO shared (project_id, name, author, to_name, note, created_at) VALUES (?, ?, ?, ?, ?, ?)', projectId, name, meta.author, meta.to ?? null, meta.note ?? null, Date.now())
    this.changed(projectId)
    return name
  }

  async image(projectId: string, name: string, edge: number, limit: number): Promise<{ mime: string; data: Buffer }> {
    return readImage(await this.find(projectId, name), edge, limit, this.resize)
  }

  /** Metin dosyasının başı; ikili dosyada undefined. */
  async text(projectId: string, name: string, limit = 60_000): Promise<string | undefined> {
    const data = (await readFile(await this.find(projectId, name))).subarray(0, limit * 2)
    if (data.subarray(0, 8000).includes(0)) return undefined
    const text = data.toString('utf8')
    return text.length > limit ? `${text.slice(0, limit)}\n…` : text
  }
}

/** macOS yedeği: Electron dışında (testlerde) sips ile küçültür. */
async function sipsResize(path: string, edge: number): Promise<Buffer> {
  const temp = await mkdtemp(join(tmpdir(), 'dock-img-'))
  try {
    const out = join(temp, 'o.jpg')
    // -Z küçük görseli büyütür; asıl kenar daha kısaysa o kullanılır.
    const { stdout } = await run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', path], { timeout: 20_000 })
    const size = Math.max(...[...stdout.matchAll(/pixel(?:Width|Height): (\d+)/g)].map((m) => Number(m[1])))
    if (!Number.isFinite(size)) throw new Error('boyut okunamadı')
    await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', String(Math.min(edge, size)), path, '--out', out], { timeout: 20_000 })
    return await readFile(out)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
