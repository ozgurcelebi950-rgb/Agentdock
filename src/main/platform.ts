import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import crossSpawn from 'cross-spawn'

export const isWin = process.platform === 'win32'
export const isMac = process.platform === 'darwin'

/**
 * Windows'ta npm ile kurulan CLI'lar `.cmd` betiğidir; Node bunları kabuksuz başlatamaz.
 * cross-spawn PATHEXT'i çözer ve argümanları cmd.exe için güvenle kaçışlar.
 * Unix'te süreç kendi grubunda başlar, kapanınca torunları da kapanır.
 */
export function spawnProcess(command: string, args: string[], options: SpawnOptions): ChildProcess {
  if (isWin) return crossSpawn(command, args, { ...options, detached: false, windowsHide: true })
  return nodeSpawn(command, args, { detached: true, ...options })
}

/** Süreci ve alt süreçlerini kapatır. */
export function killTree(pid: number | undefined): void {
  if (!pid) return
  if (isWin) {
    try {
      nodeSpawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
    } catch {
      // Süreç zaten kapanmış.
    }
    return
  }
  const signal = (name: NodeJS.Signals): boolean => {
    try {
      process.kill(-pid, name)
      return true
    } catch {
      return false
    }
  }
  if (signal('SIGTERM')) setTimeout(() => signal('SIGKILL'), 2500).unref()
}

/** Gömülü terminalin kabuğu. */
export function defaultShell(): { file: string; args: string[] } {
  if (isWin) return { file: 'powershell.exe', args: ['-NoLogo'] }
  return { file: process.env.SHELL || '/bin/zsh', args: ['-l'] }
}

/** Terminale yazılacak komut satırı: macOS'ta POSIX, Windows'ta PowerShell sözdizimi. */
export function commandLine(parts: string[]): string {
  if (isWin) return `& ${parts.map((p) => `'${p.replaceAll("'", "''")}'`).join(' ')}`
  return parts.map((p) => (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replaceAll("'", `'\\''`)}'`)).join(' ')
}

/** CLI'ların sık kurulduğu, PATH'te olmayabilen klasörler. */
export function extraBinDirs(): string[] {
  const home = homedir()
  if (isWin) {
    const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming')
    const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    return [join(home, '.local', 'bin'), join(appData, 'npm'), join(home, '.gemini', 'bin'), join(local, 'Programs', 'opencode'), join(home, '.opencode', 'bin'), join(home, '.bun', 'bin')]
  }
  return ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')]
}

/** Windows'ta çalıştırılabilir uzantılar; Unix'te uzantısız ad. */
export function executableNames(bin: string): string[] {
  if (!isWin || /\.[a-z0-9]+$/i.test(bin)) return [bin]
  const exts = (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').map((e) => e.toLowerCase()).filter((e) => ['.exe', '.cmd', '.bat', '.com'].includes(e))
  return exts.map((e) => bin + e)
}

/** Dosya yöneticisinin adı, arayüz metinleri için. */
export const fileManager = isMac ? 'Finder' : isWin ? 'Dosya Gezgini' : 'dosya yöneticisi'
