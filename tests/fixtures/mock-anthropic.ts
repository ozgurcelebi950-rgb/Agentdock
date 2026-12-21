// Gerçek `claude` ikilisinin kontrol protokolünü hesap olmadan sınamak için yerel API ucu. Model yanıtı değildir.
import http from 'node:http'
import type { AddressInfo } from 'node:net'

export function mockAnthropic(tools: { name: string; input: object }[]): Promise<{ url: string; close(): void }> {
  const usage: object = { input_tokens: 5, output_tokens: 1 }
  let n = 0
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) return res.writeHead(404).end('{}')
      const body = JSON.parse(raw)
      const id = ++n
      const answered = JSON.stringify(body.messages).includes('tool_result')
      const blocks: any[] = !body.tools?.length || answered
        ? [{ type: 'text', text: 'mock bitti' }]
        : tools.map((t, i) => ({ type: 'tool_use', id: `toolu_${id}_${i}`, ...t }))
      const events: any[] = [{ type: 'message_start', message: { id: `msg_${id}`, type: 'message', role: 'assistant', model: 'mock', content: [], stop_reason: null, stop_sequence: null, usage } }]
      for (const [index, b] of blocks.entries()) {
        events.push({ type: 'content_block_start', index, content_block: b.type === 'text' ? { type: 'text', text: '' } : { ...b, input: {} } })
        events.push({ type: 'content_block_delta', index, delta: b.type === 'text' ? { type: 'text_delta', text: b.text } : { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } })
        events.push({ type: 'content_block_stop', index })
      }
      events.push({ type: 'message_delta', delta: { stop_reason: blocks[0].type === 'text' ? 'end_turn' : 'tool_use', stop_sequence: null }, usage })
      events.push({ type: 'message_stop' })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      res.end()
    })
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() })))
}
