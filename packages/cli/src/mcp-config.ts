import { normalizeBaseUrl } from './config';

export const MCP_CLIENT_TARGETS = [
  'generic',
  'claude-code',
  'cursor',
  'claude-desktop',
  'codex',
  'cherry-studio',
] as const;

export type McpClientTarget = (typeof MCP_CLIENT_TARGETS)[number];

export function isMcpClientTarget(value: string): value is McpClientTarget {
  return (MCP_CLIENT_TARGETS as readonly string[]).includes(value);
}

export function buildMcpConfigSnippet(
  target: McpClientTarget,
  baseUrl: string,
  token = '<GATEWAY_API_KEY>',
): string {
  const origin = normalizeBaseUrl(baseUrl || 'http://localhost:3300') || 'http://localhost:3300';
  const mcpUrl = `${origin}/mcp`;
  const authHeader = `Bearer ${token || '<GATEWAY_API_KEY>'}`;

  switch (target) {
    case 'claude-code':
      return `claude mcp add --transport http lrs "${mcpUrl}" --header "Authorization: ${authHeader}"`;

    case 'cursor':
      return JSON.stringify(
        {
          mcpServers: {
            lrs: {
              url: mcpUrl,
              headers: {
                Authorization: authHeader,
              },
            },
          },
        },
        null,
        2,
      );

    case 'claude-desktop':
      return JSON.stringify(
        {
          mcpServers: {
            lrs: {
              command: 'npx',
              args: ['-y', 'mcp-remote', mcpUrl, '--header', `Authorization:${authHeader}`],
            },
          },
        },
        null,
        2,
      );

    case 'codex':
      return [
        '[mcp_servers.lrs]',
        `url = "${mcpUrl}"`,
        `http_headers = { Authorization = "${authHeader}" }`,
      ].join('\n');

    case 'cherry-studio':
      return JSON.stringify(
        {
          name: 'LRS',
          type: 'streamableHttp',
          url: mcpUrl,
          headers: {
            Authorization: authHeader,
          },
        },
        null,
        2,
      );

    case 'generic':
    default:
      return JSON.stringify(
        {
          mcpServers: {
            lrs: {
              url: mcpUrl,
              headers: {
                Authorization: authHeader,
              },
            },
          },
        },
        null,
        2,
      );
  }
}
