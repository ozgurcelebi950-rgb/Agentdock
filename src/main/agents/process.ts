import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { killTree, spawnProcess } from '../platform'
import { StringDecoder } from 'node:string_decoder'

/** Satır başına bir JSON konuşan alt süreç. Kendi süreç grubunda çalışır, kapanınca torunları da kapanır. */
export class JsonProcess {
  private child?: ChildProcessWithoutNullStreams
  private stderr = ''
  private ended = false

  constructor(
    private onMessage: (message: any) => void,
    private onExit: (message: string) => void,
  ) {}

  start(command: string, args: string[], cwd: string, env: Record<string, string>): void {
    const child = spawnProcess(command, args, { cwd, env, stdio: 'pipe' }) as ChildProcessWithoutNullStreams
    this.child = child
    let buffer = ''
    const decoder = new StringDecoder('utf8')
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk)
      let at: number
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).trim()
        buffer = buffer.slice(at + 1)
        if (!line.startsWith('{')) continue
        let message: unknown
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        this.onMessage(message)
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.stdin.on('error', () => {})
    child.on('error', (error) => this.finish(error.message))
    child.on('close', (code, signal) => this.finish(this.stderr.trim() || `Süreç kapandı (${signal ?? code}).`))
  }

  private finish(message: string): void {
    if (this.ended) return
    this.ended = true
    this.onExit(message)
  }

  send(message: unknown): void {
    if (this.child?.stdin.writable) this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  kill(): void {
    killGroup(this.child?.pid)
  }
}

export const killGroup = killTree

export class RpcError extends Error {
  constructor(message: string, readonly code: number) {
    super(message)
  }
}

/** JSON-RPC 2.0 istemcisi; karşı taraf da istek gönderebilir. */
export class RpcProcess {
  private next = 1
  private waiting = new Map<number, { resolve(v: any): void; reject(e: Error): void }>()
  private process: JsonProcess
  private exit?: string

  constructor(
    private onNotify: (method: string, params: any) => void,
    private onRequest: (method: string, params: any) => Promise<unknown>,
    onExit: (message: string) => void,
  ) {
    this.process = new JsonProcess(
      (m) => this.receive(m),
      (message) => {
        this.exit = message
        for (const w of this.waiting.values()) w.reject(new Error(message))
        this.waiting.clear()
        onExit(message)
      },
    )
  }

  start(command: string, args: string[], cwd: string, env: Record<string, string>): void {
    this.process.start(command, args, cwd, env)
  }

  private receive(m: any): void {
    if (m.method && m.id !== undefined) {
      this.onRequest(m.method, m.params).then(
        (result) => this.process.send({ jsonrpc: '2.0', id: m.id, result: result ?? null }),
        (error: Error) => this.process.send({ jsonrpc: '2.0', id: m.id, error: { code: error instanceof RpcError ? error.code : -32603, message: error.message } }),
      )
    } else if (m.method) this.onNotify(m.method, m.params)
    else {
      const waiter = this.waiting.get(m.id)
      this.waiting.delete(m.id)
      if (m.error) {
        const detail = typeof m.error.data === 'string' ? m.error.data : m.error.data?.details ?? m.error.data?.message
        waiter?.reject(new RpcError([m.error.message, detail].filter(Boolean).join(': '), m.error.code))
      } else waiter?.resolve(m.result)
    }
  }

  call<T = any>(method: string, params: unknown, timeout = 0): Promise<T> {
    if (this.exit !== undefined) return Promise.reject(new Error(this.exit))
    const id = this.next++
    return new Promise<T>((resolve, reject) => {
      const timer = timeout ? setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error(`${method} ${timeout / 1000} saniyede yanıt vermedi.`))
      }, timeout) : undefined
      this.waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      })
      this.process.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params?: unknown): void {
    this.process.send({ jsonrpc: '2.0', method, params })
  }

  kill(): void {
    this.process.kill()
  }
}
