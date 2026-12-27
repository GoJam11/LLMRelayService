#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  getConfigPath,
  loadConfigFile,
  normalizeBaseUrl,
  removeProfile,
  resolveConnection,
  saveProfile,
  setDefaultProfile,
} from './config';
import { LrsApiError, LrsClient, MANAGEMENT_OPERATION_MAP, MANAGEMENT_OPERATIONS } from './client';
import { formatKeyValue, formatTable, formatTimestamp, formatUsd, redactSecret } from './format';
import { buildMcpConfigSnippet, isMcpClientTarget, MCP_CLIENT_TARGETS } from './mcp-config';
import pkg from '../package.json';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  fetchImpl?: typeof fetch;
  configPath?: string;
}

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

const HELP_TEXT = `lrs — Official CLI for LLM Relay Service (v${pkg.version})

Usage:
  lrs <command> [subcommand] [options]

Global options:
  --url <url>          Override LRS base URL (or LRS_URL env)
  --token <key>        Override GATEWAY_API_KEY (or LRS_API_KEY env)
  --profile <name>     Select saved profile (or LRS_PROFILE env)
  --json               Output raw JSON (ideal for scripts and AI agents)
  -h, --help           Show help
  -v, --version        Show version

Commands:
  auth login --url <url> --token <key> [--profile <name>]
  auth status | profiles | use <name> | logout [name]

  health               Check gateway reachability (no auth)
  status               Show instance overview, counts, and discovery URLs

  providers builtins
  providers list | get <channel> [--include-auth]
  providers quota <channel> [--refresh]
  providers add --data <json|@file> | (--name <ch> [--builtin <id> | --base-url <url>] [--type openai|anthropic] [--models a,b] [--auth-value <key>])
  providers update <channel> --data <json|@file> | [--priority N] [--models a,b] [--base-url <url>]
  providers enable <channel> | disable <channel> | rm <channel>
  providers test <channel> [--model <id>]
  providers upstream-models <channel>
  providers preview-models --data <json|@file>

  models list
  models set-meta <channel> <modelId> --data <json|@file> | [--context N]

  aliases list
  aliases add --data <json|@file> | (--alias <name> --provider <ch> --model <id> [--description <txt>])
  aliases update <id> --data <json|@file>
  aliases enable <id> | disable <id> | rm <id>

  keys list | get <id>
  keys create --name <label> [--quota <usd>]
  keys rename <id> --name <label>
  keys set-models <id> --models <a,b|empty>
  keys set-quota <id> --quota <usd|null>
  keys rm <id>

  settings timeouts [get|set] [--data <json|@file>]
  settings failover [get|set] [--data <json|@file>]
  settings storage [get|set|prune] [--data <json|@file>]
  settings cors [get|set] [--data <json|@file>]

  logs list [--limit N] [--offset N] [--range 24h] [--status success|error] [--route <ch>] [--model <id>] [--search <q>]
  logs get <requestId> [--max-payload-chars N]
  stats [--range 24h] [--route <ch>] [--model <id>] [--client <name>]
  filters

  api <METHOD> <path> [--query k=v ...] [--data <json|@file>]
  openapi              Fetch live /openapi.json from the server
  llms                 Fetch live /llms.txt from the server
  schema [opId] [--live]   Inspect SSOT operation schema (bundled or live)
  mcp-config [target]  Print Remote MCP config (${MCP_CLIENT_TARGETS.join('|')})
`;

const MULTI_VALUE_FLAGS = new Set(['query']);
const BOOLEAN_FLAGS = new Set([
  'json',
  'help',
  'version',
  'include-auth',
  'live',
  'enabled',
  'visible',
  'return-real-model',
  'auto-sync-models',
  'claude-code-compat',
  'reveal-token',
  'refresh',
]);

export function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-h') {
      flags.help = true;
      continue;
    }
    if (token === '-v') {
      flags.version = true;
      continue;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      let key: string;
      let inlineValue: string | undefined;
      if (eqIdx !== -1) {
        key = token.slice(2, eqIdx);
        inlineValue = token.slice(eqIdx + 1);
      } else {
        key = token.slice(2);
      }

      if (inlineValue !== undefined) {
        if (MULTI_VALUE_FLAGS.has(key)) {
          const current = Array.isArray(flags[key]) ? (flags[key] as string[]) : [];
          current.push(inlineValue);
          flags[key] = current;
        } else {
          flags[key] = inlineValue;
        }
        continue;
      }

      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }

      const next = argv[i + 1];
      if (next === undefined || (next.startsWith('--') && next.length > 2)) {
        flags[key] = true;
        continue;
      }
      i += 1;
      if (MULTI_VALUE_FLAGS.has(key)) {
        const current = Array.isArray(flags[key]) ? (flags[key] as string[]) : [];
        current.push(next);
        flags[key] = current;
      } else {
        flags[key] = next;
      }
      continue;
    }

    positionals.push(token);
  }

  return { positionals, flags };
}

