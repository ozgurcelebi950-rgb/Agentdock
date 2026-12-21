import { execFile } from 'node:child_process'
import { delimiter } from 'node:path'
import { extraBinDirs, isWin } from './platform'

let shellPath: Promise<string> | undefined

/** Finder'dan açılan uygulama kısa bir PATH alır; kullanıcının kabuğundaki PATH'i okur. */
export function loginPath(): Promise<string> {
  // Windows'ta Başlat menüsünden açılan uygulama kullanıcının PATH'ini zaten alır.
  if (isWin) shellPath ??= Promise.resolve([...new Set([...(process.env.PATH ?? '').split(delimiter), ...extraBinDirs()])].filter(Boolean).join(delimiter))
  shellPath ??= new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/zsh'
    const fallback = process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin'
    const child = execFile(shell, ['-ilc', 'printf "__DOCK__%s__DOCK__" "$PATH"'], { timeout: 6000 }, (_err, stdout) => {
      const found = /__DOCK__(.*?)__DOCK__/s.exec(stdout ?? '')?.[1]
      const extra = extraBinDirs()
      resolve([...new Set([...(found || fallback).split(':'), ...extra])].filter(Boolean).join(':'))
    })
    child.stdin?.end()
  })
  return shellPath
}

/** AgentDock bir Claude Code oturumundan başlatılırsa o oturumun değişkenleri alt ajana sızmamalı. */
const DROP = /^(CLAUDECODE|CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION_ID|CHILD_SESSION|EXECPATH|OAUTH_TOKEN.*|SDK_.*|HOST_.*)|CLAUDE_AGENT_SDK.*|ELECTRON_.*|NODE_OPTIONS|AGENTDOCK_.*)$/

export async function childEnv(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !DROP.test(key)) env[key] = value
  }
  // Windows'ta değişken adları büyük/küçük harfe duyarsız; eski "Path" anahtarı ikinci kopya olarak kalmasın.
  for (const key of Object.keys(env)) if (isWin && key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key]
  env.PATH = await loginPath()
  if (!isWin) env.LANG ||= 'en_US.UTF-8'
  return { ...env, ...extra }
}
