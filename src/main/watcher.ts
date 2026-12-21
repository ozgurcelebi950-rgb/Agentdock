import { watch, type FSWatcher } from 'node:fs'

const IGNORE = /(?:^|\/)(?:node_modules|\.venv|__pycache__|\.DS_Store|\.next|\.turbo|DerivedData|target)(?:\/|$)|\.agentdock\.tmp$|^\.git\/(?:objects|logs|lfs)|\.lock$/

/** macOS FSEvents ile klasör ağacını izler; olayları toplayıp tek seferde iletir. */
export class Watchers {
  private items = new Map<string, { watcher: FSWatcher; pending: Set<string>; timer?: NodeJS.Timeout }>()

  constructor(private notify: (root: string, paths: string[]) => void) {}

  /** Yalnızca verilen kökler izlenir; diğerleri kapatılır. */
  set(roots: string[]): void {
    for (const root of this.items.keys()) if (!roots.includes(root)) this.close(root)
    for (const root of roots) if (!this.items.has(root)) this.open(root)
  }

  private open(root: string): void {
    const pending = new Set<string>()
    const watcher = watch(root, { recursive: true }, (_event, name) => {
      if (!name || IGNORE.test(name)) return
      pending.add(name)
      const item = this.items.get(root)
      if (!item || item.timer) return
      item.timer = setTimeout(() => {
        item.timer = undefined
        const paths = [...pending]
        pending.clear()
        this.notify(root, paths)
      }, 150)
    })
    watcher.on('error', () => this.close(root))
    this.items.set(root, { watcher, pending })
  }

  private close(root: string): void {
    const item = this.items.get(root)
    if (!item) return
    clearTimeout(item.timer)
    item.watcher.close()
    this.items.delete(root)
  }

  dispose(): void {
    this.set([])
  }
}
