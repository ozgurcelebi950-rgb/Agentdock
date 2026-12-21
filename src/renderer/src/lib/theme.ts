import { useEffect, useState } from 'react'
import { useStore } from '../store'

const media = matchMedia('(prefers-color-scheme: dark)')

export function useDark(): boolean {
  const theme = useStore((s) => s.settings.theme)
  const [system, setSystem] = useState(media.matches)
  useEffect(() => {
    const listen = (): void => setSystem(media.matches)
    media.addEventListener('change', listen)
    return () => media.removeEventListener('change', listen)
  }, [])
  return theme === 'system' ? system : theme === 'dark'
}
