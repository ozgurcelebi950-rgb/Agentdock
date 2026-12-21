import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DiffPair, GitCommit, GitFile, GitStatus } from '@shared/types'
import { exec, type ExecOptions } from './exec'
import { childEnv } from './env'
import { guard } from './paths'

const MAX_DIFF = 4 * 1024 * 1024

async function git(cwd: string, args: string[], options: ExecOptions = {}) {
  return exec('git', ['-c', 'core.quotePath=false', ...args], {
    ...options, cwd, env: await childEnv({ GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', LC_ALL: 'C' }),
  })
}

const literal = (paths: string[]): string[] => paths.map((p) => `:(literal)${p}`)

/** Yalnızca klasörün kendisi depo köküyse true. */
export async function isRepo(cwd: string): Promise<boolean> {
  return existsSync(join(cwd, '.git'))
}

async function hasHead(cwd: string): Promise<boolean> {
  return (await git(cwd, ['rev-parse', '-q', '--verify', 'HEAD'], { okCodes: [1, 128] })).code === 0
}

export async function status(cwd: string): Promise<GitStatus> {
  if (!(await isRepo(cwd))) return { repo: false, branch: '', ahead: 0, behind: 0, files: [] }
  const { stdout } = await git(cwd, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'])
  const parts = stdout.toString('utf8').split('\0')
  const result: GitStatus = { repo: true, branch: '', ahead: 0, behind: 0, files: [] }
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]
    if (line.startsWith('# branch.head ')) result.branch = line.slice(14)
    else if (line.startsWith('# branch.ab ')) {
      const [, ahead, behind] = /\+(\d+) -(\d+)/.exec(line) ?? []
      result.ahead = Number(ahead)
      result.behind = Number(behind)
    } else if (line.startsWith('? ')) result.files.push({ path: line.slice(2), status: 'untracked' })
    else if (line.startsWith('u ')) result.files.push({ path: line.split(' ').slice(10).join(' '), status: 'conflict' })
    else if (line.startsWith('1 ')) {
      const xy = line.slice(2, 4)
      const state: GitFile['status'] = xy.includes('D') ? 'deleted' : xy[0] === 'A' ? 'added' : 'modified'
      result.files.push({ path: line.split(' ').slice(8).join(' '), status: state })
    } else if (line.startsWith('2 ')) {
      result.files.push({ path: line.split(' ').slice(9).join(' '), status: 'renamed', from: parts[++i] })
    }
  }
  return result
}

export async function log(cwd: string, limit = 50): Promise<GitCommit[]> {
  if (!(await isRepo(cwd)) || !(await hasHead(cwd))) return []
  const { stdout } = await git(cwd, ['log', `-${limit}`, '--format=%H%x1f%s%x1f%an%x1f%at%x1e'])
  return stdout.toString('utf8').split('\x1e').map((r) => r.trim()).filter(Boolean).map((row) => {
    const [hash, subject, author, date] = row.split('\x1f')
    return { hash, subject, author, date: Number(date) * 1000 }
  })
}

export async function diff(cwd: string, path: string, from?: string): Promise<DiffPair> {
  const full = guard(cwd, path)
  const head = await git(cwd, ['show', `HEAD:${from ?? path}`], { okCodes: [128] })
  const before = head.code === 0 ? head.stdout : Buffer.alloc(0)
  const after = existsSync(full) ? readFileSync(full) : Buffer.alloc(0)
  const binary = before.includes(0) || after.includes(0) || before.length > MAX_DIFF || after.length > MAX_DIFF
  return { path, binary, before: binary ? '' : before.toString('utf8'), after: binary ? '' : after.toString('utf8') }
}

export async function init(cwd: string): Promise<void> {
  await git(cwd, ['init', '-q', '-b', 'main'])
}

/** Yalnızca seçilen dosyaları commit'ler; kullanıcının hazırladığı başka dosyalara dokunmaz. */
export async function commit(cwd: string, paths: string[], message: string): Promise<GitCommit> {
  await git(cwd, ['add', '-A', '--', ...literal(paths)])
  await git(cwd, ['commit', '-m', message, '--only', '--', ...literal(paths)])
  return (await log(cwd, 1))[0]
}

export async function discard(cwd: string, paths: string[], trash: (full: string) => Promise<void>): Promise<void> {
  const head = await hasHead(cwd)
  for (const path of paths) {
    const tracked = head && (await git(cwd, ['cat-file', '-e', `HEAD:${path}`], { okCodes: [1, 128] })).code === 0
    if (tracked) await git(cwd, ['restore', '--staged', '--worktree', '--source=HEAD', '--', ...literal([path])])
    else {
      await git(cwd, ['rm', '-q', '--cached', '--ignore-unmatch', '--', ...literal([path])])
      const full = guard(cwd, path)
      if (existsSync(full)) await trash(full)
    }
  }
}

export async function revertCommit(cwd: string, hash: string): Promise<void> {
  if (!/^[0-9a-f]{7,64}$/.test(hash)) throw new Error('Geçersiz commit kimliği.')
  try {
    await git(cwd, ['revert', '--no-edit', hash])
  } catch (error) {
    await git(cwd, ['revert', '--abort'], { okCodes: [1, 128] })
    throw new Error(`Commit geri alınamadı: ${(error as Error).message}`)
  }
}

export async function addWorktree(repo: string, path: string, branch: string): Promise<string> {
  if (!(await isRepo(repo))) throw new Error('Worktree için proje bir Git deposu olmalı.')
  if (!(await hasHead(repo))) throw new Error('Worktree için depoda en az bir commit olmalı.')
  const base = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.toString().trim()
  await git(repo, ['worktree', 'add', '-b', branch, path])
  return base
}

/** Dal silinmez; commit'ler kaybolmaz. */
export async function removeWorktree(repo: string, path: string, force: boolean): Promise<void> {
  if (!existsSync(path)) {
    await git(repo, ['worktree', 'prune'])
    return
  }
  if (!force && (await status(path)).files.length) throw new Error('Worktree içinde commit edilmemiş değişiklik var.')
  await git(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), path])
}

export async function mergeBranch(repo: string, branch: string): Promise<{ merged: boolean; message: string }> {
  const { stdout, stderr, code } = await git(repo, ['merge', '--no-edit', branch], { okCodes: [1, 2, 128] })
  if (code === 0) return { merged: true, message: stdout.toString('utf8').trim() }
  const conflicts = (await git(repo, ['diff', '--name-only', '--diff-filter=U'])).stdout.toString('utf8').trim()
  if (!conflicts) return { merged: false, message: stderr || stdout.toString('utf8').trim() }
  await git(repo, ['merge', '--abort'])
  return { merged: false, message: `Birleştirme çakıştı, geri alındı. Çakışan dosyalar:\n${conflicts}` }
}
