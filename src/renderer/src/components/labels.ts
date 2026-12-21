import type { AgentStatus, PermissionMode } from '@shared/types'

export const STATUS: Record<AgentStatus, { text: string; tone: string; dot: string }> = {
  idle: { text: 'Hazır', tone: 'bg-sunk text-dim', dot: 'bg-dim' },
  starting: { text: 'Başlatılıyor', tone: 'bg-blue-soft text-blue', dot: 'bg-blue' },
  running: { text: 'Çalışıyor', tone: 'bg-blue text-blue-ink', dot: 'bg-blue' },
  waiting: { text: 'İzin bekliyor', tone: 'bg-yellow text-yellow-ink', dot: 'bg-yellow' },
  blocked: { text: 'Sırada', tone: 'bg-blue-soft text-blue', dot: 'bg-blue' },
  done: { text: 'Tamamlandı', tone: 'bg-green/15 text-green', dot: 'bg-green' },
  error: { text: 'Hata', tone: 'bg-red text-panel', dot: 'bg-red' },
}

export const MODES: Record<PermissionMode, { text: string; detail: string }> = {
  readonly: { text: 'Salt okunur', detail: 'Dosya yazamaz, yalnızca okuma komutları çalıştırır.' },
  ask: { text: 'Her şeyi sor', detail: 'Her düzenleme ve komut için onayınız istenir.' },
  edit: { text: 'Düzenlemeye izin ver', detail: 'Proje içindeki dosyaları serbestçe düzenler, komutları sorar.' },
  auto: { text: 'Otomatik', detail: 'Yalnızca tehlikeli, proje dışı veya çakışan işlemleri sorar.' },
}
