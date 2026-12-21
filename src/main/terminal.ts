import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { spawn, type IPty } from 'node-pty'
import type { DockEvent } from '@shared/api'
import type { TerminalInfo } from '@shared/types'
import { childEnv } from './env'
import { defaultShell } from './platform'

const KEEP = 200_000

export class Terminals {
  private items = new Map<string, { pty: IPty; info: TerminalInfo; projectId: string; buffer: string; out: string; timer?: NodeJS.Timeout }>()

  constructor(private emit: (event: DockEvent) => void) {}

  async create(projectId: string, cwd: string, login?: { name: string; command: string }): Promise<TerminalInfo> {
    const { file: shell, args } = defaultShell()
    const env = await childEnv({ TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'AgentDock' })
    const pty = spawn(shell, args, { name: 'xterm-256color', cols: 100, rows: 24, cwd, env })
    const info = { id: randomUUID(), title: login ? `${login.name} girişi` : basename(cwd).trim() || shell, cwd }
    const item = { pty, info, projectId, buffer: '', out: '', timer: undefined as NodeJS.Timeout | undefined }
    this.items.set(info.id, item)
    const flush = (): void => {
      item.timer = undefined
      if (item.out) this.emit({ type: 'terminal-data', id: info.id, data: item.out })
      item.out = ''
    }
    pty.onData((data) => {
      item.buffer = (item.buffer + data).slice(-KEEP)
      item.out += data
      item.timer ??= setTimeout(flush, 12)
    })
    pty.onExit(({ exitCode }) => {
      clearTimeout(item.timer)
      flush()
      this.items.delete(info.id)
      this.emit({ type: 'terminal-exit', id: info.id, code: exitCode })
    })
    if (login) pty.write(`${login.command}\r`)
    return info
  }

  list(projectId: string): TerminalInfo[] {
    return [...this.items.values()].filter((i) => i.projectId === projectId).map((i) => i.info)
  }

  /** Bekleyen çıktı tampona zaten yazıldı; iki kez gösterilmemesi için atılır. */
  buffer(id: string): string {
    const item = this.items.get(id)
    if (!item) return ''
    item.out = ''
    return item.buffer
  }

  write(id: string, data: string): void {
    this.items.get(id)?.pty.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    this.items.get(id)?.pty.resize(cols, rows)
  }

  kill(id: string): void {
    this.items.get(id)?.pty.kill()
  }

  closeProject(projectId: string): void {
    for (const item of this.items.values()) if (item.projectId === projectId) item.pty.kill()
  }

  dispose(): void {
    for (const item of this.items.values()) item.pty.kill()
  }
}
