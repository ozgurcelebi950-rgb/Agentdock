import { Check, ChevronRight, CircleAlert, FilePen, FileSearch, Globe, Info, Plug, SquareTerminal, TriangleAlert, Wrench, X } from 'lucide-react'
import { memo, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ChatItem, FileDiff, ToolCall } from '@shared/types'
import { isAbsolutePath, shorten } from '../lib/format'
import { cleanTitle, groupLabel, isWeb, type ToolGroup } from '../lib/tools'
import { Attachments, SharedItem } from './Shared'
import { attempt, openDock } from '../store'

const ICONS = { edit: FilePen, command: SquareTerminal, read: FileSearch, fetch: Globe, mcp: Plug, other: Wrench }

/** Proje içindeki dosya bağlantısını editörde, web bağlantısını onayla tarayıcıda açar. */
function follow(href: string, root: string): void {
  if (/^https?:\/\//.test(href)) return void attempt(window.dock.call('app.openExternal', { url: href }))
  let path = href.replace(/^file:\/\/\/?(?=[a-z]:)/i, '').replace(/^file:\/\//, '').replace(/(?:#.*|:\d+(?::\d+)?)$/, '')
  try {
    path = decodeURIComponent(path)
  } catch { /* yüzde işareti içeren düz yol */ }
  const rel = shorten(path, root)
  if (!isAbsolutePath(rel)) openDock()?.openFile(root, rel)
}

export const Prose = memo(function Prose({ text, root }: { text: string; root: string }) {
  return (
    <div className="prose selectable">
      <Markdown remarkPlugins={[remarkGfm]} urlTransform={(u) => u} components={{
        a: ({ href, children }) => <a href={href} onClick={(e) => (e.preventDefault(), href && follow(href, root))}>{children}</a>,
        img: ({ alt }) => <span className="text-dim">[görsel: {alt}]</span>,
      }}>{text}</Markdown>
    </div>
  )
})

export function Diffs({ diffs, root }: { diffs: FileDiff[]; root: string }) {
  return (
    <>
      {diffs.map((d, i) => {
        const lines = d.patch
          ? d.patch.split('\n').filter((l) => !/^(?:---|\+\+\+|diff |index )/.test(l))
          : [...(d.oldText ? d.oldText.split('\n').map((l) => `-${l}`) : []), ...(d.newText ?? '').replace(/\n$/, '').split('\n').map((l) => `+${l}`)]
        return (
          <div key={i} className="mt-1.5 overflow-hidden rounded-md bg-sunk">
            <button type="button" className="px-2.5 pt-1.5 text-left font-medium break-all hover:underline" onClick={() => openDock()?.openFile(root, shorten(d.path, root))}>{shorten(d.path, root)}</button>
            <pre className="selectable max-h-72 overflow-auto py-1.5 font-mono text-[12px] leading-[1.5]">
              {lines.slice(0, 400).map((l, j) => (
                <div key={j} className={`min-w-max px-2.5 ${l[0] === '+' ? 'bg-green/15' : l[0] === '-' ? 'bg-red/15' : 'text-dim'}`}>{l || ' '}</div>
              ))}
              {lines.length > 400 && <div className="px-2.5 text-dim">… {lines.length - 400} satır daha</div>}
            </pre>
          </div>
        )
      })}
    </>
  )
}

/** Açık bırakılan satırlar. Satır sonradan gruba girerse açık kalır. */
const opened = new Set<string>()
const iconOf = (tool: ToolCall): typeof Globe => (isWeb(tool) ? Globe : ICONS[tool.type])
const ROW = 'flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] enabled:hover:bg-raised'

function Tool({ tool, root }: { tool: ToolCall; root: string }) {
  const [open, setOpen] = useState(() => opened.has(tool.callId))
  const Icon = iconOf(tool)
  const body = Boolean(tool.output || tool.diffs?.length || tool.command?.includes('\n'))
  const title = tool.type === 'edit' && tool.paths?.length ? tool.paths.map((p) => shorten(p, root)).join(', ') : cleanTitle(tool).replaceAll(`${root}/`, '')
  const mark = tool.status === 'done' ? <Check size={13} className="text-green" /> : tool.status === 'failed' ? <CircleAlert size={13} className="text-red" />
    : tool.status === 'declined' ? <X size={13} className="text-red" /> : <span className="size-2 animate-pulse rounded-full bg-blue" />
  return (
    <div>
      <button type="button" disabled={!body} aria-expanded={open} title={title} onClick={() => {
        if (open) opened.delete(tool.callId)
        else opened.add(tool.callId)
        setOpen(!open)
      }} className={ROW}>
        <Icon size={14} className="shrink-0 text-dim" />
        <span className={`min-w-0 flex-1 truncate ${tool.type === 'command' ? 'font-mono text-[12px]' : ''}`}>{title}</span>
        {tool.status === 'declined' && <span className="text-red">Reddedildi</span>}
        <span className="flex w-4 justify-center">{mark}</span>
        <ChevronRight size={13} className={`shrink-0 text-dim transition-transform ${open ? 'rotate-90' : ''} ${body ? '' : 'invisible'}`} />
      </button>
      {open && (
        <div className="pr-1.5 pb-1 pl-7">
          {tool.command?.includes('\n') && <pre className="selectable mt-1 overflow-x-auto rounded-md bg-sunk p-2.5 font-mono text-[12px]">{tool.command}</pre>}
          {tool.diffs && <Diffs diffs={tool.diffs} root={root} />}
          {tool.output && <pre className="selectable mt-1.5 max-h-72 overflow-auto rounded-md bg-sunk p-2.5 font-mono text-[12px] break-words whitespace-pre-wrap">{tool.output}</pre>}
        </div>
      )}
    </div>
  )
}

/** Art arda gelen aynı tür işlemler; ayrıntı tıklayınca açılır. */
export const Tools = memo(function Tools({ group, root }: { group: ToolGroup; root: string }) {
  const tools = group.tools.map((t) => t.tool)
  const [open, setOpen] = useState(() => tools.some((t) => opened.has(t.callId)))
  const Icon = iconOf(tools[0])
  return (
    <div className="item">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={ROW}>
        <Icon size={14} className="shrink-0 text-dim" />
        <span className="min-w-0 flex-1 truncate">{groupLabel(tools)}</span>
        <span className="flex w-4 justify-center"><Check size={13} className="text-green" /></span>
        <ChevronRight size={13} className={`shrink-0 text-dim transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && <div className="ml-3 border-l border-line pl-1.5">{tools.map((t) => <Tool key={t.callId} tool={t} root={root} />)}</div>}
    </div>
  )
}, (a, b) => a.root === b.root && a.group.tools.length === b.group.tools.length && a.group.tools.every((t, i) => t === b.group.tools[i]))

function Thought({ text, root }: { text: string; root: string }) {
  return (
    <details className="px-1.5 py-0.5 text-[13px] text-dim">
      <summary className="list-none truncate hover:text-ink">Düşünce: {text.replace(/[*#`]/g, '').trim().split('\n')[0]}</summary>
      <div className="py-1.5 pl-3"><Prose text={text} root={root} /></div>
    </details>
  )
}

export const Item = memo(function Item({ agentId, item, root, onLogin }: { agentId: string; item: ChatItem; root: string; onLogin(): void }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="item mt-6 mb-3 ml-8 first:mt-0">
          {item.files && <div className="mb-1.5"><Attachments agentId={agentId} names={item.files} /></div>}
          {(item.text || item.from) && <div className="selectable ml-auto w-fit max-w-full rounded-xl bg-raised px-3.5 py-2 break-words whitespace-pre-wrap">
            {item.from && item.from !== 'Kullanıcı' && <div className="mb-0.5 font-semibold">{item.from} adlı ajandan</div>}
            {item.text}
          </div>}
        </div>
      )
    case 'assistant':
      return <div className="item px-1.5 py-1.5"><Prose text={item.text} root={root} /></div>
    case 'thought':
      return <div className="item"><Thought text={item.text} root={root} /></div>
    case 'tool':
      return <div className="item"><Tool tool={item.tool} root={root} /></div>
    case 'plan':
      return (
        <ul className="item my-1.5 rounded-md bg-raised px-3 py-2">
          {item.entries.map((e, i) => (
            <li key={i} className={`flex gap-2 ${e.status === 'completed' ? 'text-dim line-through' : e.status === 'in_progress' ? 'font-semibold' : ''}`}>
              <span aria-hidden className="w-3 shrink-0">{e.status === 'completed' ? '✓' : e.status === 'in_progress' ? '›' : '·'}</span>{e.text}
            </li>
          ))}
        </ul>
      )
    case 'shared':
      return <SharedItem name={item.name} />
    case 'notice': {
      const Icon = item.level === 'error' ? CircleAlert : item.level === 'warn' ? TriangleAlert : Info
      return (
        <div className={`item my-1 flex gap-2 rounded-md px-2.5 py-1.5 ${item.level === 'error' ? 'bg-red-soft' : item.level === 'warn' ? 'bg-yellow-soft' : 'text-dim'}`}>
          <Icon size={14} className="mt-[3px] shrink-0" />
          <div className="min-w-0">
            <p className="selectable break-words whitespace-pre-wrap">{item.text}</p>
            {item.login && <button type="button" onClick={onLogin} className="mt-1 font-semibold underline underline-offset-2">Terminalde giriş yap</button>}
          </div>
        </div>
      )
    }
  }
})
