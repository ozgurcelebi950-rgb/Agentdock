import type { Bridge } from '../../preload'
declare global {
  interface Window {
    dock: Bridge
  }
}
