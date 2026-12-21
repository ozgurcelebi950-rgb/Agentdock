import { DockviewReact, type DockviewApi, type IDockviewHeaderActionsProps, type IDockviewPanelHeaderProps, type IDockviewPanelProps } from 'dockview-react'
import 'dockview-react/dist/styles/dockview.css'
import { FileCode2, GitCompare, Maximize2, Minimize2, Plus, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Flag } from '../lib/flags'
import { baseName } from '../lib/format'
import { confirm, get, set, useStore, type DiffSource } from '../store'
import { AgentActions, AgentPanel } from './AgentPanel'
import { STATUS } from './labels'
import { Button, IconButton } from './ui'

// Monaco büyük; ilk dosya açılana kadar yüklenmez.
const FilePanel = lazy(() => import('./Editors').then((m) => ({ default: m.FilePanel })))
const DiffPanel = lazy(() => import('./Editors').then((m) => ({ default: m.DiffPanel })))

const components = {
  agent: ({ params }: IDockviewPanelProps<{ agentId: string }>) => <AgentPanel agentId={params.agentId} />,
  file: ({ params, api }: IDockviewPanelProps<{ root: string; path: string }>) => {
    const onDirty = useCallback((dirty: boolean) => api.updateParameters({ dirty }), [api])
    return <Suspense><FilePanel root={params.root} path={params.path} onDirty={onDirty} /></Suspense>
  },
  diff: ({ params }: IDockviewPanelProps<{ source: DiffSource }>) => <Suspense><DiffPanel source={params.source} /></Suspense>,
}

function Tab({ params, api }: IDockviewPanelHeaderProps<{ agentId?: string; path?: string; root?: string; dirty?: boolean; source?: DiffSource }>) {
  const agent = useStore((s) => s.agents.find((a) => a.id === params.agentId))
  const status = useStore((s) => (params.agentId ? s.runtimes[params.agentId]?.status : undefined)) ?? 'idle'
  const path = params.path ?? params.source?.path ?? ''
  const close = async (e: React.MouseEvent): Promise<void> => {
    e.stopPropagation()
    if (params.dirty && !(await confirm({ title: 'Kaydedilmemiş değişiklik var', detail: `${path} kapatılırsa yazdıklarınız kaybolur.`, action: 'Kaydetmeden kapat', danger: true }))) return
    api.close()
  }
  return (
    <div className="group relative flex h-full items-center gap-2 pr-1.5 pl-3" title={path || undefined}>
      {agent ? <Flag index={agent.flag} waving={status === 'running'} /> : params.source ? <GitCompare size={13} /> : <FileCode2 size={13} />}
      <span className="max-w-44 truncate font-medium @max-[430px]/head:max-w-20 @max-[375px]/head:max-w-12">{agent ? agent.name : baseName(path)}{params.dirty && ' •'}</span>
      {status !== 'idle' && status !== 'done' && <>
        <span className={`shrink-0 rounded px-1.5 text-[11px] leading-[18px] font-medium @max-[440px]/head:hidden ${STATUS[status].tone}`}>{STATUS[status].text}</span>
        <span role="img" aria-label={STATUS[status].text} title={STATUS[status].text} className={`hidden size-2 shrink-0 rounded-full @max-[440px]/head:block ${STATUS[status].dot}`} />
      </>}
      <button type="button" aria-label="Sekmeyi kapat" onClick={(e) => void close(e)} className="rounded p-0.5 opacity-0 group-hover:opacity-70 hover:opacity-100 focus-visible:opacity-100 @max-[440px]/head:absolute @max-[440px]/head:right-0.5 @max-[440px]/head:bg-panel @max-[440px]/head:group-hover:opacity-100"><X size={12} /></button>
    </div>
  )
}

function Actions({ api, containerApi, panels, activePanel }: IDockviewHeaderActionsProps) {
  const [max, setMax] = useState(api.isMaximized())
  useEffect(() => {
    const d = containerApi.onDidMaximizedGroupChange(() => setMax(api.isMaximized()))
    return () => d.dispose()
  }, [api, containerApi])
  if (!panels.length) return null
  const agentId = activePanel?.params?.agentId as string | undefined
  return <div className="flex h-full items-center gap-0.5 pr-1.5">{agentId && <AgentActions key={agentId} agentId={agentId} />}<IconButton label={max ? 'Eski boyuta dön' : 'Paneli tam ekran yap'} className="size-6" onClick={() => (max ? api.exitMaximized() : api.maximize())}>{max ? <Minimize2 size={12} /> : <Maximize2 size={12} />}</IconButton></div>
}

