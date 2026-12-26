import { afterEach, describe, expect, it } from 'bun:test';
import {
  BYTES_PER_GB,
  BYTES_PER_MB,
  CODE_DEFAULT_REQUEST_DETAIL_STORAGE,
  clearRequestDetailStorageSettingsCache,
  getRequestDetailStorageDefaults,
  getRequestDetailStorageSettings,
  normalizeRequestDetailStorageSettings,
  updateRequestDetailStorageSettings,
} from '../src/gateway-request-detail-storage';
import {
  getConsoleRequest,
  getRequestDetailStorageUsage,
  pruneOldRequestDetails,
  saveConsoleRequest,
  saveConsoleResponse,
} from '../src/console-store';
import { createDbClient } from '../src/db/client';
import { consoleRequests } from '../src/db/schema';
import { inArray } from 'drizzle-orm';

describe('request detail storage settings', () => {
  afterEach(() => {
    delete process.env.REQUEST_DETAIL_MAX_BYTES;
    delete process.env.REQUEST_DETAIL_MAX_GB;
    clearRequestDetailStorageSettingsCache();
  });

  it('defaults to 10 GiB and reads env var overrides', () => {
    expect(CODE_DEFAULT_REQUEST_DETAIL_STORAGE.maxDetailBytes).toBe(10 * BYTES_PER_GB);
    expect(getRequestDetailStorageDefaults().maxDetailBytes).toBe(10 * BYTES_PER_GB);

    process.env.REQUEST_DETAIL_MAX_GB = '20';
    expect(getRequestDetailStorageDefaults().maxDetailBytes).toBe(20 * BYTES_PER_GB);

    process.env.REQUEST_DETAIL_MAX_BYTES = String(512 * BYTES_PER_MB);
    expect(getRequestDetailStorageDefaults().maxDetailBytes).toBe(512 * BYTES_PER_MB);
  });

  it('validates ranges and allows 0 (unlimited)', () => {
    expect(normalizeRequestDetailStorageSettings({ maxDetailBytes: 0 }).maxDetailBytes).toBe(0);
    expect(
      normalizeRequestDetailStorageSettings({ maxDetailBytes: 100 * BYTES_PER_MB }).maxDetailBytes,
    ).toBe(100 * BYTES_PER_MB);
    expect(
      normalizeRequestDetailStorageSettings({ maxDetailBytes: 1024 * BYTES_PER_GB }).maxDetailBytes,
    ).toBe(1024 * BYTES_PER_GB);

    expect(() =>
      normalizeRequestDetailStorageSettings({ maxDetailBytes: 1024 }),
    ).toThrow('maxDetailBytes');
    expect(() =>
      normalizeRequestDetailStorageSettings({ maxDetailBytes: -1 }),
    ).toThrow('maxDetailBytes');
    expect(() =>
      normalizeRequestDetailStorageSettings({ maxDetailBytes: 1025 * BYTES_PER_GB }),
    ).toThrow('maxDetailBytes');
    expect(() =>
      normalizeRequestDetailStorageSettings({ maxDetailBytes: Number.NaN }),
    ).toThrow('maxDetailBytes');
  });

  it('persists and retrieves maxDetailBytes via gateway_settings', async () => {
    const saved = await updateRequestDetailStorageSettings({ maxDetailBytes: 5 * BYTES_PER_GB });
    expect(saved.maxDetailBytes).toBe(5 * BYTES_PER_GB);

    clearRequestDetailStorageSettingsCache();
    const loaded = await getRequestDetailStorageSettings();
    expect(loaded.maxDetailBytes).toBe(5 * BYTES_PER_GB);

    await updateRequestDetailStorageSettings({ maxDetailBytes: 10 * BYTES_PER_GB });
  });

  it('prunes oldest request details while keeping rows and token stats intact', async () => {
    const db = createDbClient();
    const ids = ['detail-prune-test-1', 'detail-prune-test-2', 'detail-prune-test-3'];
    const baseTime = Date.now() - 10_000;
    const bigText = 'x'.repeat(2000);

    try {
      for (let i = 0; i < ids.length; i += 1) {
        const requestId = ids[i]!;
        await saveConsoleRequest({
          request_id: requestId,
          created_at: baseTime + i * 1000,
          route_prefix: 'test-channel',
          upstream_type: 'openai',
          method: 'POST',
          path: '/v1/chat/completions',
          target_url: 'https://example.com/v1/chat/completions',
          request_model: 'gpt-4o-mini',
          original_payload: JSON.stringify({ text: bigText, idx: i }),
          original_payload_truncated: false,
          original_summary: null,
          forwarded_payload: JSON.stringify({ text: bigText, idx: i }),
          forwarded_payload_truncated: false,
          forwarded_summary: null,
          original_headers: { 'content-type': 'application/json' },
          forward_headers: {
            authorization: '[redacted]',
            user_agent: 'test',
            x_app: '',
            anthropic_beta: '',
            anthropic_version: '',
            anthropic_dangerous_direct_browser_access: '',
            x_stainless_arch: '',
            x_stainless_lang: '',
            x_stainless_package_version: '',
          },
          failover_from: null,
          failover_chain: [],
          original_route_prefix: null,
          original_request_model: null,
          failover_reason: null,
        });
        await saveConsoleResponse({
          request_id: requestId,
          response_status: 200,
          response_status_text: 'OK',
          response_headers: { 'content-type': 'application/json' },
          response_payload: JSON.stringify({ reply: bigText, idx: i }),
          response_payload_truncated: false,
          response_usage: {
            model: 'gpt-4o-mini',
            stop_reason: 'stop',
            input_tokens: 100 + i,
            output_tokens: 50 + i,
            total_tokens: 150 + i * 2,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            cached_input_tokens: 0,
            reasoning_output_tokens: 0,
            ephemeral_5m_input_tokens: 0,
            ephemeral_1h_input_tokens: 0,
          },
        });
      }

      const before = await getRequestDetailStorageUsage();
      expect(before.rowsWithDetails).toBeGreaterThanOrEqual(3);

      // Keep roughly 1 newest request's details.
      const oneRowDetail = await getConsoleRequest(ids[2]!);
      expect(oneRowDetail?.record.original_payload).toBeTruthy();
      const keepBudget =
        (oneRowDetail!.record.original_payload?.length ?? 0)
        + (oneRowDetail!.record.forwarded_payload?.length ?? 0)
        + (oneRowDetail!.record.response_payload?.length ?? 0)
        + 500;

      const pruned = await pruneOldRequestDetails({ maxBytesOverride: keepBudget, drainAll: true, batchSize: 2 });
      expect(pruned.prunedRows).toBeGreaterThanOrEqual(2);
      expect(pruned.freedBytes).toBeGreaterThan(0);

      // Oldest row details cleared, stats preserved.
      const oldest = await getConsoleRequest(ids[0]!);
      expect(oldest).not.toBeNull();
      expect(oldest!.record.original_payload).toBeNull();
      expect(oldest!.record.forwarded_payload).toBeNull();
      expect(oldest!.record.response_payload).toBeNull();
      expect(oldest!.record.original_headers).toBeNull();
      expect(oldest!.record.forward_headers).toBeNull();
      expect(oldest!.record.response_headers).toBeNull();
      expect(oldest!.record.response_status).toBe(200);
      expect(oldest!.record.response_usage.input_tokens).toBe(100);
      expect(oldest!.record.response_usage.output_tokens).toBe(50);

      // Newest row details preserved.
      const newest = await getConsoleRequest(ids[2]!);
      expect(newest).not.toBeNull();
      expect(newest!.record.original_payload).toBeTruthy();
      expect(newest!.record.response_payload).toBeTruthy();
    } finally {
      await db.delete(consoleRequests).where(inArray(consoleRequests.requestId, ids));
    }
  }, 20_000);
});
