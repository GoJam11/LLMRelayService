---
name: llmrelayservice-openapi
description: Use when Codex needs to inspect or manage a running LLMRelayService instance via its OpenAPI 3.1 discovery endpoints (`/openapi.json`, `/llms.txt`), Remote MCP (`/mcp`), `@gojam26/lrs-cli`, or `/api/v1/*` management API — including providers, models, aliases, managed API keys, quotas, failover/timeout settings, request logs, and stats.
---

# LLMRelayService Agent & OpenAPI Guide

LRS uses a **Single Source of Truth** (`src/management-schema.ts`) to drive `/openapi.json`, `/llms.txt`, `/api/v1/*`, Remote MCP (`/mcp`), and `@gojam26/lrs-cli`. Always discover live schemas from the running server instead of relying on memorized payloads.

## Preferred Access Order

1. **Remote MCP (`/mcp`)** if already configured in the agent host (stateless Streamable HTTP, `Authorization: Bearer <GATEWAY_API_KEY>` or `x-api-key`). Note that `get_provider` redacts `auth.value` by default on MCP.
2. **CLI (`@gojam26/lrs-cli`, command `lrs`)**:
   - `lrs auth login --url <BASE_URL> --token <GATEWAY_API_KEY>`
   - `lrs status`, `lrs providers list`, `lrs aliases list`, `lrs stats --range 24h`, `lrs logs list --limit 10`
   - `lrs schema [operationId] [--live]` to inspect exact request/response schemas
   - Always pass `--json` when parsing programmatically.
3. **Live OpenAPI / `llms.txt` discovery** (no auth required):
   - `GET <BASE_URL>/llms.txt` — quick overview and routing guide
   - `GET <BASE_URL>/openapi.json` (alias `/api/v1/openapi.json`) — full OpenAPI 3.1.0 specification
4. **Direct HTTP `/api/v1/*`** with `Authorization: Bearer <GATEWAY_API_KEY>` (except `GET /api/v1/health`).
5. **Fallback helper script** (if `lrs` CLI is not installed):
   ```bash
   python .agents/skills/llmrelayservice-openapi/scripts/lrs_openapi.py request GET /providers
   ```

## Workflow

1. Check instance overview with `get_system_info` (`GET /api/v1/system` or `lrs status`).
2. Read current state before mutating (`list_providers`, `list_aliases`, `list_api_keys`).
3. Prefer disabling (`toggle_provider` / `toggle_alias` with `enabled: false`) over deleting when reversible or ambiguous.
4. After creating or updating a provider, run `test_provider` (`POST /api/v1/providers/:channelName/test`) to verify connectivity.
5. When reading request logs via `get_request`, pass `maxPayloadChars` (e.g. `2000`–`4000`) to avoid dumping huge bodies.

## Safety Rules

- Never print, commit, summarize, or paste `GATEWAY_API_KEY` or upstream provider secrets.
- Managed sub-keys (`ak-...`) only work on gateway forwarding routes (`/v1/*`, `/openai/*`, `/anthropic/*`, `/providers/:channel/*`); management routes require `GATEWAY_API_KEY`.
- If a mutation fails, report the HTTP status and error message only without echoing secret request bodies.
- Do not use web-console cookie endpoints (`/__console/*`) when OpenAPI, MCP, or CLI can perform the task.
