import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentChange, DiffPair } from '@shared/types'
import { exec, KeyedLock, type ExecOptions } from './exec'

const EXCLUDE = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.DS_Store', '.next/', '.turbo/', '.gradle/', 'DerivedData/', 'Pods/', 'target/', '.env', '.env.*', '*.pem', '*.key', '*.p12']

export interface TreeChange {
  path: string
  status: AgentChange['status']
}

/**
 * Çalışma klasörünün anlık görüntüleri. Nesneler uygulama verisindeki ayrı bir depoda durur,
 * projenin kendi .git klasörü değişmez.
 */
export class Snapshots {
  private lock = new KeyedLock()

  constructor(private dir: string) {}

  private gitDir(cwd: string): string {
    return join(this.dir, createHash('sha256').update(cwd).digest('hex').slice(0, 24))
  }

  private git(cwd: string, args: string[], options: ExecOptions = {}) {
    const gitDir = this.gitDir(cwd)
    return gitMissing(exec(process.platform === 'darwin' ? '/usr/bin/git' : 'git', ['-c', 'core.quotePath=false', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'gc.auto=0', ...args], {
      ...options,
      cwd,
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: gitDir,
        // Windows programları SystemRoot ve geçici klasör olmadan düzgün çalışmaz.
        ...(process.platform === 'win32' ? Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'PATHEXT', 'ComSpec'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []))) : {}), GIT_DIR: gitDir, GIT_WORK_TREE: cwd,
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      },
    }))
  }

  /** Klasörün o anki ağaç kimliğini döndürür. */
  take(cwd: string): Promise<string> {
    return this.lock.run(cwd, async () => {
      const gitDir = this.gitDir(cwd)
      if (!existsSync(join(gitDir, 'HEAD'))) {
        mkdirSync(gitDir, { recursive: true })
        await this.git(cwd, ['init', '-q'])
        writeFileSync(join(gitDir, 'info', 'exclude'), EXCLUDE.join('\n') + '\n')
      }
      await this.git(cwd, ['add', '-A', '--ignore-errors', '.'], { timeout: 120_000, okCodes: [1] })
      return (await this.git(cwd, ['write-tree'])).stdout.toString().trim()
    })
  }

  async compare(cwd: string, from: string, to: string): Promise<TreeChange[]> {
    if (from === to) return []
    const { stdout } = await this.git(cwd, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', from, to])
    const parts = stdout.toString('utf8').split('\0')
    const out: TreeChange[] = []
    for (let i = 0; i + 1 < parts.length; i += 2) {
      out.push({ path: parts[i + 1], status: parts[i] === 'A' ? 'added' : parts[i] === 'D' ? 'deleted' : 'modified' })
    }
    return out
  }

  private async blob(cwd: string, tree: string, path: string): Promise<Buffer> {
    const { stdout, code } = await this.git(cwd, ['show', `${tree}:${path}`], { okCodes: [128] })
    return code === 0 ? stdout : Buffer.alloc(0)
  }

  async diff(cwd: string, from: string, to: string, path: string): Promise<DiffPair> {
    const [before, after] = await Promise.all([this.blob(cwd, from, path), this.blob(cwd, to, path)])
    const binary = before.includes(0) || after.includes(0)
    return { path, binary, before: binary ? '' : before.toString('utf8'), after: binary ? '' : after.toString('utf8') }
  }

  /** Turun bu dosyada yaptığını geri alır. Dosya sonradan değiştiyse yalnızca o turun satırlarını geri almaya çalışır. */
  revert(cwd: string, from: string, to: string, path: string): Promise<void> {
    return this.lock.run(cwd, async () => {
      const { stdout } = await this.git(cwd, ['diff-tree', '-p', '--binary', '--full-index', '--no-renames', from, to, '--', `:(literal)${path}`])
      if (!stdout.length) return
      const patch = stdout.toString('binary')
      const file = join(this.gitDir(cwd), 'revert.patch')
      writeFileSync(file, Buffer.from(patch, 'binary'))
      try {
        await this.git(cwd, ['apply', '-R', '--whitespace=nowarn', file])
      } catch {
        throw new Error('Dosya bu değişiklikten sonra yeniden düzenlenmiş; otomatik geri alınamadı.')
      } finally {
        rmSync(file, { force: true })
      }
    })
  }

  forget(cwd: string): void {
    rmSync(this.gitDir(cwd), { recursive: true, force: true })
  }
}

/** Git yoksa ajan değişiklikleri izlenemez; kullanıcıya ne yapacağını söyler. */
export function gitMissing<T>(job: Promise<T>): Promise<T> {
  return job.catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    throw new Error(process.platform === 'win32'
      ? 'Git bulunamadı. AgentDock ajan değişikliklerini Git ile izler. https://git-scm.com/download/win adresinden "Git for Windows" kurup AgentDock’u yeniden açın.'
      : 'Git bulunamadı. Terminalde "xcode-select --install" çalıştırıp AgentDock’u yeniden açın.')
  })
}
