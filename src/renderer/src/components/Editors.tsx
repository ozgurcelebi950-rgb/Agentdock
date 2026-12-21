import { useCallback, useEffect, useRef, useState } from 'react'
import type { DiffPair, FileContent } from '@shared/types'
import { message } from '../lib/format'
import { createModel, monaco, options } from '../lib/monaco'
import { useDark } from '../lib/theme'
import { attempt, confirm, get, toast, useStore, type DiffSource } from '../store'
import { Button, Empty } from './ui'

const api = window.dock

export function FilePanel({ root, path, onDirty }: { root: string; path: string; onDirty(dirty: boolean): void }) {
  const dark = useDark()
  const tick = useStore((s) => s.fsTick)
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null)
  const file = useRef<FileContent>(null)
  const saved = useRef('')
  const [state, setState] = useState<string | null>('Yükleniyor…')
  const [stale, setStale] = useState(false)
  const dirty = useCallback(() => Boolean(editor.current && editor.current.getValue() !== saved.current), [])

  const load = useCallback(async () => {
    try {
      const next = await api.call('files.read', { projectId: get().project!.id, root, path })
      file.current = next
      setStale(false)
      if (next.binary || next.tooLarge) return setState(next.binary ? 'İkili dosya gösterilemiyor.' : 'Dosya 5 MB sınırını aşıyor.')
      setState(null)
      saved.current = next.content
      const model = editor.current?.getModel()
      if (model && model.getValue() !== next.content) {
        const view = editor.current!.saveViewState()
        model.pushEditOperations([], [{ range: model.getFullModelRange(), text: next.content }], () => null)
        editor.current!.restoreViewState(view)
      }
      onDirty(false)
    } catch (error) {
      setState(message(error))
    }
  }, [root, path, onDirty])

  const save = useCallback(async (force = false) => {
    if (!editor.current || !file.current) return
    const content = editor.current.getValue()
    try {
      const { mtime } = await api.call('files.write', { projectId: get().project!.id, root, path, content, mtime: force ? null : file.current.mtime })
      file.current = { ...file.current, mtime }
      saved.current = content
      setStale(false)
      onDirty(dirty())
    } catch (error) {
      if (!message(error).startsWith('STALE')) return toast(message(error), 'error')
      setStale(true)
      if (await confirm({ title: 'Dosya diskte değişmiş', detail: 'Siz düzenlerken bir ajan veya başka bir uygulama bu dosyayı değiştirdi. Kaydederseniz o değişiklik kaybolur.', action: 'Üzerine yaz', danger: true })) await save(true)
    }
  }, [root, path, dirty, onDirty])

  useEffect(() => {
    const model = createModel(path, '')
    const e = monaco.editor.create(host.current!, { ...options, model })
    editor.current = e
    e.onDidChangeModelContent(() => onDirty(dirty()))
    e.addAction({ id: 'save', label: 'Kaydet', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS], run: () => void save() })
    void load()
    return () => {
      e.dispose()
      model.dispose()
    }
  }, [path, load, save, dirty, onDirty])
  useEffect(() => monaco.editor.setTheme(dark ? 'dock-dark' : 'dock-light'), [dark])

  useEffect(() => {
    if (!file.current) return
    void api.call('files.read', { projectId: get().project!.id, root, path }).then((next) => {
      if (next.mtime === file.current?.mtime) return
      if (dirty()) setStale(true)
      else void load()
    }, () => setState('Dosya artık yok.'))
  }, [tick, root, path, dirty, load])

  return (
    <div className="relative flex h-full flex-col bg-panel">
      {stale && (
        <div className="flex items-center gap-2 bg-yellow px-3 py-1.5 text-yellow-ink">
          <span className="flex-1">Bu dosya diskte değişti.</span>
          <Button onClick={() => void load()}>Diskteki sürümü yükle</Button>
        </div>
      )}
      <div ref={host} className="min-h-0 flex-1" />
      {state && <div className="absolute inset-0 bg-panel"><Empty>{state}</Empty></div>}
    </div>
  )
}

export function DiffPanel({ source }: { source: DiffSource }) {
  const dark = useDark()
  const tick = useStore((s) => (source.type === 'git' ? s.fsTick : 0))
  const host = useRef<HTMLDivElement>(null)
  const [pair, setPair] = useState<DiffPair | null>(null)

  useEffect(() => {
    const projectId = get().project!.id
    void attempt(source.type === 'git'
      ? api.call('git.diff', { projectId, root: source.root, path: source.path, from: source.from })
      : api.call('changes.diff', { id: source.id })).then((p) => p && setPair(p))
  }, [source, tick])

  useEffect(() => {
    if (!pair || pair.binary) return
    const editor = monaco.editor.createDiffEditor(host.current!, { ...options, readOnly: true, originalEditable: false, renderSideBySideInlineBreakpoint: 700, renderOverviewRuler: false, hideUnchangedRegions: { enabled: true } })
    const model = { original: createModel(pair.path, pair.before), modified: createModel(pair.path, pair.after) }
    editor.setModel(model)
    return () => {
      editor.dispose()
      model.original.dispose()
      model.modified.dispose()
    }
  }, [pair])
  useEffect(() => monaco.editor.setTheme(dark ? 'dock-dark' : 'dock-light'), [dark])

  return <div className="h-full bg-panel">{pair?.binary ? <Empty>İkili veya çok büyük dosyada fark gösterilemiyor.</Empty> : <div ref={host} className="h-full" />}</div>
}
