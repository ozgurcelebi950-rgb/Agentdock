import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isImage } from '@shared/images'
import type { Attachment } from './agents/types'
import { fileIn, readImage, saveNew, type Resize } from './shared'
import { realPath } from './paths'

/** Kullanıcının sohbete eklediği dosyalar. Ajan başına ayrıdır; ortak klasöre girmez, öbür ajanlara gösterilmez. */
export class Attachments {
  constructor(private base: string, private resize?: Resize) {}

  path(agentId: string): string {
    return join(realPath(this.base), agentId)
  }

  async add(agentId: string, name: string, data: Uint8Array): Promise<string> {
    const dir = this.path(agentId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    return saveNew(dir, name, data)
  }

  async image(agentId: string, name: string, edge: number, limit: number): Promise<{ mime: string; data: Buffer }> {
    return readImage(await this.find(agentId, name), edge, limit, this.resize)
  }

  /** Modele gönderilecek hali: görsel küçültülür, başka dosyanın yalnızca yolu verilir. */
  async load(agentId: string, name: string): Promise<Attachment> {
    return { name, path: await this.find(agentId, name), image: isImage(name) ? await this.image(agentId, name, 1568, 1_500_000) : undefined }
  }

  /** Adlar verilmezse ajanın bütün ekleri silinir. */
  async remove(agentId: string, names?: string[]): Promise<void> {
    if (!names) return rm(this.path(agentId), { recursive: true, force: true })
    for (const name of names) {
      const path = await this.find(agentId, name).catch(() => null)
      if (path) await rm(path, { force: true })
    }
  }

  private find(agentId: string, name: string): Promise<string> {
    return fileIn(this.path(agentId), name, 'Sohbet eklerinde')
  }
}
