import { FolderOpen } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AddAgent, AgentSettings } from './components/AgentDialogs'
import { DockArea } from './components/DockArea'
import { RightPanel } from './components/RightPanel'
import { SharedPreview } from './components/Shared'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { TerminalPane } from './components/TerminalPane'
import { TitleBar } from './components/TitleBar'
import { Overlays } from './components/ui'
import { Flag } from './lib/flags'
import { useDark } from './lib/theme'
import { pickProject, set, useStore } from './store'
import { modKey } from './lib/platform'

/** Kenar panelinin boyutunu bu bilgisayarda hatırlar. */
function useSize(key: string, initial: number, min: number, max: number) {
  const [size, setSize] = useState(() => Number(localStorage.getItem(key)) || initial)
  const clamp = (v: number): number => Math.round(Math.min(max, Math.max(min, v)))
  return [clamp(size), (v: number): void => {
    setSize(clamp(v))
    localStorage.setItem(key, String(clamp(v)))
  }] as const
}

function Splitter({ axis, value, onChange, flip, label }: { axis: 'x' | 'y'; value: number; onChange(v: number): void; flip?: boolean; label: string }) {
  const start = useRef<{ at: number; size: number }>(null)
  const pos = (e: React.PointerEvent): number => (axis === 'x' ? e.clientX : e.clientY)
  const sign = flip ? -1 : 1
  return (
    <div role="separator" tabIndex={0} aria-label={label} aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'} aria-valuenow={value}
      className={`z-10 shrink-0 rounded hover:bg-blue ${axis === 'x' ? 'w-1.5 cursor-col-resize' : 'h-1.5 cursor-row-resize'}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { at: pos(e), size: value }
      }}
      onPointerMove={(e) => start.current && onChange(start.current.size + (pos(e) - start.current.at) * sign)}
      onPointerUp={() => (start.current = null)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -16, ArrowUp: -16, ArrowRight: 16, ArrowDown: 16 }[e.key]
        if (step) onChange(value + step * sign)
      }} />
  )
}

function Welcome() {
  return (
    <main className="on-frame relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden bg-frame text-center text-frame-ink">
      <div className="mb-10 flex gap-4">{[0, 3, 2, 1, 4].map((i, n) => <div key={i} style={{ transform: `translateY(${[0, 14, 20, 14, 0][n]}px)` }}><Flag index={i} size={84} /></div>)}</div>
      <h1 className="text-[34px] leading-tight font-semibold">Bir proje klasörü açın</h1>
      <p className="mt-2 max-w-md text-[15px]">Codex, Claude Code, Gemini ve diğer ajanlar bu klasörde yan yana çalışır. Görevleri siz verirsiniz.</p>
      <button type="button" onClick={() => void pickProject()} className="mt-7 inline-flex h-10 items-center gap-2 rounded-lg bg-yellow px-5 text-[15px] font-semibold text-yellow-ink hover:brightness-95"><FolderOpen size={17} />Klasör seç</button>
    </main>
  )
}

export function App() {
  const ready = useStore((s) => s.ready)
  const project = useStore((s) => s.project)
  const { sidebar, right, bottom, dialog } = useStore()
  const agent = useStore((s) => (typeof s.dialog === 'object' && s.dialog ? s.agents.find((a) => a.id === (s.dialog as { agent: string }).agent) : undefined))
  const dark = useDark()
  const [left, setLeft] = useSize('left', 252, 190, 480)
  const [side, setSide] = useSize('right', 360, 280, 620)
  const [low, setLow] = useSize('bottom', 250, 120, 640)
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (!modKey(e) || e.shiftKey || e.altKey || !useStore.getState().project) return
      if (e.key === 'j') set((s) => ({ bottom: !s.bottom }))
      else if (e.key === 'b') set((s) => ({ sidebar: !s.sidebar }))
      else if (e.key === 'n') set({ dialog: 'add-agent' })
      else if (e.key === ',') set({ dialog: 'settings' })
      else return
      e.preventDefault()
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])
  if (!ready) return <div className="drag h-11 bg-ground" />
  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      {!project ? <Welcome /> : (
        <div className="flex min-h-0 flex-1 px-1.5 pb-1.5">
          {sidebar && <><div style={{ width: left }} className="shrink-0"><Sidebar key={project.id} /></div><Splitter axis="x" value={left} onChange={setLeft} label="Proje paneli genişliği" /></>}
          <div className="flex min-w-0 flex-1 flex-col">
            <main className="min-h-0 flex-1"><DockArea key={project.id} projectId={project.id} /></main>
            {bottom && <><Splitter axis="y" flip value={low} onChange={setLow} label="Terminal yüksekliği" /><div style={{ height: low }} className="shrink-0"><TerminalPane key={project.id} /></div></>}
          </div>
          {right && <><Splitter axis="x" flip value={side} onChange={setSide} label="Etkinlik paneli genişliği" /><div style={{ width: side }} className="shrink-0"><RightPanel /></div></>}
        </div>
      )}
      {dialog === 'add-agent' && project && <AddAgent />}
      {dialog === 'settings' && <SettingsDialog />}
      {agent && <AgentSettings key={agent.id} agent={agent} />}
      <SharedPreview /><Overlays />
    </div>
  )
}

