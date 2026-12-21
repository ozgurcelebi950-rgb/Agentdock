/** Biten turun sistem bildirimi. Markdown işaretleri bildirimde okunmaz, atılır. */
export function finishedNotice(agent: string, project: string, result: { ok: boolean; text: string }): { title: string; body: string } {
  const text = result.text.replace(/[#*`]+/g, '').replace(/\s+/g, ' ').trim()
  return { title: `${agent} ${result.ok ? 'işini bitirdi' : 'hata verdi'}`, body: (text ? `${project}: ${text}` : project).slice(0, 200) }
}
