import { TriangleAlert } from 'lucide-react'
import type { PermissionAnswer, PermissionRequest } from '@shared/types'
import { shorten } from '../lib/format'
import { attempt } from '../store'
import { Diffs } from './ChatItems'
import { Button } from './ui'

const ASKS = { edit: 'Bu dosyayı değiştirmek istiyor', command: 'Bu komutu çalıştırmak istiyor', read: 'Bu dosyayı okumak istiyor', fetch: 'İnternete erişmek istiyor', mcp: 'Bu aracı kullanmak istiyor', other: 'İzin istiyor' }

export function PermissionCard({ request: r, root, more }: { request: PermissionRequest; root: string; more: number }) {
  const answer = (a: PermissionAnswer): void => void attempt(window.dock.call('permission.answer', { id: r.id, answer: a }))
  return (
    <section aria-label="İzin isteği" className={`mx-3 mb-2 shrink-0 overflow-hidden rounded-lg ring-2 ${r.danger ? 'ring-red' : 'ring-yellow'}`}>
      <div className={`flex items-center gap-2 px-3 py-1.5 font-semibold ${r.danger ? 'bg-red text-panel' : 'bg-yellow text-yellow-ink'}`}>
        {r.danger && <TriangleAlert size={14} />}
        <span className="flex-1">{ASKS[r.type]}</span>
        {more > 0 && <span className="font-normal">{more} istek daha</span>}
      </div>
      <div className="px-3 py-2.5">
        {r.reasons.length > 0 && <ul className="mb-2">{r.reasons.map((x) => <li key={x} className="font-medium break-words">{x}</li>)}</ul>}
        {r.command !== undefined ? <pre className="selectable max-h-40 overflow-auto rounded-md bg-sunk p-2.5 font-mono text-[12px] break-words whitespace-pre-wrap">{r.command || '(komut bildirilmedi)'}</pre>
          : r.diffs?.length ? <div className="max-h-64 overflow-y-auto"><Diffs diffs={r.diffs} root={root} /></div>
          : <p className="selectable font-mono text-[12px] break-all">{r.paths.map((p) => shorten(p, root)).join('\n') || r.title}</p>}
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button kind="primary" onClick={() => answer('once')}>İzin ver</Button>
          {!r.danger && !r.reasons.length && <Button onClick={() => answer('session')}>{r.type === 'edit' ? 'Bu sohbette düzenlemelere izin ver' : 'Bu sohbette hep izin ver'}</Button>}
          <Button onClick={() => answer('deny')}>Reddet</Button>
        </div>
      </div>
    </section>
  )
}
