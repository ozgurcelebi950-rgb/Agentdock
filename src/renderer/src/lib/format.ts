export const ago = (at: number): string => {
  const s = Math.round((Date.now() - at) / 1000)
  if (s < 60) return 'az önce'
  if (s < 3600) return `${Math.floor(s / 60)} dk önce`
  if (s < 86400) return `${Math.floor(s / 3600)} sa önce`
  return new Date(at).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' })
}

export const compact = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

const slash = (path: string): string => path.replaceAll('\\', '/')
/** Mutlak yolu kök klasöre göre kısaltır; Windows yolları da `/` ile döner. */
export const shorten = (path: string, root: string): string => {
  const [p, r] = [slash(path), slash(root)]
  return p.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? p.slice(r.length + 1) : path
}

export const baseName = (path: string): string => path.split(/[\\/]/).at(-1) ?? path
/** `/…` veya `C:\…` */
export const isAbsolutePath = (path: string): boolean => path.startsWith('/') || /^[a-z]:[\\/]/i.test(path) || path.startsWith('\\\\')
export const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))
