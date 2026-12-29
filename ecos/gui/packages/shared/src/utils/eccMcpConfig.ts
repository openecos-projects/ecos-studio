import {
  ECC_MCP_DEFAULT_CLOUD_URL,
  ECC_MCP_DEFAULT_TOKEN_ENV,
  type DesktopEccMcpClientId,
  type DesktopEccMcpMode,
  type DesktopEccMcpPolicy,
} from '../contracts/eccMcp.ts'

interface EccMcpClientOptions {
  client: DesktopEccMcpClientId
  mode: DesktopEccMcpMode
  policy: DesktopEccMcpPolicy
  command: string
  prefixArgs?: readonly string[]
  cloudUrl?: string
  tokenEnv?: string
  projectPath?: string
}

interface EccMcpClientSnippet {
  filename: string
  config: string
  installCommand?: string
}

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'"
}

function tomlString(value: string): string {
  return JSON.stringify(value).split('\x7f').join('\\u007f')
}

function validateCloudUrl(value: string): void {
  const url = URL.canParse(value) ? new URL(value) : null
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /\p{Cc}/u.test(value)
  ) {
    throw new Error(
      'Enter an HTTP or HTTPS cloud base URL without credentials, a query, or a fragment.',
    )
  }
}

export function buildEccMcpClientSnippet({
  client,
  mode,
  policy,
  command,
  prefixArgs = /(?:^|[\\/])ecc-mcp(?:\.exe)?$/i.test(command) ? [] : ['mcp'],
  cloudUrl = ECC_MCP_DEFAULT_CLOUD_URL,
  tokenEnv = ECC_MCP_DEFAULT_TOKEN_ENV,
  projectPath,
}: EccMcpClientOptions): EccMcpClientSnippet {
  const cloud = mode === 'cloud'
  const args = [...prefixArgs, '--mode', mode]
  if (cloud) {
    validateCloudUrl(cloudUrl)
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tokenEnv)) {
      throw new Error('Enter a valid token environment variable name.')
    }
    args.push('--cloud-url', cloudUrl, '--token-env', tokenEnv)
  }
  args.push('--policy', policy)
  if (!cloud && projectPath) args.push('--project', projectPath)

  if ([command, ...args].some((arg) => arg.includes('/tmp/.mount_'))) {
    throw new Error('Choose a persistent path outside the AppImage mount.')
  }
  if (/(?:^|[\\/])(?:ecos-)?ecc(?:\.(?:exe|cmd))?$/i.test(command)) {
    throw new Error('Choose an ecos-agent executable.')
  }

  if (client === 'codex') {
    const lines = [
      '[mcp_servers.ecos_ecc]',
      `command = ${tomlString(command)}`,
      `args = [${args.map(tomlString).join(', ')}]`,
    ]
    if (cloud) lines.push(`env_vars = [${tomlString(tokenEnv)}]`)
    return { filename: '~/.codex/config.toml', config: lines.join('\n') + '\n' }
  }

  const claude = client === 'claude-code'
  const placeholder = claude ? '${' + tokenEnv + '}' : '${env:' + tokenEnv + '}'
  const server = {
    ...(claude ? { type: 'stdio' } : {}),
    command,
    args,
    ...(cloud ? { env: { [tokenEnv]: placeholder } } : {}),
  }
  const config = JSON.stringify({ mcpServers: { 'ecos-ecc': server } }, null, 2) + '\n'
  if (!claude) return { filename: '.cursor/mcp.json', config }

  const envFlag = cloud ? ` --env ${shellQuote(`${tokenEnv}=${placeholder}`)}` : ''
  return {
    filename: '.mcp.json',
    config,
    installCommand: `claude mcp add --transport stdio --scope project${envFlag} ecos-ecc -- ${[command, ...args].map(shellQuote).join(' ')}`,
  }
}
