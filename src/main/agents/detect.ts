import { existsSync, readdirSync, statSync } from 'node:fs'
import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { ProviderId, ProviderInfo } from '@shared/types'
import { childEnv, loginPath } from '../env'
import { exec } from '../exec'
import { expandHome } from '../paths'
import { commandLine, executableNames, isWin } from '../platform'

interface Spec {
  id: ProviderId
  name: string
  vendor: string
  bin: string
  places: () => string[]
  args: string[]
  login: string[]
  apiKeyEnv?: string
  install: string
  auth(path: string, env: Record<string, string>): Promise<Pick<ProviderInfo, 'auth' | 'authNote'>>
}

const home = homedir()

/** Claude masaüstü uygulamasının indirdiği CLI sürümleri, yeniden eskiye. */
function claudeDesktop(): string[] {
  if (isWin) return []
  const base = join(home, 'Library/Application Support/Claude/claude-code')
  const dirs = (path: string): string[] => {
    try {
      return readdirSync(path).map((n) => join(path, n)).filter((p) => statSync(p).isDirectory())
    } catch {
      return []
    }
  }
  return dirs(base)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .flatMap((version) => [version, ...dirs(version)])
    .map((dir) => join(dir, 'claude.app/Contents/MacOS/claude'))
}

const tryRun = async (path: string, args: string[], env: Record<string, string>, timeout = 15_000) => {
  try {
    const { stdout, stderr } = await exec(path, args, { env, timeout, cwd: home })
    return { ok: true, text: `${stdout.toString('utf8')}\n${stderr}` }
  } catch (error) {
    return { ok: false, text: (error as Error).message }
  }
}

export const SPECS: Spec[] = [
  {
    id: 'claude', name: 'Claude Code', vendor: 'Anthropic', bin: 'claude', args: [], login: ['auth', 'login'], apiKeyEnv: 'ANTHROPIC_API_KEY',
    places: () => [join(home, '.local/bin/claude'), join(home, '.claude/local/claude'), ...claudeDesktop()],
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    async auth(path, env) {
      const { text } = await tryRun(path, ['auth', 'status'], env)
      return /"loggedIn":\s*true/.test(text)
        ? { auth: 'ok', authNote: 'Claude hesabınızla oturum açık' }
        : { auth: 'missing', authNote: 'CLI oturumu kapalı. Claude masaüstü uygulamasındaki oturum CLI için geçerli değildir.' }
    },
  },
  {
    id: 'codex', name: 'Codex', vendor: 'OpenAI', bin: 'codex', args: [], login: ['login'], apiKeyEnv: 'OPENAI_API_KEY',
    places: () => ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', '/Applications/Codex.app/Contents/Resources/codex'],
    install: 'npm install -g @openai/codex',
    async auth(path, env) {
      const { ok, text } = await tryRun(path, ['login', 'status'], env)
      return ok && /logged in/i.test(text) && !/not logged in/i.test(text)
        ? { auth: 'ok', authNote: /chatgpt/i.test(text) ? 'ChatGPT aboneliğinizle oturum açık' : 'Oturum açık' }
        : { auth: 'missing', authNote: 'Oturum kapalı' }
    },
  },
  {
    id: 'gemini', name: 'Gemini CLI', vendor: 'Google', bin: 'gemini', args: ['--acp'], login: [], apiKeyEnv: 'GEMINI_API_KEY',
    places: () => [],
    install: 'npm install -g @google/gemini-cli',
    async auth(_path, env) {
      if (env.GEMINI_API_KEY) return { auth: 'ok', authNote: 'Ortamdaki GEMINI_API_KEY kullanılıyor' }
      return existsSync(join(home, '.gemini/oauth_creds.json'))
        ? { auth: 'unknown', authNote: 'Kayıtlı Google oturumu var; geçerliliği ilk mesajda anlaşılır' }
        : { auth: 'missing', authNote: 'Oturum veya API anahtarı yok' }
    },
  },
  {
    id: 'antigravity', name: 'Antigravity (Gemini)', vendor: 'Google', bin: 'agy', args: ['acp'], login: ['login'], apiKeyEnv: 'GEMINI_API_KEY',
    places: () => [join(home, '.gemini/bin/agy'), join(home, '.local/bin/agy')],
    install: 'https://antigravity.google adresinden Antigravity CLI kurun',
    async auth(path, env) {
      const { ok, text } = await tryRun(path, ['models'], env, 25_000)
      return ok && /^\S+\t/m.test(text)
        ? { auth: 'ok', authNote: 'Google hesabınızla oturum açık' }
        : { auth: 'missing', authNote: text.trim().split('\n').at(-1) || 'Oturum kapalı' }
    },
  },
  {
    id: 'opencode', name: 'OpenCode', vendor: 'SST', bin: 'opencode', args: ['acp'], login: ['auth', 'login'],
    places: () => [join(home, '.opencode/bin/opencode')],
    install: 'curl -fsSL https://opencode.ai/install | bash',
    async auth() {
      return { auth: 'ok', authNote: 'Ücretsiz modeller girişsiz çalışır; kendi sağlayıcınızı eklemek için giriş yapın' }
    },
  },
]

export const spec = (id: ProviderId): Spec | undefined => SPECS.find((s) => s.id === id)

async function isExecutable(path: string): Promise<boolean> {
  return access(path, isWin ? constants.F_OK : constants.X_OK).then(() => statSync(path).isFile(), () => false)
}

export async function findBinary(bin: string, places: string[] = []): Promise<string | undefined> {
  if (bin.includes('/') || (isWin && bin.includes('\\'))) {
    for (const full of executableNames(expandHome(bin))) if (await isExecutable(full)) return full
    return undefined
  }
  for (const dir of (await loginPath()).split(delimiter)) {
    for (const name of executableNames(bin)) {
      const full = join(dir, name)
      if (await isExecutable(full)) return full
    }
  }
  for (const place of places) for (const full of executableNames(place)) if (await isExecutable(full)) return full
  return undefined
}

export class Providers {
  private cache?: Promise<ProviderInfo[]>

  constructor(
    private override: (id: ProviderId) => string | undefined,
    private hasKey: (id: ProviderId) => boolean,
  ) {}

  binary(id: ProviderId): Promise<string | undefined> {
    const s = spec(id)
    if (!s) return Promise.resolve(undefined)
    const custom = this.override(id)
    return findBinary(custom || s.bin, custom ? [] : s.places())
  }

  async list(refresh = false): Promise<ProviderInfo[]> {
    if (refresh) this.cache = undefined
    this.cache ??= Promise.all(SPECS.map((s) => this.inspect(s)))
    return (await this.cache).map((p) => ({ ...p, hasApiKey: this.hasKey(p.id) }))
  }

  private async inspect(s: Spec): Promise<ProviderInfo> {
    const base = { id: s.id, name: s.name, vendor: s.vendor, installHint: s.install, apiKeyEnv: s.apiKeyEnv, hasApiKey: false }
    const path = await this.binary(s.id)
    if (!path) return { ...base, found: false, auth: 'unknown', authNote: 'Kurulu değil' }
    const env = await childEnv()
    const [version, auth] = await Promise.all([tryRun(path, ['--version'], env), s.auth(path, env)])
    const loginCommand = commandLine([path, ...s.login])
    return { ...base, found: true, path, version: version.ok ? version.text.trim().split('\n')[0] : undefined, ...auth, loginCommand }
  }
}
