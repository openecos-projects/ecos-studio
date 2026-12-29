import { describe, expect, it } from 'vitest'
import { buildEccMcpClientSnippet } from './eccMcpConfig.ts'

const local = {
  mode: 'local',
  policy: 'candidate',
  command: "/home/designer's tools/ecos-agent",
  projectPath: '/workspace/chip design',
} as const

describe('buildEccMcpClientSnippet', () => {
  it('exports the exact local flags in Claude Code JSON and shell-quotes the install command', () => {
    const snippet = buildEccMcpClientSnippet({ ...local, client: 'claude-code' })
    expect(snippet.filename).toBe('.mcp.json')
    expect(JSON.parse(snippet.config)).toEqual({
      mcpServers: {
        'ecos-ecc': {
          type: 'stdio',
          command: local.command,
          args: [
            'mcp',
            '--mode',
            'local',
            '--policy',
            'candidate',
            '--project',
            local.projectPath,
          ],
        },
      },
    })
    expect(snippet.installCommand).toBe(
      "claude mcp add --transport stdio --scope project ecos-ecc -- '/home/designer'\\''s tools/ecos-agent' 'mcp' '--mode' 'local' '--policy' 'candidate' '--project' '/workspace/chip design'",
    )
  })

  it('outputs Codex TOML with a forwarded env name and the exact cloud argument order', () => {
    const snippet = buildEccMcpClientSnippet({
      ...local,
      client: 'codex',
      mode: 'cloud',
      policy: 'workspace-write',
      command: 'C:\\Program Files\\ECC\\ecos-agent.exe',
    })
    expect(snippet).toEqual({
      filename: '~/.codex/config.toml',
      config: [
        '[mcp_servers.ecos_ecc]',
        'command = "C:\\\\Program Files\\\\ECC\\\\ecos-agent.exe"',
        'args = ["mcp", "--mode", "cloud", "--cloud-url", "https://factory.openecos.com/eda", "--token-env", "ECC_API_TOKEN", "--policy", "workspace-write"]',
        'env_vars = ["ECC_API_TOKEN"]',
        '',
      ].join('\n'),
    })
  })

  it.each([
    { client: 'claude-code', filename: '.mcp.json', placeholder: '${FACTORY_TOKEN}' },
    {
      client: 'cursor',
      filename: '.cursor/mcp.json',
      placeholder: '${env:FACTORY_TOKEN}',
    },
  ] as const)(
    'exports the $client cloud placeholder without reading the token value',
    ({ client, filename, placeholder }) => {
      const snippet = buildEccMcpClientSnippet({
        ...local,
        client,
        mode: 'cloud',
        cloudUrl: 'https://factory.example.com/eda',
        tokenEnv: 'FACTORY_TOKEN',
        policy: 'read-only',
      })
      expect(snippet.filename).toBe(filename)
      expect(JSON.parse(snippet.config).mcpServers['ecos-ecc']).toMatchObject({
        args: [
          'mcp',
          '--mode',
          'cloud',
          '--cloud-url',
          'https://factory.example.com/eda',
          '--token-env',
          'FACTORY_TOKEN',
          '--policy',
          'read-only',
        ],
        env: { FACTORY_TOKEN: placeholder },
      })
      if (client === 'claude-code') {
        expect(snippet.installCommand).toContain("--env 'FACTORY_TOKEN=${FACTORY_TOKEN}'")
      }
    },
  )

  it('accepts direct aliases and isolated Python launch prefixes', () => {
    const alias = buildEccMcpClientSnippet({
      ...local,
      client: 'cursor',
      command: '/bin/ecc-mcp',
    })
    expect(JSON.parse(alias.config).mcpServers['ecos-ecc'].args[0]).toBe('--mode')
    const python = buildEccMcpClientSnippet({
      ...local,
      client: 'codex',
      command: 'python3',
      prefixArgs: ['-I', '/user data/agent.pyz', 'mcp'],
    })
    expect(python.config).toContain(
      'args = ["-I", "/user data/agent.pyz", "mcp", "--mode"',
    )
  })

  it.each(['claude-code', 'codex', 'cursor'] as const)(
    'rejects ephemeral paths and ECC commands for %s',
    (client) => {
      for (const override of [
        { command: '/tmp/.mount_ECOS/bin/agent' },
        { prefixArgs: ['-I', '/tmp/.mount_ECOS/agent.pyz', 'mcp'] },
        { command: '/bin/ecc' },
      ]) {
        expect(() => buildEccMcpClientSnippet({ ...local, client, ...override })).toThrow(
          /Choose a/,
        )
      }
    },
  )

  it('omits empty project and cloud fields in local mode', () => {
    const snippet = buildEccMcpClientSnippet({
      ...local,
      client: 'cursor',
      projectPath: '',
    })
    expect(JSON.parse(snippet.config)).toEqual({
      mcpServers: {
        'ecos-ecc': {
          command: local.command,
          args: ['mcp', '--mode', 'local', '--policy', 'candidate'],
        },
      },
    })
  })

  it.each([
    'https://user:password@example.com/eda',
    'https://example.com/eda?token=key',
    'file:///etc',
    '',
  ])('rejects invalid or credential-bearing cloud URLs', (cloudUrl) =>
    expect(() =>
      buildEccMcpClientSnippet({
        ...local,
        client: 'cursor',
        mode: 'cloud',
        cloudUrl,
      }),
    ).toThrow('cloud base URL'),
  )

  it('rejects invalid environment variable names before generating a snippet', () => {
    expect(() =>
      buildEccMcpClientSnippet({
        ...local,
        client: 'claude-code',
        mode: 'cloud',
        tokenEnv: 'NAME=value',
      }),
    ).toThrow('environment variable name')
  })
})
