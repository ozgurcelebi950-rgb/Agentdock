// Testler için ACP konuşan küçük süreç. Model değildir; istemdeki JSON adımlarını uygular.
import { createInterface } from 'node:readline'
import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

let cwd = ''
let next = 1
let cancelled = false
const waiting = new Map()
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
const ask = (params) => new Promise((done) => { const id = `q${next++}`; waiting.set(id, done); send({ id, method: 'session/request_permission', params }) })
const options = [{ optionId: 'y', kind: 'allow_once', name: 'Allow' }, { optionId: 'n', kind: 'reject_once', name: 'Reject' }]

async function run(id, { sessionId, prompt }) {
  cancelled = false
  const { text } = prompt[0]
  for (const b of prompt.filter((p) => p.type === 'image')) update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `GÖRSEL ${b.mimeType} ${b.data}\n` } })
  if (!text.includes('[{')) {
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `DÜZ: ${text}` } })
    return send({ id, result: { stopReason: 'end_turn' } })
  }
  const steps = JSON.parse(text.slice(text.indexOf('[{'), text.lastIndexOf('}]') + 2))
  for (const [i, step] of steps.entries()) {
    if (cancelled) break
    const toolCallId = `t${id}-${i}`
    if (step.say) update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.say } })
    if (step.sleep) await new Promise((r) => setTimeout(r, step.sleep))
    if (step.run) {
      const call = { toolCallId, kind: 'execute', title: step.run, rawInput: { command: step.run } }
      update(sessionId, { sessionUpdate: 'tool_call', status: 'pending', ...call })
      const answer = await ask({ sessionId, toolCall: call, options })
      let status = 'failed'
      if (answer.outcome.optionId === 'y') try { execSync(step.run, { cwd }); status = 'completed' } catch { /* durum failed kalır */ }
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status })
    }
    if (step.write) {
      const path = resolve(cwd, step.write)
      const call = { toolCallId, kind: 'edit', title: step.write, locations: [{ path }], content: [{ type: 'diff', path, newText: step.text }] }
      update(sessionId, { sessionUpdate: 'tool_call', status: 'pending', ...call })
      const answer = step.silent ? { outcome: { optionId: 'y' } } : await ask({ sessionId, toolCall: call, options })
      let status = 'failed'
      if (answer.outcome.optionId === 'y') try { writeFileSync(path, step.text); status = 'completed' } catch (e) { update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: e.code } }) }
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status })
    }
  }
  send({ id, result: { stopReason: cancelled ? 'cancelled' : 'end_turn' } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (!m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return }
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: !process.argv.includes('--kör') }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } } } })
  if (m.method === 'session/new') { cwd = m.params.cwd; send({ id: m.id, result: { sessionId: 's1' } }) }
  if (m.method === 'session/resume') { cwd = m.params.cwd; send({ id: m.id, result: {} }) }
  if (m.method === 'session/cancel') { cancelled = true; for (const w of waiting.values()) w({ outcome: { outcome: 'cancelled' } }) }
  if (m.method === 'session/prompt') void run(m.id, m.params)
})
