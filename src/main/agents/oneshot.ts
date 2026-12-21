import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '../platform'
import { StringDecoder } from 'node:string_decoder'
import { killGroup } from './process'
import type { Adapter, AdapterHost, TurnResult } from './types'

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g

/** Protokol konuşmayan CLI: her mesajda komutu bir kez çalıştırır, stdout'u yanıt olarak gösterir. */
export class OneshotAdapter implements Adapter {
  private child?: ChildProcess
  private stopping = false
  private count = 0

  constructor(private host: AdapterHost) {}

  async start(): Promise<void> {}

  prompt(text: string): Promise<TurnResult> {
    const { host } = this
    this.stopping = false
    const inline = host.args.some((a) => a.includes('{prompt}'))
    const wrapped = host.wrap(host.command, host.args.map((a) => a.replaceAll('{prompt}', text)))
    const id = `out:${++this.count}`
    return new Promise((resolve) => {
      const child = spawnProcess(wrapped.command, wrapped.args, { cwd: host.cwd, env: { ...host.env, NO_COLOR: '1', TERM: 'dumb' }, stdio: 'pipe' })
      this.child = child
      const decoder = new StringDecoder('utf8')
      let stderr = ''
      child.stdout!.on('data', (d: Buffer) => host.emit({ type: 'text', id, delta: decoder.write(d).replace(ANSI, '') }))
      child.stderr!.on('data', (d: Buffer) => (stderr = (stderr + d.toString('utf8')).slice(-4000)))
      child.on('error', (error) => resolve({ status: 'failed', error: error.message }))
      child.on('close', (code) => {
        this.child = undefined
        if (this.stopping) resolve({ status: 'stopped' })
        else if (code === 0) resolve({ status: 'completed' })
        else resolve({ status: 'failed', error: stderr.replace(ANSI, '').trim() || `Komut ${code} koduyla çıktı.` })
      })
      child.stdin!.on('error', () => {})
      child.stdin!.end(inline ? '' : text)
    })
  }

  interrupt(): void {
    this.stopping = true
    killGroup(this.child?.pid)
  }

  dispose(): void {
    this.interrupt()
  }
}
