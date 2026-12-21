import { afterEach, expect, it, vi } from 'vitest'

// Windows dalları: platform bilgisi modül yüklenirken okunur.
const real = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: real })
  vi.unstubAllEnvs()
  vi.resetModules()
})

async function as(platform: string) {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.resetModules()
  return import('../../src/main/platform')
}

it('Windows: .cmd ve .exe adları, PowerShell komut satırı, PowerShell kabuğu', async () => {
  vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD;.VBS;.JS')
  vi.stubEnv('APPDATA', 'C:\\Users\\a\\AppData\\Roaming')
  const p = await as('win32')
  expect(p.executableNames('codex')).toEqual(['codex.com', 'codex.exe', 'codex.bat', 'codex.cmd'])
  expect(p.executableNames('claude.exe')).toEqual(['claude.exe'])
  expect(p.commandLine(['C:\\Program Files\\Codex\\codex.exe', 'login', "it's"])).toBe("& 'C:\\Program Files\\Codex\\codex.exe' 'login' 'it''s'")
  expect(p.defaultShell().file).toBe('powershell.exe')
  expect(p.extraBinDirs().some((d) => d.endsWith('npm'))).toBe(true)
  expect(p.fileManager).toBe('Dosya Gezgini')
})

it('macOS: uzantısız ad, POSIX tırnaklama, oturum kabuğu', async () => {
  const p = await as('darwin')
  expect(p.executableNames('codex')).toEqual(['codex'])
  expect(p.commandLine(['/a b/claude', 'auth', 'login'])).toBe("'/a b/claude' auth login")
  expect(p.defaultShell().args).toEqual(['-l'])
})
