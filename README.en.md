# LRS — LLM Relay Service

> **Personal Multi-API AI Hub + Self-Healing Gateway + Cost Ledger + Agent-Native Management Plane**

[简体中文](README.md) | **English**

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/runtime-Bun-black)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/language-TypeScript-blue)](https://www.typescriptlang.org)
[![Docker Image](https://img.shields.io/badge/ghcr.io-gojam11%2Fllmrelayservice-blue?logo=docker)](https://github.com/GoJam11/LLMRelayService/pkgs/container/llmrelayservice)

---

If you juggle **OpenAI, Claude, Gemini, DeepSeek, third-party relays, free-tier APIs, or local models** across **Cherry Studio, Chatbox, Immersive Translate, Raycast, Cursor, Claude Code, Codex**, and multiple devices — **LRS pulls everything under one roof**.

Enter each upstream API key once inside LRS, then point all your apps and devices at your single gateway URL. LRS handles **automatic backup failover, friendly model aliases, accurate CNY/USD cost tracking with Prompt Cache pricing, and per-app spending caps**. Better yet, it ships with an **Agent-Native control plane** — **npm CLI (`@gojam26/lrs-cli`), Remote MCP (`/mcp`), OpenAPI 3.1 (`/openapi.json`), and `/llms.txt`** — all generated from **one single schema source of truth**.

![LRS Monitoring Dashboard](docs/screenshots/lrs-monitor.png)

> 💡 **Why LRS instead of heavy multi-tenant relay platforms?**  
> Systems like One-API / NewAPI are built for commercial reselling: user signups, recharge vouchers, billing groups, and heavy infrastructure.  
> **LRS is purpose-built for personal multi-API management**:
> - **Zero Ops**: Native SQLite single-file database; starts in 5 seconds with Docker (PostgreSQL also supported for scale).
> - **Peace of Mind on Spend**: Issue separate sub-keys per app, device, or friend with **model allowlists and hard USD spending caps**.
> - **Always On**: Automatic retries and silent failover to backup channels or models whenever an upstream returns 429, 5xx, or times out.
> - **Agent-Native SSOT**: Web Console, CLI (`@gojam26/lrs-cli`), Remote MCP (`/mcp`), OpenAPI 3.1 (`/openapi.json`), and `/llms.txt` all derive from `src/management-schema.ts` — zero schema drift.

---

## Table of Contents

- [Problems It Solves](#problems-it-solves)
- [Quick Start (5 Seconds)](#quick-start-5-seconds)
- [Client Integration Guide (Everyday & Coding Tools)](#client-integration-guide-everyday--coding-tools)
- [Core Capabilities](#core-capabilities)
- [Agent-Native Management: CLI, Remote MCP & OpenAPI](#agent-native-management-cli-remote-mcp--openapi)
- [Web Console](#web-console)
- [Environment Variables & Deployment](#environment-variables--deployment)
- [License](#license)

---

## Problems It Solves

| Everyday Multi-API Pain Point | How LRS Solves It |
| :--- | :--- |
| **API keys scattered everywhere** across phone, laptop, translators, chat apps, and IDEs | Store real upstream keys once in LRS; point every tool at your gateway URL with its own sub-key |
| **Unstable relays or free quotas** failing mid-conversation with 429 or 502 errors | **Automatic self-healing failover**: retries and falls back seamlessly to backup channels or models |
| **Long, inconsistent model IDs** across providers | **Virtual model aliases**: expose clean names like `fast`, `writing`, `translate`, or `code` backed by ordered target chains |
| **Opaque AI spending** across apps, models, and cached prompts | **CNY/USD cost ledger**: one-click currency switch in the navbar, accurate Anthropic 5m/1h cache write/read accounting |
| **Sharing keys without fear of runaway bills** | **Per-key allowlists & hard USD quotas**: returns HTTP 429 immediately when a budget is hit |
| **Managing via scripts or AI assistants** without clicking through a browser | **CLI (`@gojam26/lrs-cli`) + Remote MCP (`/mcp`) + OpenAPI 3.1 (`/openapi.json`) + `/llms.txt`** |
| **Protocol quirks in coding agents** (Codex Responses API, Claude Code proxy cloaking) | Built-in **Responses ↔ Chat Completions translation** and **Claude Code compat mode** |

---

## Quick Start (5 Seconds)

### Option 1: Docker Compose (Recommended, SQLite)

Create `docker-compose.yml`:

```yaml
services:
  lrs:
    image: ghcr.io/gojam11/llmrelayservice:main
    container_name: lrs
    restart: unless-stopped
    ports:
      - "3300:3300"
    environment:
      - GATEWAY_API_KEY=sk-lrs-your-secret-password-here
      - DATABASE_URL=sqlite:///data/llm-relay.db
    volumes:
      - lrs_data:/data

volumes:
  lrs_data:
```

Run it:

```bash
docker compose up -d
```

Open `http://localhost:3300`, sign in with `GATEWAY_API_KEY`, and add your first upstream provider using the built-in presets (OpenAI, Anthropic, DeepSeek, Volcengine Ark, etc.).

### Option 2: Run from Source (Bun)

```bash
git clone https://github.com/GoJam11/LLMRelayService.git
cd LLMRelayService
bun install
cp .env.example .env   # set GATEWAY_API_KEY and DATABASE_URL
bun run db:migrate
bun run dev
```

### Send a Test Request

```bash
curl http://localhost:3300/v1/chat/completions \
  -H "Authorization: Bearer $GATEWAY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o-mini",
    "messages": [{ "role": "user", "content": "ping" }]
  }'
```

---

## Client Integration Guide (Everyday & Coding Tools)

Assuming your gateway runs at `http://localhost:3300` (replace with your domain in production).  
We recommend creating a dedicated **sub-key (`ak-...`)** per app under **Keys** so you can track costs, allowlists, and spending caps independently.

### Everyday AI Apps & Productivity Tools

#### 1. Cherry Studio / Chatbox / LobeChat / Open WebUI
Choose **OpenAI Compatible**:
- **Base URL**: `http://localhost:3300/v1` (or `http://localhost:3300` if the app appends `/v1`)
- **API Key**: your managed sub-key (`ak-...`)
- **Model**: fetch the model list or enter a virtual alias like `fast`

#### 2. Immersive Translate / Bob / Raycast
Configure a custom OpenAI-compatible provider:
- **Base URL**: `http://localhost:3300/v1`
- **API Key**: a sub-key restricted to cheap models/aliases with a monthly USD quota (e.g. `$3`)
- **Model**: `fast` (backed by multiple cheap/free fallback channels)

### Coding & Agent Tools

#### 3. Cursor / Windsurf
- **OpenAI Base URL**: `http://localhost:3300/v1`
- **API Key**: sub-key or `GATEWAY_API_KEY`
- **Model**: real model name or alias

#### 4. Claude Code CLI
```bash
export ANTHROPIC_BASE_URL="http://localhost:3300"
export ANTHROPIC_API_KEY="your-lrs-key"
claude
```
> 💡 When routing through third-party Claude Code OAuth proxies (e.g. cliproxyapi), enable `claudeCodeCompat: true` on the Anthropic channel to preserve custom system prompts.

#### 5. Codex CLI / Codex App (Responses API)
For upstreams that only support Chat Completions, set `responsesMode: chat_compat` on the channel:
- **API Base URL**: `http://localhost:3300`
- **API Key**: your gateway key
- Requests to `/v1/responses` are translated bidirectionally to `/v1/chat/completions`.

#### 6. Python / OpenAI SDK
```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:3300/v1", api_key="your-lrs-key")
resp = client.chat.completions.create(
    model="fast",
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)
```

---

## Core Capabilities

### 1. Multi-Tier Routing & Self-Healing Failover

```mermaid
flowchart TD
    A[Client Request] --> B{Addressing Mode}
    B -->|Explicit /providers/:channel/*| C[Direct Channel]
    B -->|Type Forced /openai/* or /anthropic/*| D[Lock Protocol]
    B -->|Standard /v1/*| E{Is Model an Alias?}
    D --> E
    E -->|Yes| F[Resolve Ordered Alias Targets: Provider + Model]
    E -->|No| G[Match Providers by Priority]
    F --> H[Call Upstream]
    G --> H
    C --> H
    H --> I{Succeeded?}
    I -->|200 OK| J[Log Full Payload / Price & Return]
    I -->|Timeout / 429 / 5xx / Network Error| K{Matches Failover Policy?}
    K -->|Yes| L[In-channel Retry → Next Alias Target / same_model / Custom Chain]
    L --> H
    K -->|No or Exhausted| P[Return Error + Full failover_chain Trace]
```

- **Three Addressing Modes**: `/v1/*` auto-routing, `/openai/*` & `/anthropic/*` protocol-forced routing, `/providers/{channel}/*` explicit routing.
- **Routing Visibility**: `direct` joins auto-routing; `explicit_only` stays hidden except via explicit channel prefix or alias target.
- **First-Class Aliases**: ordered multi-target fallback chains, independent allowlists, and optional real-model masking (`returnRealModel`).
- **Customizable Failover Policy**: configurable retries, triggers (timeout / network error / 408 / 429 / 5xx), same-model switching, and cross-model fallback chains.

### 2. Cost Transparency & Safety Rails
- **CNY / USD Currency Toggle**: instant switch in the top navbar with a cost-first usage view.
- **High-Precision Prompt Cache Accounting**: separates Anthropic 5m/1h cache writes and reads, with automatic models.dev pricing and manual per-model overrides.
- **Sub-Key Allowlists & Hard Quotas**: safe sharing per app/device/friend with automatic HTTP 429 cutoffs.
- **Full-Text Audit Logs & Live Mode**: 3-second polling live view, redacted request/forwarded/response payloads, and transparent cost formula breakdowns.

### 3. Single-Source-of-Truth (SSOT) Agent-Native Architecture
All 33 management API contracts live in one dependency-free module (`src/management-schema.ts`), automatically driving:
- **OpenAPI 3.1.0 Spec** (`/openapi.json`, `/api/v1/openapi.json`)
- **AI Discovery Guide** (`/llms.txt`, `/api/v1/llms.txt`)
- **HTTP Management Routes** (`/api/v1/*`, compile-time exhaustive handler check)
- **Remote MCP Tools** (`/mcp`, Streamable HTTP)
- **Console Agent & API Hub** (fetches `/api/v1/openapi.json` live — zero hardcoded endpoint lists)
- **Official npm CLI** (`packages/cli` → `@gojam26/lrs-cli`, sharing the exact same schema)

---

## Agent-Native Management: CLI, Remote MCP & OpenAPI

Let scripts, terminal workflows, and AI agents inspect and configure LRS directly — no browser automation required.

### 1. Official CLI (`@gojam26/lrs-cli`)

Source lives in `packages/cli/` with zero runtime dependencies (Node.js ≥ 18 or Bun):

```bash
npm install -g @gojam26/lrs-cli

# Save credentials (0600 permissions, multi-profile support)
lrs auth login --url http://localhost:3300 --token <GATEWAY_API_KEY>

# Common commands
lrs status
lrs providers list
lrs providers test my-openai
lrs aliases list
lrs keys create --name chatbox --quota 5
lrs stats --range 24h
lrs logs list --status error --limit 10
lrs logs get <requestId> --max-payload-chars 2000

# Generate ready-to-paste Remote MCP configs
lrs mcp-config claude-code
lrs mcp-config cursor
lrs mcp-config codex
lrs mcp-config cherry-studio

# Inspect the single-source schema or call any endpoint directly
lrs schema
lrs openapi
lrs llms
lrs api GET /providers --json
```

> Pass `--json` on any command for clean machine-readable output.

### 2. Remote MCP (`/mcp`)

LRS includes a stateless **Streamable HTTP** Remote MCP server (`2025-06-18` / `2025-03-26` / `2024-11-05`) authenticated via `Authorization: Bearer <GATEWAY_API_KEY>` or `x-api-key`:
- Exposes all 33 management operations as MCP tools with `readOnlyHint` / `destructiveHint` / `idempotentHint` annotations (`get_provider` redacts secrets by default)
- Read-only resources: `lrs://system`, `lrs://providers`, `lrs://aliases`, `lrs://openapi`
- Operator prompts: `diagnose_errors`, `add_and_verify_provider`, `cost_and_quota_audit`

**Claude Code CLI:**
```bash
claude mcp add --transport http lrs "http://localhost:3300/mcp" \
  --header "Authorization: Bearer <GATEWAY_API_KEY>"
```

**Cursor / Generic MCP JSON:**
```json
{
  "mcpServers": {
    "lrs": {
      "url": "http://localhost:3300/mcp",
      "headers": {
        "Authorization": "Bearer <GATEWAY_API_KEY>"
      }
    }
  }
}
```

**Codex (`~/.codex/config.toml`):**
```toml
[mcp_servers.lrs]
url = "http://localhost:3300/mcp"
http_headers = { Authorization = "Bearer <GATEWAY_API_KEY>" }
```

### 3. OpenAPI 3.1 & `llms.txt` Discovery

Both discovery endpoints are **public (no auth required)** so AI agents can understand the instance immediately:

- `GET /openapi.json` (alias: `GET /api/v1/openapi.json`): OpenAPI 3.1.0 spec with `x-lrs-discovery`
- `GET /llms.txt` (alias: `GET /api/v1/llms.txt`): Markdown site guide for AI agents

Management endpoints require `Authorization: Bearer $GATEWAY_API_KEY` (except `GET /api/v1/health`):
- `GET /api/v1/system` — version, counts, and discovery URLs
- `GET/POST/PATCH/DELETE /api/v1/providers`, `PATCH /providers/:channelName/enabled`, `POST /providers/:channelName/test`, `GET /providers/:channelName/upstream-models`, `POST /upstream-models-preview`
- `GET /api/v1/models`, `PATCH /api/v1/models/:channelName/:modelId/metadata`
- `GET/POST/PATCH/DELETE /api/v1/aliases`, `PATCH /aliases/:id/enabled`
- `GET/POST/PATCH/DELETE /api/v1/keys`, `PATCH /keys/:id/allowed-models`, `PATCH /keys/:id/quota`
- `GET/PATCH /api/v1/settings/timeouts`, `GET/PATCH /api/v1/settings/failover`
- `GET /api/v1/requests`, `GET /api/v1/requests/:requestId`, `GET /api/v1/stats`, `GET /api/v1/filters`

---

## Web Console

Open `http://localhost:3300` for the web console, including the live **Agent & API** hub in the top bar (synced directly from `/api/v1/openapi.json`):

| Routing Overview & Failover | Model Catalog & Custom Pricing | Request Audit & Payload Inspection |
|:---:|:---:|:---:|
| ![Routing Rules](docs/screenshots/lrs-routing.png) | ![Model Catalog](docs/screenshots/lrs-models.png) | ![Request Logs](docs/screenshots/lrs-logs.png) |

---

## Environment Variables & Deployment

| Variable | Required | Default | Description |
| :--- | :---: | :---: | :--- |
| `GATEWAY_API_KEY` | ✅ | - | Master admin key (console login, `/api/v1/*`, `/mcp`, and gateway calls) |
| `DATABASE_URL` | ✅ | - | SQLite: `sqlite:///data/llm-relay.db`; PostgreSQL: `postgresql://...` |
| `PORT` | - | `3300` | HTTP server port |
| `UPSTREAM_DEFAULT_FIRST_BYTE_TIMEOUT_MS` | - | `300000` | Non-streaming first-byte timeout (ms) |
| `UPSTREAM_STREAM_FIRST_BYTE_TIMEOUT_MS` | - | `300000` | Streaming first-byte timeout (ms) |
| `UPSTREAM_RESPONSE_IDLE_TIMEOUT_MS` | - | `300000` | Streaming response body idle timeout (ms); `0` disables |
| `DEBUG_DB_MAX_RECORDS` | - | `50000` | Max request logs kept before rolling cleanup |

Single-container SQLite:
```bash
docker run -d \
  --name lrs \
  -p 3300:3300 \
  -e GATEWAY_API_KEY=your-secure-key \
  -e DATABASE_URL=sqlite:///data/llm-relay.db \
  -v lrs_data:/data \
  ghcr.io/gojam11/llmrelayservice:main
```

External PostgreSQL:
```bash
docker run -d \
  --name lrs \
  -p 3300:3300 \
  -e GATEWAY_API_KEY=your-secure-key \
  -e DATABASE_URL=postgresql://user:password@host:5432/lrs_db \
  ghcr.io/gojam11/llmrelayservice:main
```

---

## License

Released under [MITNC-1.0](LICENSE) (MIT + No Claude). Issues and pull requests are welcome!  
Community discussion: [linux.do Thread](https://linux.do/t/topic/2056392)

## Star History

<picture>
  <source media="(prefers-color-scheme: dark)"
    srcset="https://api.star-history.com/svg?repos=GoJam11/LLMRelayService&type=Date&theme=dark" />
  <source media="(prefers-color-scheme: light)"
    srcset="https://api.star-history.com/svg?repos=GoJam11/LLMRelayService&type=Date" />
  <img alt="Star History Chart"
    src="https://api.star-history.com/svg?repos=GoJam11/LLMRelayService&type=Date" />
</picture>
