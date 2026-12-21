import { ChevronRight, FilePlus, FolderPlus, Trash2 } from 'lucide-react'
import { createContext, useContext, useEffect, useState } from 'react'
import type { FileEntry } from '@shared/types'
import { attempt, confirm, openDock, useStore } from '../store'
import { IconButton } from './ui'
import { fromTrash } from '../lib/platform'

const api = window.dock
interface Tree { projectId: string; root: string; open: Set<string>; toggle(path: string): void; selected: string; select(e: FileEntry): void }
const Context = createContext<Tree | null>(null)

function Folder({ dir, depth }: { dir: string; depth: number }) {
  const tree = useContext(Context)!
  const tick = useStore((s) => s.fsTick)
  const [entries, setEntries] = useState<FileEntry[] | null>(null)
  useEffect(() => {
    let live = true
    api.call('files.list', { projectId: tree.projectId, root: tree.root, dir }).then((e) => live && setEntries(e), () => live && setEntries(null))
    return () => void (live = false)
  }, [tree.projectId, tree.root, dir, tick])
  return (
    <>
      {!depth && entries?.length === 0 && <p className="px-2.5 py-1 text-dim">Klasör boş. Oluşturulan dosyalar burada görünür.</p>}
      {entries?.map((e) => {
        const open = e.dir && tree.open.has(e.path)
        return (
          <div key={e.path}>
            <button type="button" aria-expanded={e.dir ? open : undefined} style={{ paddingLeft: 8 + depth * 13 }}
              onClick={() => {
                tree.select(e)
                if (e.dir) tree.toggle(e.path)
                else openDock()?.openFile(tree.root, e.path)
              }}
              className={`flex h-6 w-full items-center gap-1 rounded-md pr-2 text-left ${tree.selected === e.path ? 'bg-blue-soft' : 'hover:bg-raised'}`}>
              <ChevronRight size={12} className={`shrink-0 text-dim transition-transform ${open ? 'rotate-90' : ''} ${e.dir ? '' : 'invisible'}`} />
              <span className={`truncate ${e.dir ? 'font-medium' : ''}`}>{e.name}</span>
            </button>
            {open && <Folder dir={e.path} depth={depth + 1} />}
          </div>
        )
      })}
    </>
  )
}

export function Files({ root }: { root: string }) {
  const projectId = useStore((s) => s.project!.id)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<FileEntry | null>(null)
  const [creating, setCreating] = useState<'file' | 'dir' | null>(null)
  const [name, setName] = useState('')
  const base = !selected ? '' : selected.dir ? selected.path : selected.path.split('/').slice(0, -1).join('/')
  const toggle = (path: string): void => setOpen((o) => {
    const next = new Set(o)
    if (!next.delete(path)) next.add(path)
    return next
  })
  const create = async (): Promise<void> => {
    const path = [base, name.trim()].filter(Boolean).join('/')
    const dir = creating === 'dir'
    if (name.trim() && (await attempt(api.call('files.create', { projectId, root, path, dir }).then(() => true))) && !dir) openDock()?.openFile(root, path)
    if (base) setOpen((o) => new Set(o).add(base))
    setCreating(null)
    setName('')
  }
  const trash = async (): Promise<void> => {
    if (selected && (await confirm({ title: `${selected.name} çöp kutusuna taşınsın mı?`, detail: `${fromTrash} geri alabilirsiniz.`, action: 'Çöpe taşı', danger: true }))) {
      await attempt(api.call('files.trash', { projectId, root, path: selected.path }))
      setSelected(null)
    }
  }
  return (
    <Context.Provider value={{ projectId, root, open, toggle, selected: selected?.path ?? '', select: setSelected }}>
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center px-2 pb-1">
          <span className="flex-1 truncate px-1 text-[12px] text-dim" title={base}>{base || 'Kök klasör'}</span>
          <IconButton label="Yeni dosya" className="size-6" onClick={() => setCreating('file')}><FilePlus size={13} /></IconButton>
          <IconButton label="Yeni klasör" className="size-6" onClick={() => setCreating('dir')}><FolderPlus size={13} /></IconButton>
          <IconButton label="Seçileni çöpe taşı" className="size-6" disabled={!selected} onClick={() => void trash()}><Trash2 size={13} /></IconButton>
        </div>
        {creating && (
          <div className="px-2 pb-1.5">
            <input autoFocus className="field" value={name} aria-label={creating === 'dir' ? 'Klasör adı' : 'Dosya adı'} placeholder={creating === 'dir' ? 'Klasör adı' : 'Dosya adı'}
              onChange={(e) => setName(e.target.value)} onBlur={() => setCreating(null)} onKeyDown={(e) => (e.key === 'Enter' ? void create() : e.key === 'Escape' && setCreating(null))} />
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2"><Folder key={root} dir="" depth={0} /></div>
      </div>
    </Context.Provider>
  )
}