function Blank() {
  const has = useStore((s) => s.agents.length > 0)
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 rounded-lg bg-panel text-center">
      <div className="flex gap-2">{[0, 1, 2, 3].map((i) => <Flag key={i} index={i} size={44} />)}</div>
      <div>
        <p className="text-[17px] font-semibold">{has ? 'Açık panel yok' : 'Bu projede henüz ajan yok'}</p>
        <p className="mt-1 text-dim">{has ? 'Soldaki listeden bir ajan veya dosya açın.' : 'Her ajan kendi sohbetinde, sizin verdiğiniz görevle çalışır.'}</p>
      </div>
      <Button kind="primary" onClick={() => set({ dialog: 'add-agent' })}><Plus size={14} />Ajan ekle</Button>
    </div>
  )
}

/** Yeni ajanı en büyük grubun uzun kenarını bölerek yerleştirir. */
function addAgent(api: DockviewApi, agentId: string): void {
  const groups = api.groups.filter((g) => g.api.location.type === 'grid').sort((a, b) => b.width * b.height - a.width * a.height)
  const group = groups[0]
  const direction = !group || group.width >= group.height * 0.95 ? 'right' : 'below'
  api.addPanel({ id: `agent:${agentId}`, component: 'agent', params: { agentId }, renderer: 'always', ...(group ? { position: { referenceGroup: group, direction } } : {}) })
}

export function DockArea({ projectId }: { projectId: string }) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const ready = useCallback(({ api }: { api: DockviewApi }) => {
    const { project, agents } = get()
    let restored = false
    if (project?.layout) {
      try {
        api.fromJSON(project.layout as never)
        restored = true
      } catch {
        api.clear()
      }
    }
    for (const panel of [...api.panels]) {
      const id = panel.params?.agentId
      if (id && !agents.some((a) => a.id === id)) panel.api.close()
      else if (panel.params?.dirty) panel.api.updateParameters({ dirty: false })
    }
    if (!restored) for (const a of agents) addAgent(api, a.id)

    const show = (id: string): boolean => {
      const panel = api.getPanel(id)
      panel?.api.setActive()
      return Boolean(panel)
    }
    const beside = () => {
      const open = api.panels.find((p) => !p.params?.agentId)
      return open ? { position: { referencePanel: open } } : api.groups.length ? { position: { direction: 'right' as const } } : {}
    }
    set({
      dock: {
        openAgent: (id) => void (show(`agent:${id}`) || addAgent(api, id)),
        closeAgent: (id) => api.getPanel(`agent:${id}`)?.api.close(),
        openFile: (root, path) => {
          const id = `file:${root}:${path}`
          if (!show(id)) api.addPanel({ id, component: 'file', params: { root, path }, renderer: 'always', ...beside() })
        },
        openDiff: (source) => {
          const id = `diff:${source.type === 'git' ? `${source.root}:${source.path}` : source.id}`
          if (!show(id)) api.addPanel({ id, component: 'diff', params: { source }, ...beside() })
        },
      },
    })
    const { pendingAgent } = get()
    if (pendingAgent) {
      set({ pendingAgent: null })
      if (agents.some((a) => a.id === pendingAgent)) get().dock?.openAgent(pendingAgent)
    }
    let seen: string | undefined
    const report = (): void => {
      // Dockview, başka grup tam ekranken gizlenen panelleri görünür saymaya devam eder.
      const max = api.hasMaximizedGroup()
      const agentIds = api.panels.filter((p) => p.params?.agentId && p.api.isVisible && (!max || p.api.isMaximized())).map((p) => p.params!.agentId as string)
      if (seen === (seen = agentIds.join())) return
      void window.dock.call('app.visible', { agentIds }).catch(() => {})
    }
    const track = (): void => {
      set({ activeAgent: (api.activePanel?.params?.agentId as string | undefined) ?? null })
      report()
    }
    track()
    api.onDidActivePanelChange(track)
    api.onDidMaximizedGroupChange(report)
    api.onDidLayoutChange(() => {
      report()
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        if (get().project?.id === projectId) void window.dock.call('project.update', { id: projectId, layout: api.toJSON() }).catch(() => {})
      }, 600)
    })
  }, [projectId])
  useEffect(() => () => {
    clearTimeout(timer.current)
    set({ dock: null, activeAgent: null })
    void window.dock.call('app.visible', { agentIds: [] }).catch(() => {})
  }, [])
  return (
    <DockviewReact components={components as never} defaultTabComponent={Tab as never} rightHeaderActionsComponent={Actions} watermarkComponent={Blank} onReady={ready}
      theme={{ name: 'dock', className: 'dockview-theme-dock', gap: 1 }} />
  )
}
