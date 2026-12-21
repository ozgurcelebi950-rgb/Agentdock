import { randomUUID } from 'node:crypto'
import type { DockEvent } from '@shared/api'
import type { Agent, AgentMessage, MemoryEntry, MessageKind } from '@shared/types'
import type { Prompt } from './agents/manager'
import type { Db } from './db'

/** Ajanların birbirini tetiklemesi bu derinliği aşınca her zaman kullanıcı onayı gerekir. */
const MAX_AUTO_HOPS = 3
const ALIASES: Record<string, string[]> = { claude: ['claude', 'claudecode'], codex: ['codex', 'gpt', 'chatgpt', 'openai'], gemini: ['gemini'], antigravity: ['antigravity', 'gemini', 'agy'], opencode: ['opencode'] }
const MAX_BODY = 20_000

interface CommsDeps {
  db: Db
  emit(event: DockEvent): void
  agents(projectId: string): Agent[]
  delivery(projectId: string): 'manual' | 'auto'
  prompt(agentId: string, prompt: Prompt): void
}

export class Comms {
  /** Şu anda çalışan turu başlatan mesaj. */
  private handling = new Map<string, string>()
  private waiters = new Set<() => void>()

  constructor(private deps: CommsDeps) {
    // Kuyruk bellektedir; kapanışta teslim edilememiş mesaj yeniden onaya düşer.
    deps.db.run("UPDATE messages SET state = 'pending' WHERE state = 'queued'")
  }

  private toMessage = (r: any): AgentMessage => ({
    id: r.id, projectId: r.project_id, from: r.from_id, to: r.to_id, kind: r.kind, body: r.body, replyTo: r.reply_to ?? undefined,
    state: r.state, hops: r.hops, read: Boolean(r.read), createdAt: r.created_at,
  })

  list(projectId: string): AgentMessage[] {
    return this.deps.db.all('SELECT * FROM messages WHERE project_id = ? ORDER BY rowid DESC LIMIT 300', projectId).map(this.toMessage).reverse()
  }

  get(id: string): AgentMessage | undefined {
    const row = this.deps.db.get('SELECT * FROM messages WHERE id = ?', id)
    return row && this.toMessage(row)
  }

  nameOf(projectId: string, id: string): string {
    return id === 'user' ? 'Kullanıcı' : this.deps.agents(projectId).find((a) => a.id === id)?.name ?? 'Silinmiş ajan'
  }

