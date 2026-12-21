import { contextBridge, ipcRenderer } from 'electron'
import type { DockEvent, In, Method, Out, Reply } from '@shared/api'

/** Renderer'a açılan tek yüzey. Metot adı ve girdi ana süreçte doğrulanır. */
const bridge = {
  platform: process.platform,
  async call<K extends Method>(method: K, input: In<K>): Promise<Out<K>> {
    const reply = (await ipcRenderer.invoke('dock:call', method, input)) as Reply<K>
    if (!reply.ok) throw new Error(reply.error)
    return reply.value
  },
  on(listener: (event: DockEvent) => void): () => void {
    const wrapped = (_e: unknown, event: DockEvent): void => listener(event)
    ipcRenderer.on('dock:event', wrapped)
    return () => ipcRenderer.removeListener('dock:event', wrapped)
  },
}

contextBridge.exposeInMainWorld('dock', bridge)
export type Bridge = typeof bridge
