# @gojam26/lrs-cli

Official command-line interface for **LLM Relay Service (LRS)** — manage your multi-API AI gateway, virtual model aliases, sub API keys, spending quotas, failover policies, request logs, and Remote MCP configs directly from your terminal or AI agent.

- Zero runtime dependencies (runs on Node.js >= 18 or Bun)
- Built from the exact same Single Source of Truth schema (`src/management-schema.ts`) as the server's OpenAPI 3.1 spec and Remote MCP server

## Install

```bash
npm install -g @gojam26/lrs-cli
# or run without installing
npx @gojam26/lrs-cli status
```

## Quick Start

```bash
# Save your LRS instance credentials (stored with 0600 permissions at ~/.config/lrs/config.json)
lrs auth login --url http://localhost:3300 --token <GATEWAY_API_KEY>

# Inspect instance overview and discovery endpoints
lrs status

# Manage providers, aliases, keys, logs, and stats
lrs providers list
lrs providers test my-openai
lrs aliases list
lrs keys create --name cherry-studio --quota 10
lrs stats --range 24h
lrs logs list --limit 20 --status error

# Output ready-to-paste Remote MCP config
lrs mcp-config cursor
lrs mcp-config claude-code
lrs mcp-config codex
lrs mcp-config cherry-studio

# Inspect the single-source schema or live discovery docs
lrs schema
lrs openapi
lrs llms

# Call any /api/v1/* endpoint directly
lrs api GET /providers --json
```

## Environment Variables

- `LRS_URL` — override base URL
- `LRS_API_KEY` (or `GATEWAY_API_KEY`) — override bearer token
- `LRS_PROFILE` — select a saved profile
- `LRS_CONFIG_PATH` — override config file path

## License

MITNC-1.0 (see `LICENSE`).
