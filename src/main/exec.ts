import { spawnProcess } from './platform'

export interface ExecOptions {
  cwd?: string
  env?: Record<string, string>
  timeout?: number
  input?: string
  /** Bu çıkış kodları hata sayılmaz. */
  okCodes?: number[]
}

const MAX = 256 * 1024 * 1024

export function exec(command: string, args: string[], options: ExecOptions = {}): Promise<{ stdout: Buffer; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawnProcess(command, args, { cwd: options.cwd, env: options.env, stdio: 'pipe', detached: false })
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    let failure: Error | undefined
    const timer = setTimeout(() => {
      failure = new Error(`${command} ${Math.round((options.timeout ?? 60_000) / 1000)} sn içinde bitmedi.`)
      child.kill('SIGKILL')
    }, options.timeout ?? 60_000)
    child.stdout!.on('data', (d: Buffer) => {
      size += d.length
      if (size > MAX) {
        failure = new Error('Çıktı çok büyük.')
        child.kill('SIGKILL')
      } else out.push(d)
    })
    child.stderr!.on('data', (d: Buffer) => err.push(d))
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const stdout = Buffer.concat(out)
      const stderr = Buffer.concat(err).toString('utf8').trim()
      const status = code ?? -1
      if (failure) reject(failure)
      else if (status !== 0 && !options.okCodes?.includes(status)) reject(new Error(stderr || stdout.toString('utf8').trim() || `${command} ${status} koduyla çıktı.`))
      else resolve({ stdout, stderr, code: status })
    })
    child.stdin!.on('error', () => {})
    child.stdin!.end(options.input ?? '')
  })
}

/** Aynı anahtar için verilen işleri sırayla çalıştırır. */
export class KeyedLock {
  private tails = new Map<string, Promise<unknown>>()

  run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(key) ?? Promise.resolve()).then(job, job)
    const tail = next.catch(() => {})
    this.tails.set(key, tail)
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key)
    })
    return next
  }
}
