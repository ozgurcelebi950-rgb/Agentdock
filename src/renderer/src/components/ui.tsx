import { X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { dismissToast, useStore } from '../store'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'plain' | 'ghost' | 'danger' | 'signal' }
const KINDS = {
  primary: 'bg-blue text-blue-ink hover:brightness-110',
  plain: 'bg-raised text-ink ring-1 ring-inset ring-line hover:bg-sunk',
  ghost: 'text-ink hover:bg-sunk',
  danger: 'bg-red text-panel hover:brightness-110',
  signal: 'bg-yellow text-yellow-ink hover:brightness-95',
}

export function Button({ kind = 'plain', className = '', ...props }: ButtonProps) {
  return <button type="button" className={`inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 font-medium whitespace-nowrap disabled:opacity-45 ${KINDS[kind]} ${className}`} {...props} />
}

export function IconButton({ label, className = '', active, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button type="button" title={label} aria-label={label} aria-pressed={active} {...props}
      className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md text-dim hover:bg-sunk hover:text-ink disabled:opacity-40 ${active ? 'bg-sunk text-ink' : ''} ${className}`} />
  )
}

export function Popover({ trigger, children, width = 260, align = 'start' }: {
  trigger: (open: boolean, toggle: () => void) => ReactNode
  children: (close: () => void) => ReactNode
  width?: number
  align?: 'start' | 'end'
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: 'hidden' })

  useLayoutEffect(() => {
    if (!open) return
    const place = (): void => {
      const a = anchor.current!.getBoundingClientRect()
      const above = a.top > innerHeight - a.bottom
      const left = Math.max(8, Math.min(align === 'end' ? a.right - width : a.left, innerWidth - width - 8))
      setStyle({ left, width, maxHeight: (above ? a.top : innerHeight - a.bottom) - 16, ...(above ? { bottom: innerHeight - a.top + 5 } : { top: a.bottom + 5 }) })
    }
    place()
    const outside = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!panel.current?.contains(t) && !anchor.current?.contains(t)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    addEventListener('mousedown', outside, true)
    addEventListener('keydown', key)
    addEventListener('resize', place)
    return () => {
      removeEventListener('mousedown', outside, true)
      removeEventListener('keydown', key)
      removeEventListener('resize', place)
    }
  }, [open, width, align])

  return (
    <>
      <span ref={anchor} className="inline-flex min-w-0">{trigger(open, () => setOpen((o) => !o))}</span>
      {open && createPortal(
        <div ref={panel} style={style} className="fixed z-[10000] overflow-y-auto rounded-lg bg-panel p-1 shadow-[0_12px_36px_#0005] ring-1 ring-line">
          {children(() => setOpen(false))}
        </div>, document.body)}
    </>
  )
}

export function MenuItem({ children, onClick, detail, checked, danger, disabled }: {
  children: ReactNode; onClick(): void; detail?: ReactNode; checked?: boolean; danger?: boolean; disabled?: boolean
}) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} aria-current={checked}
      className={`block w-full rounded-md px-2.5 py-1.5 text-left hover:bg-blue-soft disabled:opacity-45 ${checked ? 'bg-blue-soft font-semibold' : ''} ${danger ? 'text-red' : ''}`}>
      {children}
      {detail && <span className="block text-[12px] leading-snug font-normal text-dim">{detail}</span>}
    </button>
  )
}

export function Dialog({ title, onClose, children, footer, width = 560 }: { title: string; onClose(): void; children: ReactNode; footer?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog ref={ref} onCancel={(e) => (e.preventDefault(), onClose())} aria-label={title} style={{ width }}
      className="m-auto max-h-[86vh] overflow-hidden rounded-xl bg-panel p-0 text-ink shadow-[0_24px_80px_#0007] ring-1 ring-line backdrop:bg-black/45">
      <div className="flex max-h-[86vh] flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between pr-3 pl-5">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <IconButton label="Kapat" onClick={onClose}><X size={15} /></IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">{children}</div>
        {footer && <footer className="flex shrink-0 justify-end gap-2 bg-raised px-5 py-3">{footer}</footer>}
      </div>
    </dialog>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="mt-4 block first:mt-0">
      <span className="mb-1 block font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[12px] text-dim">{hint}</span>}
    </label>
  )
}

export function Check({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange(v: boolean): void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={`mt-3 flex gap-2.5 ${disabled ? 'opacity-50' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-[3px] size-3.5 shrink-0 accent-[var(--blue)]" />
      <span><span className="font-medium">{label}</span>{hint && <span className="block text-[12px] text-dim">{hint}</span>}</span>
    </label>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="px-4 py-6 text-center text-dim">{children}</p>

export function Overlays() {
  const toasts = useStore((s) => s.toasts)
  const confirm = useStore((s) => s.confirm)
  return (
    <>
      <div className="fixed right-4 bottom-4 z-[10001] flex w-[380px] flex-col gap-2" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`flex items-start gap-2 rounded-lg px-3.5 py-2.5 shadow-[0_8px_28px_#0004] ring-1 ring-black/10 ${t.level === 'error' ? 'bg-red text-panel' : t.level === 'warn' ? 'bg-yellow text-yellow-ink' : 'bg-ink text-panel'}`}>
            <p className="selectable min-w-0 flex-1 overflow-hidden break-words whitespace-pre-wrap">{t.text}</p>
            <button type="button" aria-label="Bildirimi kapat" onClick={() => dismissToast(t.id)} className="mt-0.5 opacity-70 hover:opacity-100"><X size={14} /></button>
          </div>
        ))}
      </div>
      {confirm && (
        <Dialog title={confirm.title} width={440} onClose={() => confirm.resolve(false)}
          footer={<><Button onClick={() => confirm.resolve(false)}>Vazgeç</Button><Button kind={confirm.danger ? 'danger' : 'primary'} onClick={() => confirm.resolve(true)}>{confirm.action}</Button></>}>
          <p className="break-words whitespace-pre-wrap text-dim">{confirm.detail}</p>
        </Dialog>
      )}
    </>
  )
}
