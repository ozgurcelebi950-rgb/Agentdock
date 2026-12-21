import { Lock } from 'lucide-react'
import { useEffect, useState } from 'react'
import { attempt, useStore } from '../store'
import { Button, MenuItem, Popover } from './ui'

const api = window.dock
const names = (paths: string[]): string => paths.map((p) => (p === '.' ? 'proje kökü' : p)).join(', ')

/** Ajanın yazmak için tuttuğu klasörler. */
export function LockChip({ agentId }: { agentId: string }) {
  const locks = useStore((s) => s.locks)
  const held = locks.held.filter((h) => h.agentId === agentId)
  if (!held.length) return null
  const text = names(held.map((h) => h.path))
  return (
    <Popover width={260} trigger={(_o, toggle) => (
      <button type="button" onClick={toggle} title={`Kilitli: ${text}`} aria-label={`Kilitli: ${text}`} className="inline-flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-[12px] text-dim hover:bg-sunk hover:text-ink">
        <Lock size={11} className="shrink-0" /><span className="truncate">{text}</span>
      </button>
    )}>
      {(close) => <>
        <p className="px-2.5 py-1.5 text-[12px] text-dim">Görev bitene kadar buraya yalnızca bu ajan yazar.</p>
        {held.map((h) => <p key={h.path} className="px-2.5 py-0.5 font-mono text-[12px] break-all">{h.path}{h.dir ? '/' : ''}</p>)}
        <MenuItem detail="Sıradaki ajan hemen başlar. Bu ajan yeniden yazmak isterse sıraya girer." onClick={() => (close(), void attempt(api.call('lock.release', { agentId })))}>Kilidi aç</MenuItem>
      </>}
    </Popover>
  )
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return <span className="font-normal tabular-nums">{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>
}

export function WaitCard({ agentId }: { agentId: string }) {
  const locks = useStore((s) => s.locks)
  const agents = useStore((s) => s.agents)
  const wait = locks.waits.find((w) => w.agentId === agentId)
  if (!wait) return null
  const settle = (action: 'force' | 'skip'): void => void attempt(api.call('lock.settle', { id: wait.id, action }))
  const blockers = wait.blockers.map((id) => agents.find((a) => a.id === id)?.name).filter(Boolean).join(' ve ')
  const tone = wait.deadlock ? { ring: 'ring-yellow', head: 'bg-yellow text-yellow-ink' } : { ring: 'ring-line', head: 'bg-blue-soft text-ink' }
  return (
    <section aria-label="Klasör sırası" className={`mx-3 mb-2 shrink-0 overflow-hidden rounded-lg ring-2 ${tone.ring}`}>
      <div className={`flex items-center gap-2 px-3 py-1.5 font-semibold ${tone.head}`}>
        <Lock size={13} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{wait.deadlock ? 'Ajanlar birbirini bekliyor' : `Sırada: ${names(wait.paths)}`}</span><Elapsed since={wait.since} />
      </div>
      <div className="px-3 py-2.5">
        <p className="break-words">{wait.deadlock ? `${names(wait.paths)} için ${blockers} bekleniyor, ama o da bu ajanı bekliyor. Siz seçmeden ilerleyemezler.` : `${blockers} görevini bitirince kendiliğinden devam eder.`}</p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button kind={wait.deadlock ? 'primary' : 'plain'} onClick={() => settle('force')}>Beklemeden yaz</Button>
          <Button onClick={() => settle('skip')}>Vazgeç</Button>
        </div>
      </div>
    </section>
  )
}
