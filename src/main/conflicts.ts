import type { Conflict } from '@shared/types'

interface Touch {
  agentId: string
  cwd: string
  path: string
  at: number
  /** Ajanın turu hâlâ sürüyor. */
  live: boolean
}

const fold = (path: string): string => path.normalize('NFC').toLowerCase()

/** Hangi ajanın hangi dosyaya dokunduğunu tutar. İncelenen değişiklik listeden düşer. */
export class ConflictTracker {
  private touches = new Map<string, Touch>()

  private key(agentId: string, cwd: string, path: string): string {
    return `${agentId}\0${cwd}\0${fold(path)}`
  }

  touch(agentId: string, cwd: string, path: string, at = Date.now()): void {
    this.touches.set(this.key(agentId, cwd, path), { agentId, cwd, path, at, live: true })
  }

  endTurn(agentId: string): void {
    for (const t of this.touches.values()) if (t.agentId === agentId) t.live = false
  }

  clear(agentId: string, cwd: string, path: string): void {
    this.touches.delete(this.key(agentId, cwd, path))
  }

  clearAgent(agentId: string): void {
    for (const [key, t] of this.touches) if (t.agentId === agentId) this.touches.delete(key)
  }

  /** Aynı klasörde bu dosyayı şu anda düzenleyen başka ajan. */
  liveEditor(agentId: string, cwd: string, path: string): string | undefined {
    const wanted = fold(path)
    for (const t of this.touches.values()) {
      if (t.live && t.agentId !== agentId && t.cwd === cwd && fold(t.path) === wanted) return t.agentId
    }
    return undefined
  }

  list(agentIds: string[]): Conflict[] {
    const groups = new Map<string, Touch[]>()
    for (const t of this.touches.values()) {
      if (!agentIds.includes(t.agentId)) continue
      const key = fold(t.path)
      groups.set(key, [...(groups.get(key) ?? []), t])
    }
    const out: Conflict[] = []
    for (const group of groups.values()) {
      const agents = [...new Set(group.map((t) => t.agentId))]
      if (agents.length < 2) continue
      const same = group.some((a) => group.some((b) => a.agentId !== b.agentId && a.cwd === b.cwd))
      out.push({ path: group[0].path, agentIds: agents, kind: same ? 'same' : 'branch', at: Math.max(...group.map((t) => t.at)) })
    }
    return out.sort((a, b) => b.at - a.at)
  }
}
