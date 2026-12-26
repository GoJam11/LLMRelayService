import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { deleteProvider, resetProviderConfigCache } from '../src/config';
import { deleteManagedApiKey, listManagedApiKeys } from '../src/api-keys';
import { deleteModelAlias, listModelAliases } from '../src/console-model-alias-store';
import { registerOpenApiRoutes } from '../src/openapi-routes';
import { registerMcpRoutes } from '../src/mcp-routes';
import { runCli } from '../packages/cli/src/index';
import { resolveConnection } from '../packages/cli/src/config';
import { MANAGEMENT_OPERATIONS } from '../src/management-schema';

const TOKEN = 'test-cli-suite-token';
const BASE_URL = 'http://lrs.local';
const TEST_CHANNEL = 'cli-test-channel';
const TEST_ALIAS = 'cli-test-alias';
const TEST_KEY_NAME = 'cli-test-key';

const app = new Hono();
registerOpenApiRoutes(app);
registerMcpRoutes(app);

const inProcessFetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const req = input instanceof Request ? input : new Request(String(input), init);
  return Promise.resolve(app.fetch(req));
};

let tempDir: string;
let configPath: string;
let previousGatewayKey: string | undefined;

async function execCli(args: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(args, {
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
    fetchImpl: inProcessFetch as typeof fetch,
    configPath,
  });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'lrs-cli-test-'));
  configPath = join(tempDir, 'config.json');
  previousGatewayKey = process.env.GATEWAY_API_KEY;
  process.env.GATEWAY_API_KEY = TOKEN;
});