  resolve(projectId: string, name: string): Agent {
    const agents = this.deps.agents(projectId)
    const wanted = name.trim().toLocaleLowerCase('tr')
    const exact = agents.find((a) => a.id === name) ?? agents.find((a) => a.name.toLocaleLowerCase('tr') === wanted)
    if (exact) return exact
    // "Gemini" gibi kısa adlar: önce ajan adının parçası, sonra sağlayıcı.
    const plain = wanted.replace(/[^\p{L}\p{N}]+/gu, '')
    const parts = plain.length < 3 ? [] : agents.filter((a) => a.name.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, '').includes(plain))
    const close = parts.length ? parts : agents.filter((a) => ALIASES[a.provider]?.includes(plain))
    if (close.length > 1) throw new Error(`"${name}" birden fazla ajana uyuyor: ${close.map((a) => a.name).join(', ')}. Kullanıcıya hangisi olduğunu sorun.`)
    const agent = close[0]
    if (!agent) throw new Error(`"${name}" adlı ajan yok. Ajanlar: ${agents.map((a) => a.name).join(', ')}`)
    return agent
  }

  /**
   * help: alıcıyı çalıştırır, onaya tabidir. info ve reply: gelen kutusuna düşer, kimseyi çalıştırmaz.
   */
  send(input: { projectId: string; from: string; to: string; kind: MessageKind; body: string; replyTo?: string }): AgentMessage {
    const { db } = this.deps
    if (input.from === input.to) throw new Error('Ajan kendisine mesaj gönderemez.')
    if (!input.body.trim()) throw new Error('Mesaj boş.')
    const cause = this.handling.get(input.from)
    const hops = input.from === 'user' ? 0 : (cause ? this.get(cause)?.hops ?? 0 : 0) + 1
    const runs = input.kind === 'help'
    const auto = input.from === 'user' || (this.deps.delivery(input.projectId) === 'auto' && hops <= MAX_AUTO_HOPS)
    const id = randomUUID().slice(0, 8)
    db.insert('messages', {
      id, project_id: input.projectId, from_id: input.from, to_id: input.to, kind: input.kind, body: input.body.slice(0, MAX_BODY),
      reply_to: input.replyTo ?? null, state: runs ? 'pending' : 'delivered', hops, created_at: Date.now(),
    })
    if (input.kind === 'reply' && input.replyTo) db.run("UPDATE messages SET state = 'answered' WHERE id = ? AND state != 'rejected'", input.replyTo)
    if (runs && auto) this.deliver(id)
    this.changed(input.projectId)
    return this.get(id)!
  }

  decide(id: string, approve: boolean): void {
    const message = this.get(id)
    if (!message || message.state !== 'pending') return
    if (approve) this.deliver(id)
    else this.deps.db.update('messages', id, { state: 'rejected' })
    this.changed(message.projectId)
  }

  private deliver(id: string): void {
    const m = this.get(id)!
    this.deps.db.update('messages', id, { state: 'queued', read: 1 })
    const from = this.nameOf(m.projectId, m.from)
    const text = m.from === 'user'
      ? m.body
      : `[AgentDock] ${from} adlı ajan yardım istiyor (mesaj kimliği: ${m.id}).\n\n${m.body}\n\nİşin bitince son yanıtın otomatik olarak ${from} ajanına iletilir.`
    this.deps.prompt(m.to, { text, messageId: id, from })
  }

  /** Okunmamış bilgi ve yanıtları bir sonraki istemin başına ekler. */
  inbox(agentId: string): { text: string; count: number } | null {
    const unread = this.unread(agentId)
    if (!unread.length) return null
    this.markRead(unread)
    const lines = unread.map((m) => `- ${this.nameOf(m.projectId, m.from)} (${m.kind === 'reply' ? `${m.replyTo} kimlikli mesaja yanıt` : 'bilgi'}): ${m.body}`)
    return { count: unread.length, text: `[AgentDock gelen kutusu: diğer ajanlardan mesajlar]\n${lines.join('\n')}\n[Gelen kutusu sonu]` }
  }

  unread(agentId: string): AgentMessage[] {
    return this.deps.db.all("SELECT * FROM messages WHERE to_id = ? AND read = 0 AND kind != 'help' ORDER BY rowid", agentId).map(this.toMessage)
  }

  markRead(messages: AgentMessage[]): void {
    for (const m of messages) this.deps.db.update('messages', m.id, { read: 1 })
    if (messages[0]) this.changed(messages[0].projectId)
  }

  turnStarted(agentId: string, messageId?: string): void {
    if (messageId) {
      this.handling.set(agentId, messageId)
      this.deps.db.run("UPDATE messages SET state = 'delivered' WHERE id = ? AND state = 'queued'", messageId)
      const m = this.get(messageId)
      if (m) this.changed(m.projectId)
    } else this.handling.delete(agentId)
  }

  /** Alıcı ayrıca yanıt göndermediyse son mesajını yanıt sayar. */
  turnEnded(agentId: string, prompt: Prompt, ok: boolean, lastText: string): void {
    const m = prompt.messageId ? this.get(prompt.messageId) : undefined
    if (m && m.from !== 'user' && m.state !== 'answered') {
      const body = ok && lastText.trim() ? lastText : 'Yanıt alınamadı: alıcı ajan turu tamamlayamadı.'
      this.send({ projectId: m.projectId, from: agentId, to: m.from, kind: 'reply', body, replyTo: m.id })
    }
    this.handling.delete(agentId)
  }

  async waitForReply(agentId: string, messageId: string, seconds: number): Promise<AgentMessage | 'rejected' | 'timeout'> {
    const until = Date.now() + seconds * 1000
    for (;;) {
      const row = this.deps.db.get('SELECT * FROM messages WHERE reply_to = ? AND to_id = ? ORDER BY rowid DESC LIMIT 1', messageId, agentId)
      if (row) {
        const reply = this.toMessage(row)
        if (!reply.read) this.markRead([reply])
        return reply
      }
      if (this.get(messageId)?.state === 'rejected') return 'rejected'
      const left = until - Date.now()
      if (left <= 0) return 'timeout'
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer)
          this.waiters.delete(done)
          resolve()
        }
        const timer = setTimeout(done, left)
        this.waiters.add(done)
      })
    }
  }

  private changed(projectId: string): void {
    this.deps.emit({ type: 'messages', projectId })
    for (const wake of [...this.waiters]) wake()
  }

  // ---- ortak hafıza

  memory(projectId: string): MemoryEntry[] {
    return this.deps.db.all('SELECT * FROM memory WHERE project_id = ? ORDER BY key', projectId)
      .map((r) => ({ key: r.key, projectId: r.project_id, value: r.value, author: r.author, updatedAt: r.updated_at }))
  }

  setMemory(projectId: string, key: string, value: string | null, author: string): void {
    const { db } = this.deps
    if (value === null) db.run('DELETE FROM memory WHERE project_id = ? AND key = ?', projectId, key)
    else {
      db.run(
        `INSERT INTO memory (project_id, key, value, author, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id, key) DO UPDATE SET value = excluded.value, author = excluded.author, updated_at = excluded.updated_at`,
        projectId, key, value.slice(0, MAX_BODY), author, Date.now())
    }
    this.deps.emit({ type: 'memory', projectId })
  }
}
