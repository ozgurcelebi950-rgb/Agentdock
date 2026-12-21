import { RotateCcw, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { GitCommit, GitStatus } from '@shared/types'
import { ago, baseName } from '../lib/format'
import { attempt, confirm, openDock, toast, useStore } from '../store'
import { Button, Empty, IconButton } from './ui'

const api = window.dock
const MARK = { added: ['E', 'text-green'], untracked: ['Y', 'text-green'], modified: ['D', 'text-blue'], deleted: ['S', 'text-red'], renamed: ['A', 'text-blue'], conflict: ['!', 'text-red'] } as const
const NAMES = { added: 'Eklendi', untracked: 'Yeni', modified: 'Değişti', deleted: 'Silindi', renamed: 'Adı değişti', conflict: 'Çakışma' }

export function Git({ root }: { root: string }) {
  const projectId = useStore((s) => s.project!.id)
  const tick = useStore((s) => s.fsTick)
  const agent = useStore((s) => s.agents.find((a) => a.config.worktree?.path === root))
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [log, setLog] = useState<GitCommit[]>([])
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const [s, l] = await Promise.all([attempt(api.call('git.status', { projectId, root })), attempt(api.call('git.log', { projectId, root }))])
    if (s) setStatus(s)
    if (l) setLog(l)
  }, [projectId, root])
  useEffect(() => {
    const t = setTimeout(() => void load(), 250)
    return () => clearTimeout(t)
  }, [load, tick])

  const act = async (job: Promise<unknown>, done?: string): Promise<void> => {
    setBusy(true)
    if ((await attempt(job.then(() => true))) && done) toast(done)
    await load()
    setBusy(false)
  }
  if (!status) return null
  if (!status.repo) {
    return <Empty>Bu klasör bir Git deposu değil. Ajan değişiklikleri yine takip edilir; commit ve worktree için depo gerekir.<Button className="mt-3" onClick={() => void act(api.call('git.init', { projectId, root }), 'Git deposu oluşturuldu.')}>Git deposu oluştur</Button></Empty>
  }
  const chosen = status.files.filter((f) => !skipped.has(f.path))
  const commit = async (): Promise<void> => {
    await act(api.call('git.commit', { projectId, root, paths: chosen.flatMap((f) => (f.from ? [f.path, f.from] : [f.path])), message: text }).then(() => setText('')), 'Commit oluşturuldu.')
  }
  const discard = async (path: string, from?: string): Promise<void> => {
    if (await confirm({ title: `${baseName(path)} geri alınsın mı?`, detail: 'Dosya son commit durumuna döner. Commit edilmemiş değişiklik kaybolur; yeni dosyalar çöp kutusuna taşınır.', action: 'Geri al', danger: true })) {
      await act(api.call('git.discard', { projectId, root, paths: from ? [path, from] : [path] }))
    }
  }
  const merge = async (): Promise<void> => {
    if (!agent) return
    if (!(await confirm({ title: 'Ana projeye birleştirilsin mi?', detail: `${agent.config.worktree!.branch} dalı projenin açık dalına birleştirilir. Çakışma olursa işlem geri alınır.`, action: 'Birleştir' }))) return
    const result = await attempt(api.call('git.mergeWorktree', { agentId: agent.id }))
    if (result) toast(result.message, result.merged ? 'info' : 'error')
  }
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 pb-2">
        <span className="min-w-0 flex-1 truncate font-medium" title={status.branch}>{status.branch}</span>
        {(status.ahead > 0 || status.behind > 0) && <span className="text-[12px] text-dim">{status.ahead} ileri, {status.behind} geri</span>}
        {agent && <Button onClick={() => void merge()}>Birleştir</Button>}
      </div>
      {status.files.length > 0 && (
        <div className="shrink-0 px-3 pb-2">
          <textarea className="field resize-none" rows={2} value={text} onChange={(e) => setText(e.target.value)} aria-label="Commit mesajı" placeholder="Commit mesajı" />
          <Button kind="primary" className="mt-1 w-full" disabled={busy || !text.trim() || !chosen.length} onClick={() => void commit()}>{chosen.length} dosyayı commit et</Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {!status.files.length && <Empty>Commit edilmemiş değişiklik yok.</Empty>}
        {status.files.map((f) => (
          <div key={f.path} className="group flex h-7 items-center gap-1.5 rounded-md px-1.5 hover:bg-raised">
            <input type="checkbox" aria-label={`${f.path} commit'e dahil`} checked={!skipped.has(f.path)} className="accent-[var(--blue)]"
              onChange={() => setSkipped((s) => {
                const next = new Set(s)
                if (!next.delete(f.path)) next.add(f.path)
                return next
              })} />
            <button type="button" title={f.path} onClick={() => openDock()?.openDiff({ type: 'git', root, path: f.path, from: f.from })} className="min-w-0 flex-1 truncate text-left">{baseName(f.path)} <span className="text-dim">{f.path.split('/').slice(0, -1).join('/')}</span></button>
            <IconButton label="Değişikliği geri al" className="size-5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => void discard(f.path, f.from)}><Undo2 size={12} /></IconButton>
            <span title={NAMES[f.status]} className={`w-3 text-center font-semibold ${MARK[f.status][1]}`}>{MARK[f.status][0]}</span>
          </div>
        ))}
        {log.length > 0 && <h3 className="px-1.5 pt-4 pb-1 font-semibold">Son commit'ler</h3>}
        {log.map((c) => (
          <div key={c.hash} className="group flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-raised">
            <div className="min-w-0 flex-1" title={`${c.hash.slice(0, 10)} ${c.subject}`}>
              <div className="truncate">{c.subject}</div>
              <div className="truncate text-[12px] text-dim">{c.author}, {ago(c.date)}</div>
            </div>
            <IconButton label="Bu commit'i tersine çevir" className="size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={async () => {
              if (await confirm({ title: 'Commit tersine çevrilsin mi?', detail: `"${c.subject}" değişikliklerini geri alan yeni bir commit oluşturulur. Geçmiş silinmez.`, action: 'Tersine çevir' })) await act(api.call('git.revert', { projectId, root, hash: c.hash }), 'Ters commit oluşturuldu.')
            }}><RotateCcw size={12} /></IconButton>
          </div>
        ))}
      </div>
    </div>
  )
}
