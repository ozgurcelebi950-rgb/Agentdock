import { File as FileIcon, FolderOpen, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { isImage } from '@shared/images'
import type { SharedFile } from '@shared/types'
import { Flag } from '../lib/flags'
import { ago, message } from '../lib/format'
import { attempt, confirm, get, set, toast, useStore } from '../store'
import { Button, Dialog, Empty, IconButton } from './ui'
import { inFileManager, toTrash } from '../lib/platform'

const api = window.dock
const usePreview = create<{ name: string | null; agentId?: string }>(() => ({ name: null }))
const size = (n: number): string => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`)

async function save(files: Iterable<File>, put: (name: string, data: Uint8Array) => Promise<string>): Promise<string[]> {
  const names: string[] = []
  for (const file of files) {
    if (file.size > 50_000_000) {
      toast(`${file.name} 50 MB sınırını aşıyor.`, 'error')
      continue
    }
    const data = await file.arrayBuffer().catch(() => null)
    if (!data) {
      toast(`${file.name} okunamadı. Klasörler eklenemez, dosya seçin.`, 'error')
      continue
    }
    const name = await attempt(put(file.name || 'görsel.png', new Uint8Array(data)))
    if (name) names.push(name)
  }
  return names
}

/** Dosyaları ortak klasöre kopyalar. */
const addShared = (files: Iterable<File>): Promise<string[]> => save(files, (name, data) => api.call('shared.add', { projectId: get().project!.id, name, data }))

/** `agentId` verilirse sohbet eki, yoksa ortak klasördeki görsel. */
function Picture({ name, agentId, version, large, className }: { name: string; agentId?: string; version?: number; large?: boolean; className: string }) {
  const projectId = useStore((s) => s.project!.id)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let current = ''
    let live = true
    setError('')
    const image = agentId ? api.call('attach.image', { agentId, name, large }) : api.call('shared.image', { projectId, name, large })
    image.then(({ mime, data }) => {
      if (!live) return
      current = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: mime }))
      setUrl(current)
    }, (e) => live && setError(message(e)))
    return () => {
      live = false
      if (current) URL.revokeObjectURL(current)
    }
  }, [projectId, agentId, name, version, large])
  if (error) return <p className="p-3 text-dim">{error}</p>
  return url ? <img src={url} alt={name} draggable={false} className={className} /> : <div className="h-24" />
}

/** Sohbette paylaşılan dosya. */
export function SharedItem({ name }: { name: string }) {
  const file = useStore((s) => s.shared.find((f) => f.name === name))
  const hub = useStore((s) => s.settings.hubName)
  return (
    <div className="item my-1.5 px-1.5">
      {file?.image && (
        <button type="button" aria-label={`${name} görselini büyüt`} onClick={() => usePreview.setState({ name, agentId: undefined })} className="block max-w-72 overflow-hidden rounded-lg bg-sunk ring-1 ring-line">
          <Picture name={name} version={file.mtime} className="max-h-60 w-auto max-w-full object-contain" />
        </button>
      )}
      <p className="mt-1 break-all text-dim">{file ? `${name}, ${hub} içine kondu.` : `${name}, ${hub} içine konmuştu, artık orada değil.`}</p>
    </div>
  )
}

/** Mesaja eklenen dosyalar; `onRemove` verilirse küçük ve çıkarılabilir. */
export function Attachments({ agentId, names, onRemove }: { agentId: string; names: string[]; onRemove?(name: string): void }) {
  return (
    <div className={`flex flex-wrap gap-2 ${onRemove ? 'px-3 pt-3' : 'justify-end'}`}>
      {names.map((name) => (
        <div key={name} className="relative max-w-full">
          {isImage(name) ? (
            <button type="button" title={name} aria-label={`${name} görselini büyüt`} onClick={() => usePreview.setState({ name, agentId })} className={`block overflow-hidden rounded-lg bg-sunk ring-1 ring-line ${onRemove ? 'size-16' : 'max-w-72'}`}>
              <Picture name={name} agentId={agentId} className={onRemove ? 'size-full object-cover' : 'max-h-60 w-auto max-w-full object-contain'} />
            </button>
          ) : <span title={name} className="flex h-9 max-w-56 items-center gap-1.5 rounded-lg bg-sunk px-2.5 ring-1 ring-line"><FileIcon size={14} className="shrink-0 text-dim" /><span className="truncate">{name}</span></span>}
          {onRemove && <button type="button" title="Mesajdan çıkar" aria-label={`${name} dosyasını mesajdan çıkar`} onClick={() => onRemove(name)} className="absolute -top-1.5 -right-1.5 inline-flex size-5 items-center justify-center rounded-full bg-panel text-dim ring-1 ring-line hover:text-ink"><X size={11} /></button>}
        </div>
      ))}
    </div>
  )
}

export function SharedPreview() {
  const { name, agentId } = usePreview()
  const projectId = useStore((s) => s.project?.id)
  const close = (): void => usePreview.setState({ name: null })
  if (!name || !projectId) return null
  return (
    <Dialog title={name} width={900} onClose={close} footer={<>{!agentId && <Button onClick={() => void attempt(api.call('shared.reveal', { projectId, name }))}>{inFileManager} göster</Button>}<Button kind="primary" onClick={close}>Kapat</Button></>}>
      <Picture name={name} agentId={agentId} large className="mx-auto max-h-[66vh] max-w-full rounded-md object-contain" />
    </Dialog>
  )
}

function Card({ file }: { file: SharedFile }) {
  const projectId = useStore((s) => s.project!.id)
  const hub = useStore((s) => s.settings.hubName)
  const author = useStore((s) => s.agents.find((a) => a.name === file.author))
  const open = (): void => (file.image ? usePreview.setState({ name: file.name, agentId: undefined }) : void attempt(api.call('shared.reveal', { projectId, name: file.name })))
  const trash = async (): Promise<void> => {
    if (await confirm({ title: 'Dosya silinsin mi?', detail: `${file.name}, ${hub} içinden ${toTrash} taşınır.`, action: 'Çöpe taşı', danger: true })) await attempt(api.call('shared.trash', { projectId, name: file.name }))
  }
  return (
    <article className="group overflow-hidden rounded-lg bg-raised">
      <button type="button" aria-label={file.image ? `${file.name} görselini büyüt` : `${file.name} dosyasını ${inFileManager} göster`} onClick={open} className="flex h-32 w-full items-center justify-center overflow-hidden bg-sunk">
        {file.image ? <Picture name={file.name} version={file.mtime} className="size-full object-cover" /> : <FileIcon size={28} className="text-dim" />}
      </button>
      <div className="flex items-start gap-1 py-1.5 pr-1 pl-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" title={file.note ? `${file.name}\n${file.note}` : file.name}>{file.name}</p>
          <p className="flex items-center gap-1 text-[12px] text-dim">{author && <Flag index={author.flag} size={13} />}<span className="truncate">{file.author ?? 'Klasöre bırakıldı'}{file.to ? ` → ${file.to}` : ''}</span></p>
          <p className="text-[12px] text-dim">{size(file.size)}, {ago(file.createdAt)}</p>
        </div>
        <IconButton label={`${file.name} dosyasını sil`} className="size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => void trash()}><Trash2 size={13} /></IconButton>
      </div>
    </article>
  )
}

export function Shared() {
  const files = useStore((s) => s.shared)
  const projectId = useStore((s) => s.project!.id)
  const hub = useStore((s) => s.settings.hubName)
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <div className={`min-h-full px-3 pb-3 ${over ? 'bg-blue-soft' : ''}`}
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && (e.preventDefault(), setOver(true))}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
      onDrop={(e) => (e.preventDefault(), setOver(false), void addShared(e.dataTransfer.files))}>
      <div className="mb-2 flex gap-2">
        <Button onClick={() => input.current?.click()}><Plus size={13} />Dosya ekle</Button>
        <Button onClick={() => void attempt(api.call('shared.reveal', { projectId }))}><FolderOpen size={13} />{inFileManager} aç</Button>
        <input ref={input} type="file" multiple hidden aria-label={`${hub}: dosya ekle`} onChange={(e) => {
          const list = [...(e.target.files ?? [])]
          e.target.value = ''
          void addShared(list)
        }} />
      </div>
      {!files.length && <Empty>Burası boş. Dosya sürükleyin veya bir ajana “bir logo üret, {hub} içine at” deyin. Sonra başka bir ajana “{hub} içindeki logoyu al” diyebilirsiniz.</Empty>}
      <div className="grid grid-cols-2 gap-2">{files.map((f) => <Card key={f.name} file={f} />)}</div>
    </div>
  )
}

/** Mesaj kutusuna bırakılan veya yapıştırılan dosya yalnızca o ajanın mesajına eklenir, ortak klasöre girmez. */
export async function attachTo(agentId: string, files: Iterable<File>): Promise<void> {
  const added = await save(files, (name, data) => api.call('attach.add', { agentId, name, data }))
  if (added.length) set((s) => ({ attached: { ...s.attached, [agentId]: [...(s.attached[agentId] ?? []), ...added] } }))
}