afterEach(async () => {
  try {
    await deleteProvider(TEST_CHANNEL);
  } catch {
    // ignore
  }
  try {
    for (const a of (await listModelAliases()).filter((x) => x.alias === TEST_ALIAS)) {
      await deleteModelAlias(a.id);
    }
  } catch {
    // ignore
  }
  try {
    for (const k of (await listManagedApiKeys()).filter((x) => x.name === TEST_KEY_NAME)) {
      await deleteManagedApiKey(k.id);
    }
  } catch {
    // ignore
  }
  resetProviderConfigCache();
  if (previousGatewayKey === undefined) {
    delete process.env.GATEWAY_API_KEY;
  } else {
    process.env.GATEWAY_API_KEY = previousGatewayKey;
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe('lrs-cli config and commands', () => {
  it('saves profiles with 0600 permissions and supports switching and env overrides', async () => {
    const login1 = await execCli(['auth', 'login', '--url', BASE_URL, '--token', TOKEN]);
    expect(login1.code).toBe(0);
    const mode = statSync(configPath).mode & 0o777;
    expect(mode).toBe(0o600);

    const login2 = await execCli(['auth', 'login', '--profile', 'work', '--url', 'https://work.example.com/', '--token', 'sk-work-123456']);
    expect(login2.code).toBe(0);

    const profiles = await execCli(['auth', 'profiles', '--json']);
    expect(profiles.code).toBe(0);
    const profilesJson = JSON.parse(profiles.stdout);
    expect(profilesJson.defaultProfile).toBe('work');
    expect(profilesJson.profiles.find((p: any) => p.name === 'work').url).toBe('https://work.example.com');
    expect(profilesJson.profiles.find((p: any) => p.name === 'work').token).not.toContain('sk-work-123456');

    const switched = await execCli(['auth', 'use', 'default']);
    expect(switched.code).toBe(0);
    expect(resolveConnection({}, configPath).url).toBe(BASE_URL);

    process.env.LRS_URL = 'https://env.example.com';
    try {
      expect(resolveConnection({}, configPath).url).toBe('https://env.example.com');
      expect(resolveConnection({ url: 'https://flag.example.com' }, configPath).url).toBe('https://flag.example.com');
    } finally {
      delete process.env.LRS_URL;
    }

    const logout = await execCli(['auth', 'logout', 'work']);
    expect(logout.code).toBe(0);
  });

  it('operates providers, aliases, keys, settings, api, openapi, llms, schema, and mcp-config', async () => {
    await execCli(['auth', 'login', '--url', BASE_URL, '--token', TOKEN]);

    const health = await execCli(['health', '--json']);
    expect(health.code).toBe(0);
    expect(JSON.parse(health.stdout)).toEqual({ status: 'ok' });

    const status = await execCli(['status', '--json']);
    expect(status.code).toBe(0);
    expect(JSON.parse(status.stdout).data.status).toBe('ok');

    const addProvider = await execCli([
      'providers', 'add',
      '--name', TEST_CHANNEL,
      '--type', 'openai',
      '--base-url', 'https://example.com/v1',
      '--models', 'cli-model-a,cli-model-b',
      '--json',
    ]);
    expect(addProvider.code).toBe(0);
    expect(JSON.parse(addProvider.stdout).data.channelName).toBe(TEST_CHANNEL);

    const disableProvider = await execCli(['providers', 'disable', TEST_CHANNEL, '--json']);
    expect(disableProvider.code).toBe(0);
    expect(JSON.parse(disableProvider.stdout).data.enabled).toBe(false);

    const addAlias = await execCli([
      'aliases', 'add',
      '--alias', TEST_ALIAS,
      '--provider', TEST_CHANNEL,
      '--model', 'cli-model-a',
      '--json',
    ]);
    expect(addAlias.code).toBe(0);
    const aliasId = JSON.parse(addAlias.stdout).data.id;

    const rmAlias = await execCli(['aliases', 'rm', String(aliasId), '--json']);
    expect(rmAlias.code).toBe(0);

    const createKey = await execCli(['keys', 'create', '--name', TEST_KEY_NAME, '--quota', '12.5', '--json']);
    expect(createKey.code).toBe(0);
    const keyId = JSON.parse(createKey.stdout).data.record.id;

    const setModels = await execCli(['keys', 'set-models', keyId, '--models', 'cli-model-a', '--json']);
    expect(setModels.code).toBe(0);
    expect(JSON.parse(setModels.stdout).data.allowed_models).toEqual(['cli-model-a']);

    const setQuota = await execCli(['keys', 'set-quota', keyId, '--quota', 'null', '--json']);
    expect(setQuota.code).toBe(0);
    expect(JSON.parse(setQuota.stdout).data.cost_quota).toBeNull();

    const rmKey = await execCli(['keys', 'rm', keyId, '--json']);
    expect(rmKey.code).toBe(0);

    const timeouts = await execCli(['settings', 'timeouts', '--json']);
    expect(timeouts.code).toBe(0);
    expect(JSON.parse(timeouts.stdout).data.defaultFirstByteTimeoutMs).toBeGreaterThan(0);

    const rawApi = await execCli(['api', 'GET', '/providers', '--json']);
    expect(rawApi.code).toBe(0);
    expect(JSON.parse(rawApi.stdout).data.some((p: any) => p.channelName === TEST_CHANNEL)).toBe(true);

    const openapi = await execCli(['openapi']);
    expect(openapi.code).toBe(0);
    expect(JSON.parse(openapi.stdout).openapi).toBe('3.1.0');

    const llms = await execCli(['llms']);
    expect(llms.code).toBe(0);
    expect(llms.stdout).toContain('LLM Relay Service');

    const schemaList = await execCli(['schema', '--json']);
    expect(schemaList.code).toBe(0);
    expect(JSON.parse(schemaList.stdout).length).toBe(MANAGEMENT_OPERATIONS.length);

    const schemaOne = await execCli(['schema', 'create_provider']);
    expect(schemaOne.code).toBe(0);
    expect(JSON.parse(schemaOne.stdout).path).toBe('/providers');

    const mcpCursor = await execCli(['mcp-config', 'cursor']);
    expect(mcpCursor.code).toBe(0);
    expect(JSON.parse(mcpCursor.stdout).mcpServers.lrs.url).toBe(`${BASE_URL}/mcp`);

    const mcpClaude = await execCli(['mcp-config', 'claude-code']);
    expect(mcpClaude.code).toBe(0);
    expect(mcpClaude.stdout).toContain(`claude mcp add --transport http lrs "${BASE_URL}/mcp"`);
  });

  it('runs the built Node bundle cleanly', () => {
    const help = Bun.spawnSync(['node', 'packages/cli/dist/index.js', '--help']);
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain('lrs — Official CLI for LLM Relay Service');

    const mcp = Bun.spawnSync(['node', 'packages/cli/dist/index.js', 'mcp-config', 'cursor']);
    expect(mcp.exitCode).toBe(0);
    expect(JSON.parse(mcp.stdout.toString()).mcpServers.lrs.url).toContain('/mcp');
  });
});
