import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { Plus, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import type { ProviderId } from '@shared/types'
import { useDark } from '../lib/theme'
import { attempt, get, set, useStore } from '../store'
import { IconButton } from './ui'

const api = window.dock
const useActive = create<{ id: string | null }>(() => ({ id: null }))

export async function openTerminal(root: string, login?: ProviderId): Promise<void> {
  const { project } = get()
  if (!project) return
  const info = await attempt(api.call('terminal.create', { projectId: project.id, root, login }))
  if (!info) return
  set((s) => ({ terminals: [...s.terminals, info], bottom: true }))
  useActive.setState({ id: info.id })
}

const THEMES = {
  light: { background: '#ffffff', foreground: '#161616', cursor: '#1b4fd1', selectionBackground: '#bfd0fa', black: '#161616', red: '#c8201c', green: '#17803d', yellow: '#8a6a00', blue: '#1b4fd1', magenta: '#8b2fb0', cyan: '#0b7285', white: '#8a8a8a' },
  dark: { background: '#121212', foreground: '#ececec', cursor: '#ffce1f', selectionBackground: '#2c437f', black: '#444444', red: '#ff7b73', green: '#62c784', yellow: '#ffce1f', blue: '#7ea2ff', magenta: '#d08cf0', cyan: '#62c8d8', white: '#ececec' },
}

function View({ id, active }: { id: string; active: boolean }) {
  const dark = useDark()
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal>(null)
  const fit = useRef<FitAddon>(null)
  useEffect(() => {
    const t = new Terminal({ fontFamily: "'SF Mono', Menlo, monospace", fontSize: 12, scrollback: 5000, macOptionIsMeta: true, theme: THEMES[document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'] })
    const f = new FitAddon()
    t.loadAddon(f)
    t.open(host.current!)
    term.current = t
    fit.current = f
    let live = false
    let early = ''
    const off = api.on((e) => {
      if (e.type !== 'terminal-data' || e.id !== id) return
      if (live) t.write(e.data)
      else early += e.data
    })
    void api.call('terminal.buffer', { id }).then((buffer) => {
      // Tampon alınırken gelen veri tamponun içindedir.
      t.write(buffer || early)
      live = true
    })
    t.onData((data) => void api.call('terminal.write', { id, data }))
    t.onResize(({ cols, rows }) => void api.call('terminal.resize', { id, cols, rows }))
    const observer = new ResizeObserver(() => host.current?.offsetWidth && f.fit())
    observer.observe(host.current!)
    return () => {
      off()
      observer.disconnect()
      t.dispose()
    }
  }, [id])
  useEffect(() => {
    if (term.current) term.current.options.theme = THEMES[dark ? 'dark' : 'light']
  }, [dark])
  useEffect(() => {
    if (active) term.current?.focus()
  }, [active])
  return <div ref={host} className={`absolute inset-0 ${active ? '' : 'invisible'}`} />
}

export function TerminalPane() {
  const terminals = useStore((s) => s.terminals)
  const root = useStore((s) => s.root)
  const chosen = useActive((s) => s.id)
  const active = terminals.find((t) => t.id === chosen)?.id ?? terminals.at(-1)?.id
  const started = useRef(false)
  useEffect(() => {
    if (!started.current && !get().terminals.length) void openTerminal(get().root)
    started.current = true
  }, [])
  return (
    <section aria-label="Terminal" className="flex h-full flex-col overflow-hidden rounded-lg bg-panel dark:bg-sunk">
      <div className="flex h-8 shrink-0 items-center gap-1 bg-raised px-1.5" role="tablist">
        {terminals.map((t) => (
          <div key={t.id} className={`flex h-6 max-w-52 items-center rounded-md ${t.id === active ? 'bg-panel ring-1 ring-line' : 'text-dim'}`}>
            <button type="button" role="tab" aria-selected={t.id === active} title={t.cwd} onClick={() => useActive.setState({ id: t.id })} className="truncate py-0.5 pl-2.5">{t.title}</button>
            <IconButton label={`${t.title} terminalini kapat`} className="size-5" onClick={() => void attempt(api.call('terminal.kill', { id: t.id }))}><X size={11} /></IconButton>
          </div>
        ))}
        <IconButton label="Yeni terminal" className="size-6" onClick={() => void openTerminal(root)}><Plus size={13} /></IconButton>
        <span className="flex-1" />
        <IconButton label="Terminali gizle" className="size-6" onClick={() => set({ bottom: false })}><X size={13} /></IconButton>
      </div>
      <div className="relative min-h-0 flex-1">{terminals.map((t) => <View key={t.id} id={t.id} active={t.id === active} />)}</div>
    </section>
  )
}