function getStringFlag(flags: ParsedArgs['flags'], key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' ? val : undefined;
}

function getBoolFlag(flags: ParsedArgs['flags'], key: string): boolean {
  const val = flags[key];
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') return val.toLowerCase() === 'true' || val === '1';
  return false;
}

function getMultiFlag(flags: ParsedArgs['flags'], key: string): string[] {
  const val = flags[key];
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') return [val];
  return [];
}

function parseJsonInput(raw: string): unknown {
  const trimmed = raw.trim();
  const content = trimmed.startsWith('@') ? readFileSync(trimmed.slice(1), 'utf8') : trimmed;
  try {
    return JSON.parse(content);
  } catch (err) {
    throw new UsageError(`Invalid JSON payload: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function parseQueryPairs(pairs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) {
      throw new UsageError(`Invalid --query "${pair}". Expected key=value.`);
    }
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1);
    if (!key) {
      throw new UsageError(`Invalid --query "${pair}". Key cannot be empty.`);
    }
    out[key] = val;
  }
  return out;
}

function parseCsvList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'empty' || trimmed === 'none') return [];
  return trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function requireArg(value: string | undefined, name: string): string {
  if (!value || !value.trim()) {
    throw new UsageError(`Missing required argument: ${name}`);
  }
  return value.trim();
}

export async function runCli(
  argv: string[],
  io: CliIo = {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
  },
): Promise<number> {
  try {
    const { positionals, flags } = parseArgv(argv);
    const jsonMode = getBoolFlag(flags, 'json');

    if (getBoolFlag(flags, 'version')) {
      io.stdout(pkg.version);
      return 0;
    }

    if (getBoolFlag(flags, 'help') || positionals.length === 0) {
      io.stdout(HELP_TEXT.trimEnd());
      return 0;
    }

    const configPath = io.configPath ?? getConfigPath();
    const conn = resolveConnection(
      {
        url: getStringFlag(flags, 'url'),
        token: getStringFlag(flags, 'token'),
        profile: getStringFlag(flags, 'profile'),
      },
      configPath,
    );

    const client = new LrsClient({
      baseUrl: conn.url,
      token: conn.token,
      fetchImpl: io.fetchImpl,
    });

    const out = (data: unknown, humanText?: string) => {
      if (jsonMode || humanText === undefined) {
        io.stdout(JSON.stringify(data, null, 2));
      } else {
        io.stdout(humanText);
      }
    };

    const [cmd, sub, arg1, arg2] = positionals;

    // ── auth ────────────────────────────────────────────────────────────────
    if (cmd === 'auth') {
      if (sub === 'login') {
        const url = normalizeBaseUrl(getStringFlag(flags, 'url') || conn.url);
        const token = getStringFlag(flags, 'token') || conn.token;
        const profileName = getStringFlag(flags, 'profile') || 'default';
        if (!url) throw new UsageError('Missing --url');
        if (!token) throw new UsageError('Missing --token');

        saveProfile(profileName, { url, token }, true, configPath);
        out(
          { ok: true, profile: profileName, url, configPath },
          `Saved profile "${profileName}" -> ${url}\nConfig file: ${configPath}`,
        );
        return 0;
      }

      if (sub === 'status') {
        const info = {
          configPath,
          profile: conn.profile,
          source: conn.source,
          url: conn.url || null,
          token: conn.token ? redactSecret(conn.token) : null,
          configured: Boolean(conn.url && conn.token),
        };
        out(
          info,
          formatKeyValue([
            ['Config', configPath],
            ['Profile', conn.profile],
            ['Source', conn.source],
            ['URL', conn.url || '(not set)'],
            ['Token', redactSecret(conn.token)],
          ]),
        );
        return 0;
      }

      if (sub === 'profiles') {
        const cfg = loadConfigFile(configPath);
        const entries = Object.entries(cfg.profiles).map(([name, profile]) => ({
          name,
          default: name === cfg.defaultProfile,
          url: profile.url,
          token: redactSecret(profile.token),
        }));
        out(
          { defaultProfile: cfg.defaultProfile, profiles: entries },
          formatTable(
            ['DEFAULT', 'PROFILE', 'URL', 'TOKEN'],
            entries.map((e) => [e.default ? '*' : '', e.name, e.url, e.token]),
          ),
        );
        return 0;
      }

      if (sub === 'use') {
        const name = requireArg(arg1, 'profile name');
        const cfg = setDefaultProfile(name, configPath);
        out({ ok: true, defaultProfile: cfg.defaultProfile }, `Switched default profile to "${cfg.defaultProfile}".`);
        return 0;
      }

      if (sub === 'logout') {
        const { removed, config } = removeProfile(arg1, configPath);
        out(
          { ok: true, removed, defaultProfile: config.defaultProfile },
          `Removed profile "${removed}".`,
        );
        return 0;
      }

      throw new UsageError(`Unknown auth subcommand: ${sub ?? '(missing)'}`);
    }

    // ── health / status ─────────────────────────────────────────────────────
    if (cmd === 'health') {
      const res = await client.callOperation<{ status: string }>('get_health');
      out(res, `status: ${res.status}`);
      return 0;
    }

    if (cmd === 'status') {
      const res = await client.callOperation<{ data: Record<string, any> }>('get_system_info');
      const d = res.data;
      out(
        res,
        formatKeyValue([
          ['Service', `${d.name} v${d.version}`],
          ['Status', d.status],
          ['Providers', `${d.counts.enabledProviders}/${d.counts.providers} enabled`],
          ['Aliases', `${d.counts.enabledAliases}/${d.counts.aliases} enabled`],
          ['API Keys', d.counts.apiKeys],
          ['Failover', d.failoverEnabled ? 'enabled' : 'disabled'],
          ['Retention', `${d.retentionMaxRecords} records`],
          ['OpenAPI', d.endpoints.openapi],
          ['llms.txt', d.endpoints.llmsTxt],
          ['Remote MCP', d.endpoints.mcp],
        ]),
      );
      return 0;
    }

    // ── providers ───────────────────────────────────────────────────────────
    if (cmd === 'providers') {
      if (sub === 'builtins') {
        const res = await client.callOperation<{ data: any[] }>('list_builtin_providers');
        out(
          res,
          formatTable(
            ['ID', 'LABEL', 'TYPE', 'QUOTA', 'BASE URL'],
            res.data.map((b) => [
              b.id,
              b.label,
              Array.isArray(b.endpoints) && b.endpoints.length > 0
                ? b.endpoints.map((ep: any) => ep.type).join('+')
                : b.type,
              b.capabilities?.quota ? 'yes' : 'no',
              b.baseUrl,
            ]),
          ),
        );
        return 0;
      }

      if (sub === 'list' || !sub) {
        const res = await client.callOperation<{ data: any[] }>('list_providers');
        out(
          res,
          formatTable(
            ['CHANNEL', 'KIND', 'TYPE', 'ENABLED', 'PRIORITY', 'HEALTH', 'MODELS', 'BASE URL'],
            res.data.map((p) => [
              p.channelName,
              p.builtinProvider ? `builtin:${p.builtinProvider}` : 'custom',
              Array.isArray(p.endpoints) && p.endpoints.length > 0
                ? p.endpoints.map((ep: any) => ep.type).join('+')
                : p.type,
              p.enabled ? 'yes' : 'no',
              p.priority,
              p.healthStatus ?? '-',
              Array.isArray(p.models) ? p.models.length : 0,
              p.targetBaseUrl,
            ]),
          ),
        );
        return 0;
      }

      if (sub === 'quota') {
        const channelName = requireArg(arg1, 'channelName');
        const refresh = getBoolFlag(flags, 'refresh') ? 'true' : 'false';
        const res = await client.callOperation<{ data: any }>('get_provider_quota', {
          params: { channelName },
          query: { refresh },
        });
        const formatQuotaMoney = (value: number | null | undefined, currency?: string): string => {
          if (value == null || !Number.isFinite(value)) return '-';
          const code = (currency || 'USD').toUpperCase();
          if (code === 'CNY') {
            return `¥${Math.abs(value) > 0 && Math.abs(value) < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
          }
          if (code === 'USD') {
            return formatUsd(value);
          }
          return `${code} ${value.toFixed(2)}`;
        };
        const q = res.data;
        const breakdown: any[] = Array.isArray(q.balanceBreakdown) ? q.balanceBreakdown : [];
        const summaryRows: Array<[string, string]> = [
          ['Channel', `${q.channelName} (${q.builtinProviderLabel})`],
          ['Balance', formatQuotaMoney(q.balance, q.currency)],
        ];
        if (q.planName) {
          summaryRows.push(['Plan', q.planName]);
        }
        if (typeof q.isAvailable === 'boolean') {
          summaryRows.push(['Available', q.isAvailable ? 'yes' : 'no']);
        }
        if (q.totalUsed != null || (breakdown.length === 0 && !q.planName)) {
          summaryRows.push(['Total Used', formatQuotaMoney(q.totalUsed, q.currency)]);
        }
        summaryRows.push(['Fetched', formatTimestamp(q.fetchedAt)]);
        summaryRows.push(['Cached', q.cached ? 'yes' : 'no']);
        const summary = formatKeyValue(summaryRows);
        const breakdownTable = breakdown.length
          ? '\n\n' + formatTable(
              ['CURRENCY', 'TOTAL', 'GRANTED', 'TOPPED UP'],
              breakdown.map((item) => [
                item.currency,
                formatQuotaMoney(item.total, item.currency),
                formatQuotaMoney(item.granted, item.currency),
                formatQuotaMoney(item.toppedUp, item.currency),
              ]),
            )
          : '';
        const windows: any[] = Array.isArray(q.windows) ? q.windows : [];
        const windowTable = windows.length
          ? '\n\n' + formatTable(
              ['WINDOW', 'STATUS', 'REMAINING', 'USED', 'LIMIT', 'RESETS AT'],
              windows.map((w) => [
                w.label ?? w.period,
                w.status,
                w.remaining != null ? formatQuotaMoney(w.remaining, q.currency) : '-',
                w.used != null ? formatQuotaMoney(w.used, q.currency) : '-',
                w.limit != null ? formatQuotaMoney(w.limit, q.currency) : '-',
                w.resetsAt ?? '-',
              ]),
            )
          : '';
        out(res, summary + breakdownTable + windowTable);
        return 0;
      }

      if (sub === 'get') {
        const channelName = requireArg(arg1, 'channelName');
        const includeAuth = getBoolFlag(flags, 'include-auth') ? 'true' : 'false';
        const res = await client.callOperation<{ data: any }>('get_provider', {
          params: { channelName },
          query: { includeAuth },
        });
        out(res);
        return 0;
      }

      if (sub === 'add') {
        const dataRaw = getStringFlag(flags, 'data');
        let body: Record<string, unknown>;
        if (dataRaw) {
          body = parseJsonInput(dataRaw) as Record<string, unknown>;
        } else {
          const channelName = requireArg(getStringFlag(flags, 'name'), '--name');
          const builtinProvider = getStringFlag(flags, 'builtin');
          const rawBaseUrl = getStringFlag(flags, 'base-url');
          const targetBaseUrl = builtinProvider ? rawBaseUrl : requireArg(rawBaseUrl, '--base-url');
          const rawType = getStringFlag(flags, 'type');
          const type = rawType || (builtinProvider ? undefined : 'openai');
          const models = parseCsvList(getStringFlag(flags, 'models')) ?? [];
          const priorityRaw = getStringFlag(flags, 'priority');
          const authValue = getStringFlag(flags, 'auth-value');
          const authHeader = getStringFlag(flags, 'auth-header') || (type === 'anthropic' ? 'x-api-key' : type ? 'authorization' : undefined);
          const responsesMode = getStringFlag(flags, 'responses-mode');
          body = {
            channelName,
            ...(builtinProvider ? { builtinProvider } : {}),
            ...(type ? { type } : {}),
            ...(targetBaseUrl ? { targetBaseUrl } : {}),
            models,
            ...(priorityRaw !== undefined ? { priority: Number(priorityRaw) } : {}),
            ...(authValue ? { auth: { ...(authHeader ? { header: authHeader } : {}), value: authValue } } : {}),
            ...(responsesMode ? { responsesMode } : {}),
          };
        }
        const res = await client.callOperation<{ data: any }>('create_provider', { body });
        out(res, `Created provider "${res.data.channelName}" (${res.data.type}).`);
        return 0;
      }

      if (sub === 'update') {
        const channelName = requireArg(arg1, 'channelName');
        const dataRaw = getStringFlag(flags, 'data');
        const body: Record<string, unknown> = dataRaw ? (parseJsonInput(dataRaw) as Record<string, unknown>) : {};
        const baseUrl = getStringFlag(flags, 'base-url');
        const priorityRaw = getStringFlag(flags, 'priority');
        const models = parseCsvList(getStringFlag(flags, 'models'));
        const responsesMode = getStringFlag(flags, 'responses-mode');
        if (baseUrl !== undefined) body.targetBaseUrl = baseUrl;
        if (priorityRaw !== undefined) body.priority = Number(priorityRaw);
        if (models !== undefined) body.models = models;
        if (responsesMode !== undefined) body.responsesMode = responsesMode;
        const res = await client.callOperation<{ data: any }>('update_provider', {
          params: { channelName },
          body,
        });
        out(res, `Updated provider "${res.data.channelName}".`);
        return 0;
      }

      if (sub === 'enable' || sub === 'disable') {
        const channelName = requireArg(arg1, 'channelName');
        const enabled = sub === 'enable';
        const res = await client.callOperation<{ data: any }>('toggle_provider', {
          params: { channelName },
          body: { enabled },
        });
        out(res, `Provider "${res.data.channelName}" is now ${enabled ? 'enabled' : 'disabled'}.`);
        return 0;
      }

      if (sub === 'rm' || sub === 'delete') {
        const channelName = requireArg(arg1, 'channelName');
        const res = await client.callOperation('delete_provider', { params: { channelName } });
        out(res, `Deleted provider "${channelName}".`);
        return 0;
      }

      if (sub === 'test') {
        const channelName = requireArg(arg1, 'channelName');
        const model = getStringFlag(flags, 'model');
        const res = await client.callOperation<{ data: any }>('test_provider', {
          params: { channelName },
          body: model ? { model } : {},
        });
        const d = res.data;
        out(res, `[${d.status}] ${channelName} (${d.model}) — ${d.latencyMs}ms — ${d.message}`);
        return 0;
      }

      if (sub === 'upstream-models') {
        const channelName = requireArg(arg1, 'channelName');
        const res = await client.callOperation<{ data: { models: Array<{ id: string }> } }>('list_upstream_models', {
          params: { channelName },
        });
        out(res, res.data.models.map((m) => m.id).join('\n') || '(empty)');
        return 0;
      }

      if (sub === 'preview-models') {
        const dataRaw = requireArg(getStringFlag(flags, 'data'), '--data');
        const body = parseJsonInput(dataRaw);
        const res = await client.callOperation<{ data: { models: Array<{ id: string }> } }>('preview_upstream_models', { body });
        out(res, res.data.models.map((m) => m.id).join('\n') || '(empty)');
        return 0;
      }

      throw new UsageError(`Unknown providers subcommand: ${sub}`);
    }

    // ── models ──────────────────────────────────────────────────────────────
    if (cmd === 'models') {
      if (sub === 'list' || !sub) {
        const res = await client.callOperation<{ data: { openai: any[]; anthropic: any[] } }>('list_models');
        const rows = [...res.data.openai, ...res.data.anthropic].map((m) => [
          m.type,
          m.channelName,
          m.id,
          m.context ?? '-',
          m.pricing?.input ?? '-',
          m.pricing?.output ?? '-',
        ]);
        out(res, formatTable(['TYPE', 'CHANNEL', 'MODEL', 'CONTEXT', 'IN$/1M', 'OUT$/1M'], rows));
        return 0;
      }

      if (sub === 'set-meta') {
        const channelName = requireArg(arg1, 'channelName');
        const modelId = requireArg(arg2, 'modelId');
        const dataRaw = getStringFlag(flags, 'data');
        const body: Record<string, unknown> = dataRaw ? (parseJsonInput(dataRaw) as Record<string, unknown>) : {};
        const contextRaw = getStringFlag(flags, 'context');
        if (contextRaw !== undefined) body.context = Number(contextRaw);
        const res = await client.callOperation('set_model_metadata', {
          params: { channelName, modelId },
          body,
        });
        out(res, `Updated metadata for ${channelName}/${modelId}.`);
        return 0;
      }

      throw new UsageError(`Unknown models subcommand: ${sub}`);
    }

    // ── aliases ─────────────────────────────────────────────────────────────
    if (cmd === 'aliases') {
      if (sub === 'list' || !sub) {
        const res = await client.callOperation<{ data: any[] }>('list_aliases');
        out(
          res,
          formatTable(
            ['ID', 'ALIAS', 'ENABLED', 'VISIBLE', 'TARGETS'],
            res.data.map((a) => [
              a.id,
              a.alias,
              a.enabled ? 'yes' : 'no',
              a.visible ? 'yes' : 'no',
              Array.isArray(a.targets)
                ? a.targets.map((t: any) => `${t.provider}:${t.model}`).join(' -> ')
                : `${a.provider}:${a.model}`,
            ]),
          ),
        );
        return 0;
      }

      if (sub === 'add') {
        const dataRaw = getStringFlag(flags, 'data');
        let body: Record<string, unknown>;
        if (dataRaw) {
          body = parseJsonInput(dataRaw) as Record<string, unknown>;
        } else {
          const alias = requireArg(getStringFlag(flags, 'alias'), '--alias');
          const provider = requireArg(getStringFlag(flags, 'provider'), '--provider');
          const model = requireArg(getStringFlag(flags, 'model'), '--model');
          const description = getStringFlag(flags, 'description');
          body = {
            alias,
            provider,
            model,
            ...(description !== undefined ? { description } : {}),
          };
        }
        const res = await client.callOperation<{ data: any }>('create_alias', { body });
        out(res, `Created alias "${res.data.alias}" (id=${res.data.id}).`);
        return 0;
      }

      if (sub === 'update') {
        const id = requireArg(arg1, 'id');
        const dataRaw = requireArg(getStringFlag(flags, 'data'), '--data');
        const res = await client.callOperation<{ data: any }>('update_alias', {
          params: { id },
          body: parseJsonInput(dataRaw),
        });
        out(res, `Updated alias "${res.data.alias}" (id=${res.data.id}).`);
        return 0;
      }

      if (sub === 'enable' || sub === 'disable') {
        const id = requireArg(arg1, 'id');
        const enabled = sub === 'enable';
        const res = await client.callOperation<{ data: any }>('toggle_alias', {
          params: { id },
          body: { enabled },
        });
        out(res, `Alias "${res.data.alias}" is now ${enabled ? 'enabled' : 'disabled'}.`);
        return 0;
      }

      if (sub === 'rm' || sub === 'delete') {
        const id = requireArg(arg1, 'id');
        const res = await client.callOperation('delete_alias', { params: { id } });
        out(res, `Deleted alias #${id}.`);
        return 0;
      }

      throw new UsageError(`Unknown aliases subcommand: ${sub}`);
    }

    // ── keys ────────────────────────────────────────────────────────────────
    if (cmd === 'keys') {
      if (sub === 'list' || !sub) {
        const res = await client.callOperation<{ data: any[] }>('list_api_keys');
        out(
          res,
          formatTable(
            ['ID', 'NAME', 'PREFIX', 'USED', 'QUOTA', 'ALLOWED MODELS', 'LAST USED'],
            res.data.map((k) => [
              k.id,
              k.name,
              k.prefix,
              formatUsd(k.cost_used),
              k.cost_quota === null ? 'unlimited' : formatUsd(k.cost_quota),
              k.allowed_models?.length ? k.allowed_models.join(',') : '*',
              formatTimestamp(k.last_used_at),
            ]),
          ),
        );
        return 0;
      }

      if (sub === 'get') {
        const id = requireArg(arg1, 'id');
        const res = await client.callOperation<{ data: any }>('get_api_key', { params: { id } });
        out(res);
        return 0;
      }

      if (sub === 'create') {
        const name = requireArg(getStringFlag(flags, 'name'), '--name');
        const quotaRaw = getStringFlag(flags, 'quota');
        const cost_quota =
          quotaRaw === undefined || quotaRaw === 'null' ? null : Number(quotaRaw);
        const res = await client.callOperation<{ data: { key: string; record: any } }>('create_api_key', {
          body: { name, cost_quota },
        });
        out(
          res,
          formatKeyValue([
            ['ID', res.data.record.id],
            ['Name', res.data.record.name],
            ['Key', res.data.key],
            ['Quota', res.data.record.cost_quota === null ? 'unlimited' : formatUsd(res.data.record.cost_quota)],
          ]),
        );
        return 0;
      }

      if (sub === 'rename') {
        const id = requireArg(arg1, 'id');
        const name = requireArg(getStringFlag(flags, 'name'), '--name');
        const res = await client.callOperation('rename_api_key', { params: { id }, body: { name } });
        out(res, `Renamed key ${id} to "${name}".`);
        return 0;
      }

      if (sub === 'set-models') {
        const id = requireArg(arg1, 'id');
        const modelsRaw = requireArg(getStringFlag(flags, 'models'), '--models');
        const models = parseCsvList(modelsRaw) ?? [];
        const res = await client.callOperation('set_api_key_allowed_models', {
          params: { id },
          body: { models },
        });
        out(res, `Updated allowed models for key ${id}: ${models.length ? models.join(', ') : '(all models)'}`);
        return 0;
      }

      if (sub === 'set-quota') {
        const id = requireArg(arg1, 'id');
        const quotaRaw = requireArg(getStringFlag(flags, 'quota'), '--quota');
        const cost_quota = quotaRaw === 'null' || quotaRaw === 'none' ? null : Number(quotaRaw);
        const res = await client.callOperation('set_api_key_quota', {
          params: { id },
          body: { cost_quota },
        });
        out(res, `Updated quota for key ${id}: ${cost_quota === null ? 'unlimited' : formatUsd(cost_quota)}`);
        return 0;
      }

      if (sub === 'rm' || sub === 'delete') {
        const id = requireArg(arg1, 'id');
        const res = await client.callOperation('delete_api_key', { params: { id } });
        out(res, `Deleted key ${id}.`);
        return 0;
      }

      throw new UsageError(`Unknown keys subcommand: ${sub}`);
    }

    // ── settings ────────────────────────────────────────────────────────────
    if (cmd === 'settings') {
      if (sub === 'timeouts') {
        if (arg1 === 'set') {
          const dataRaw = requireArg(getStringFlag(flags, 'data'), '--data');
          const res = await client.callOperation('update_timeout_settings', { body: parseJsonInput(dataRaw) });
          out(res);
          return 0;
        }
        const res = await client.callOperation('get_timeout_settings');
        out(res);
        return 0;
      }

      if (sub === 'failover') {
        if (arg1 === 'set') {
          const dataRaw = requireArg(getStringFlag(flags, 'data'), '--data');
          const res = await client.callOperation('update_failover_policy', { body: parseJsonInput(dataRaw) });
          out(res);
          return 0;
        }
        const res = await client.callOperation('get_failover_policy');
        out(res);
        return 0;
      }

      if (sub === 'storage') {
        if (arg1 === 'set') {
          const dataRaw = requireArg(getStringFlag(flags, 'data'), '--data');
          const res = await client.callOperation('update_storage_settings', { body: parseJsonInput(dataRaw) });
          out(res);
          return 0;
        }
        if (arg1 === 'prune') {
          const res = await client.callOperation('prune_request_details');
          out(res);
          return 0;
        }
        const res = await client.callOperation('get_storage_settings');
        out(res);
        return 0;
      }

      if (sub === 'cors') {
        if (arg1 === 'set') {
          const dataRaw = requireArg(getStringFlag(flags, 'data'), '--data');
          const res = await client.callOperation('update_cors_settings', { body: parseJsonInput(dataRaw) });
          out(res);
          return 0;
        }
        const res = await client.callOperation('get_cors_settings');
        out(res);
        return 0;
      }

      throw new UsageError(`Unknown settings subcommand: ${sub ?? '(missing)'} (use timeouts, failover, storage, or cors)`);
    }

    // ── logs / stats / filters ──────────────────────────────────────────────
    if (cmd === 'logs') {
      if (sub === 'list' || !sub) {
        const query: Record<string, string | undefined> = {
          limit: getStringFlag(flags, 'limit'),
          offset: getStringFlag(flags, 'offset'),
          range: getStringFlag(flags, 'range'),
          status: getStringFlag(flags, 'status'),
          route: getStringFlag(flags, 'route'),
          model: getStringFlag(flags, 'model'),
          client: getStringFlag(flags, 'client'),
          api_key_name: getStringFlag(flags, 'api-key-name'),
          search: getStringFlag(flags, 'search'),
          cache_state: getStringFlag(flags, 'cache-state'),
          sort_by: getStringFlag(flags, 'sort-by'),
          sort_order: getStringFlag(flags, 'sort-order'),
        };
        const res = await client.callOperation<{ data: any[]; total: number }>('list_requests', { query });
        out(
          res,
          `${formatTable(
            ['ID', 'TIME', 'STATUS', 'ROUTE', 'MODEL', 'CLIENT', 'COST'],
            res.data.map((r) => [
              r.request_id,
              formatTimestamp(r.created_at),
              r.response_status ?? '-',
              r.route_prefix,
              r.request_model,
              r.client_label ?? '-',
              formatUsd(r.response_usage?.cost),
            ]),
          )}\nTotal: ${res.total}`,
        );
        return 0;
      }

      if (sub === 'get') {
        const requestId = requireArg(arg1, 'requestId');
        const maxPayloadChars = getStringFlag(flags, 'max-payload-chars');
        const res = await client.callOperation('get_request', {
          params: { requestId },
          query: maxPayloadChars ? { maxPayloadChars } : undefined,
        });
        out(res);
        return 0;
      }

      throw new UsageError(`Unknown logs subcommand: ${sub}`);
    }

    if (cmd === 'stats') {
      const query: Record<string, string | undefined> = {
        range: getStringFlag(flags, 'range'),
        from: getStringFlag(flags, 'from'),
        to: getStringFlag(flags, 'to'),
        route: getStringFlag(flags, 'route'),
        model: getStringFlag(flags, 'model'),
        client: getStringFlag(flags, 'client'),
      };
      const res = await client.callOperation('get_stats', { query });
      out(res);
      return 0;
    }

    if (cmd === 'filters') {
      const res = await client.callOperation('get_filters');
      out(res);
      return 0;
    }

    // ── api / openapi / llms / schema / mcp-config ──────────────────────────
    if (cmd === 'api') {
      const method = requireArg(sub, 'METHOD').toUpperCase();
      const path = requireArg(arg1, 'path');
      const query = parseQueryPairs(getMultiFlag(flags, 'query'));
      const dataRaw = getStringFlag(flags, 'data');
      const body = dataRaw !== undefined ? parseJsonInput(dataRaw) : undefined;
      const res = await client.rawRequest(method, path, { query, body });
      out(res);
      return 0;
    }

    if (cmd === 'openapi') {
      const spec = await client.fetchOpenApi();
      io.stdout(JSON.stringify(spec, null, 2));
      return 0;
    }

    if (cmd === 'llms') {
      const text = await client.fetchLlmsTxt();
      io.stdout(text.trimEnd());
      return 0;
    }

    if (cmd === 'schema') {
      const opId = sub;
      const live = getBoolFlag(flags, 'live');
      if (live) {
        const spec = await client.fetchOpenApi();
        if (!opId) {
          io.stdout(JSON.stringify(spec, null, 2));
          return 0;
        }
        const paths = (spec.paths ?? {}) as Record<string, Record<string, any>>;
        for (const [p, methods] of Object.entries(paths)) {
          for (const [m, def] of Object.entries(methods)) {
            if (def?.operationId === opId) {
              io.stdout(JSON.stringify({ method: m.toUpperCase(), path: p, ...def }, null, 2));
              return 0;
            }
          }
        }
        throw new UsageError(`Operation "${opId}" not found in live OpenAPI spec.`);
      }

      if (!opId) {
        out(
          MANAGEMENT_OPERATIONS,
          formatTable(
            ['OPERATION ID', 'METHOD', 'PATH', 'AUTH', 'TAG', 'SUMMARY'],
            MANAGEMENT_OPERATIONS.map((op) => [
              op.id,
              op.method,
              `/api/v1${op.path}`,
              op.auth ? 'bearer' : 'public',
              op.tag,
              op.summary,
            ]),
          ),
        );
        return 0;
      }

      if (!Object.prototype.hasOwnProperty.call(MANAGEMENT_OPERATION_MAP, opId)) {
        throw new UsageError(`Unknown operation ID: "${opId}". Run "lrs schema" to list all operations.`);
      }
      const op = MANAGEMENT_OPERATION_MAP[opId as keyof typeof MANAGEMENT_OPERATION_MAP];
      io.stdout(JSON.stringify(op, null, 2));
      return 0;
    }

    if (cmd === 'mcp-config') {
      const target = sub ?? 'generic';
      if (!isMcpClientTarget(target)) {
        throw new UsageError(`Unknown mcp-config target "${target}". Expected one of: ${MCP_CLIENT_TARGETS.join(', ')}`);
      }
      const tokenForSnippet = getBoolFlag(flags, 'reveal-token') ? conn.token : '<GATEWAY_API_KEY>';
      io.stdout(buildMcpConfigSnippet(target, conn.url || 'http://localhost:3300', tokenForSnippet));
      return 0;
    }

    throw new UsageError(`Unknown command "${cmd}". Run "lrs --help" for usage.`);
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`Error: ${error.message}`);
      return 2;
    }
    if (error instanceof LrsApiError) {
      io.stderr(`API Error (HTTP ${error.status}): ${error.message}`);
      return 1;
    }
    io.stderr(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const isEntrypoint = (() => {
  const invoked = process.argv[1];
  if (!invoked) return false;
  try {
    // npm installs the bin as a symlink, so compare real paths rather than the symlink itself.
    return realpathSync(invoked) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isEntrypoint) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
