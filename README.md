# LRS — LLM Relay Service

> 为**个人用户**打造的 **多平台 AI API 统一管家 + 自动容灾网关 + 可观测账本 + Agent 化管理中枢**

**简体中文** | [English](README.en.md)

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/runtime-Bun-black)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/language-TypeScript-blue)](https://www.typescriptlang.org)
[![Docker Image](https://img.shields.io/badge/ghcr.io-gojam11%2Fllmrelayservice-blue?logo=docker)](https://github.com/GoJam11/LLMRelayService/pkgs/container/llmrelayservice)

---

如果你同时拥有 **OpenAI、Claude、Gemini、DeepSeek、各种中转站、免费额度/公益站或本地模型**，并在 **Cherry Studio、Chatbox、沉浸式翻译、Raycast、Cursor、Claude Code、Codex** 等十几个工具里到处粘贴 API Key —— **LRS 就是帮你把它们收拢在一起的轻量个人网关**。

你只需要把所有真实上游 Key 填进 LRS 一次，所有设备和应用统一连接你的 LRS 地址。它会自动帮你**切换备用渠道、按别名路由模型、核算 CNY/USD 账单与 Prompt Cache 费用、防止失控额度刷爆余额**；同时原生支持 **npm CLI (`@gojam26/lrs-cli`)、Remote MCP (`/mcp`) 和自描述 OpenAPI 3.1 (`/openapi.json` / `/llms.txt`)**，让 AI 也能直接帮你管好它。

![LRS 监控仪表盘](docs/screenshots/lrs-monitor.png)

> 💡 **为什么是 LRS，而不是重型商业中继？**  
> 像 One-API / NewAPI 这类系统面向的是「多用户充值分发」：注册邀请、卡密充值、用户组倍率、重型数据库依赖。  
> **LRS 专为「你自己和亲友/小团队」的日常多 API 管理而设计**：
> - **零运维负担**：原生 SQLite 单文件数据库，一条 Docker 命令 5 秒跑起（高并发也可无缝接 PostgreSQL）；
> - **真正省心省钱**：分设备/应用发子 Key，支持**模型白名单 + 美元费用硬额度**，再也不怕某个插件或 Agent 死循环刷爆账单；
> - **稳如磐石**：一个渠道限流（429）、超时或报错，后台自动无缝切到备用渠道或备用模型，聊天与工作不中断；
> - **Agent-Native 架构**：Web 控制台、CLI (`@gojam26/lrs-cli`)、Remote MCP (`/mcp`)、OpenAPI 3.1 (`/openapi.json`) 与 `/llms.txt` **全部由单一 Schema 源 (`src/management-schema.ts`) 自动驱动，零同步漂移**。

---

## 目录

- [它能帮你解决什么问题](#它能帮你解决什么问题)
- [快速开始（5 秒跑起来）](#快速开始5-秒跑起来)
- [客户端接入指南（日常工具 + 编程工具）](#客户端接入指南日常工具--编程工具)
- [核心能力一览](#核心能力一览)
- [Agent 化管理：CLI / Remote MCP / OpenAPI](#agent-化管理cli--remote-mcp--openapi)
- [Web 控制台](#web-控制台)
- [环境变量与部署](#环境变量与部署)
- [License](#license)

---

## 它能帮你解决什么问题

| 日常多 API 使用痛点 | LRS 的解法 |
| :--- | :--- |
| **Key 到处散落**：手机、电脑、翻译插件、聊天软件、编辑器里到处填真实 Key，换一家就要全改一遍 | 统一收拢到 LRS，各端只填你的 LRS 地址 + 子 Key；上游换渠道只需改一处 |
| **免费额度/中转站不稳定**：正聊着天或翻译着文档突然报 429 限流或 502 超时 | **自动容灾自愈**：超时/429/5xx 自动重试并无感降级到备用渠道或备用模型 |
| **模型名又长又乱**：不同平台模型 ID 各不相同，想给不同场景固定好用的模型 | **虚拟模型别名（Alias）**：对外暴露 `日常` / `写作` / `翻译` / `fast` / `code`，内部绑定多目标回退链 |
| **账单糊涂账**：不知道每天/每个软件/每个模型花了多少钱，Prompt Cache 算不清 | **CNY/USD 双币透明账本**：顶部一键切换美元/人民币，精准核算 Anthropic 5m/1h 缓存写入与读取成本 |
| **怕给朋友或插件用超额**：想把自己的 API 共享给亲友、iPad 或自动化脚本，又怕被刷爆 | **子 Key 白名单 + 硬预算封顶**：限制只能用指定模型/别名，超出设定美元额度立即 429 熔断 |
| **不想点网页配置**：想让终端脚本或 AI 助手直接帮忙加渠道、查报错、看账单 | **CLI + Remote MCP + OpenAPI 3.1**：有鉴权即可操作，AI 自己读 `/openapi.json` 或连 `/mcp`，无需浏览器自动化 |
| **编码工具协议不兼容**：Codex 依赖 Responses API，部分代理会丢弃 Claude Code 的 System Prompt | 内置 **Responses ↔ Chat Completions 双向互转** 与 **Claude Code 穿透模式** |

---

## 快速开始（5 秒跑起来）

### 方式一：Docker Compose（推荐，内置 SQLite）

新建 `docker-compose.yml`：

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

启动服务：

```bash
docker compose up -d
```

打开浏览器访问 `http://localhost:3300`，输入 `GATEWAY_API_KEY` 即可进入控制台，添加你的第一个上游 API 渠道（内置 OpenAI、Anthropic、DeepSeek、火山方舟等预设模板）。

### 方式二：从源码运行（Bun）

```bash
git clone https://github.com/GoJam11/LLMRelayService.git
cd LLMRelayService
bun install
cp .env.example .env   # 编辑填写 GATEWAY_API_KEY 与 DATABASE_URL
bun run db:migrate
bun run dev
```

### 验证连通性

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

## 客户端接入指南（日常工具 + 编程工具）

假设你的网关地址为 `http://localhost:3300`（生产环境替换成你的域名）。  
建议为每个应用在控制台「密钥（Keys）」页单独创建一个**子 Key（`ak-...`）**，方便分别看账单、限模型、控预算。

### 日常 AI 客户端与效率工具

#### 1. Cherry Studio / Chatbox / LobeChat / Open WebUI
选择 **OpenAI 兼容** 接口：
- **API 地址 / Base URL**：`http://localhost:3300/v1`（部分客户端填 `http://localhost:3300`）
- **API Key**：填入专用子 Key（如 `ak-...`）
- **模型**：直接点击获取模型列表，或手动填入别名（如 `fast`）

#### 2. 沉浸式翻译 / Bob / Raycast 等效率插件
同样选择自定义 OpenAI 兼容服务：
- **Base URL**：`http://localhost:3300/v1`
- **API Key**：创建一个只允许 `fast` 或便宜模型的子 Key，并设好月度预算（如 `$3`）
- **模型**：`fast`（底层可绑定多个便宜/免费渠道互为备份）

### 编程与 Agent 工具

#### 3. Cursor / Windsurf
- **OpenAI Base URL**：`http://localhost:3300/v1`
- **API Key**：子 Key 或 `GATEWAY_API_KEY`
- **Model**：真实模型名或虚拟别名

#### 4. Claude Code CLI
```bash
export ANTHROPIC_BASE_URL="http://localhost:3300"
export ANTHROPIC_API_KEY="your-lrs-key"
claude
```
> 💡 若上游使用了第三方 Claude Code OAuth 代理（如 cliproxyapi），在对应 Anthropic 渠道开启 `claudeCodeCompat: true` 可避免自定义 System Prompt 被丢弃。

#### 5. Codex CLI / Codex App (Responses API)
若第三方上游仅支持 Chat Completions，在 LRS 渠道设置中将 `responsesMode` 设为 `chat_compat`：
- **API Base URL**：`http://localhost:3300`
- **API Key**：你的网关 Key
- 发往 `/v1/responses` 的请求会自动双向转换为 `/v1/chat/completions`。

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

## 核心能力一览

### 1. 多级路由调度与自动容灾自愈

```mermaid
flowchart TD
    A[客户端请求] --> B{寻址模式}
    B -->|显式指定 /providers/:channel/*| C[直连指定渠道]
    B -->|协议强行 /openai/* 或 /anthropic/*| D[锁定协议类型]
    B -->|标准入口 /v1/*| E{请求模型是 Alias?}
    D --> E
    E -->|是| F[解析 Alias 有序目标链: Provider + Model]
    E -->|否| G[匹配候选渠道，按 Priority 降序排队]
    F --> H[发起上游调用]
    G --> H
    C --> H
    H --> I{请求是否成功?}
    I -->|200 成功| J[记录全文日志 / 精确计费并返回]
    I -->|超时 / 429 / 5xx / 网络异常| K{满足 Failover 策略?}
    K -->|是| L[渠道内重试 → Alias 下一目标 / 同模型切换 / 自定义降级链]
    L --> H
    K -->|否或重试耗尽| P[返回错误并保留完整 failover_chain 轨迹]
```

- **三种寻址模式**：`/v1/*` 按模型自动路由、`/openai/*` 与 `/anthropic/*` 强行锁定协议、`/providers/{channel}/*` 直连特定渠道。
- **路由可见性隔离**：`direct` 参与全局自动路由；`explicit_only` 仅通过显式前缀或 Alias 调用，适合冷备与私密通道。
- **一等公民虚拟别名（Alias）**：有序多目标回退、独立白名单与策略、可选隐藏真实上游模型名（`returnRealModel`）。
- **自定义故障转移策略**：可配置重试次数、触发条件（超时 / 网络异常 / 408 / 429 / 5xx）、同模型切换与跨模型降级梯队。

### 2. 成本透明与安全防翻车
- **CNY / USD 双币一键切换**：导航栏直接切换币种，用量页以成本为核心视角展示各模型/渠道/客户端花费。
- **高精度 Prompt Cache 计费**：区分 Anthropic 5m/1h 缓存写入单价与缓存读取，内置 models.dev 自动收录与逐模型手动覆价。
- **子 Key 白名单与硬预算封顶**：按设备/应用/亲友独立发 Key，超额自动返回 HTTP 429 熔断。
- **全文审计与 Live 模式**：3 秒轮询实时监控，保存原始请求、转发请求与响应全文（凭据自动脱敏），日志页支持展开成本计算公式。

### 3. 单一 Schema 源（SSOT）驱动的 Agent-Native 架构
所有 33 个管理接口契约集中在唯一零依赖文件 `src/management-schema.ts` 中，自动派生：
- **OpenAPI 3.1.0 规范**（`/openapi.json`、`/api/v1/openapi.json`）
- **AI 站点说明**（`/llms.txt`、`/api/v1/llms.txt`）
- **HTTP 管理面路由**（`/api/v1/*`，TypeScript 编译期强制穷举校验 handler）
- **Remote MCP 工具定义与执行**（`/mcp`，Streamable HTTP）
- **控制台「Agent 与 API」页**（运行时实时拉取 `/api/v1/openapi.json`，零硬编码列表）
- **官方 npm CLI**（`packages/cli` → `@gojam26/lrs-cli`，直接复用同一份 Schema）

---

## Agent 化管理：CLI / Remote MCP / OpenAPI

LRS 让 AI 助手和脚本可以直接理解、查询并安全管理你的网关，无需模拟点击网页。

### 1. 官方 CLI（`@gojam26/lrs-cli`）

源码位于仓库 `packages/cli/`，零运行时依赖，支持 Node.js ≥ 18 与 Bun：

```bash
# 安装
npm install -g @gojam26/lrs-cli

# 登录并保存配置（权限 0600，支持多 profile）
lrs auth login --url http://localhost:3300 --token <GATEWAY_API_KEY>

# 常用操作
lrs status                                # 查看实例概览与所有发现地址
lrs providers list                        # 列出所有渠道与健康状态
lrs providers test my-openai              # 探测渠道连通性
lrs aliases list                          # 查看虚拟模型别名
lrs keys create --name chatbox --quota 5  # 创建带 $5 额度的子 Key
lrs stats --range 24h                     # 查看近 24h 用量与费用
lrs logs list --status error --limit 10   # 排查最近失败请求
lrs logs get <requestId> --max-payload-chars 2000

# 生成各客户端 Remote MCP 配置
lrs mcp-config claude-code
lrs mcp-config cursor
lrs mcp-config codex
lrs mcp-config cherry-studio

# 直接读取单一 Schema / 发现文档 / 任意管理端点
lrs schema
lrs openapi
lrs llms
lrs api GET /providers --json
```

> 所有查询与操作命令均支持 `--json` 输出，方便脚本和 AI Agent 解析。

### 2. Remote MCP（`/mcp`）

LRS 内置无状态 **Streamable HTTP** Remote MCP 服务（支持 `2025-06-18` / `2025-03-26` / `2024-11-05`），使用 `Authorization: Bearer <GATEWAY_API_KEY>` 或 `x-api-key` 鉴权：
- 自动暴露全部 33 个管理操作为 MCP Tool（带 `readOnlyHint` / `destructiveHint` / `idempotentHint` 注解，`get_provider` 默认脱敏上游密钥）
- 提供只读 Resources：`lrs://system`、`lrs://providers`、`lrs://aliases`、`lrs://openapi`
- 提供运维 Prompts：`diagnose_errors`、`add_and_verify_provider`、`cost_and_quota_audit`

**Claude Code CLI 一键接入：**
```bash
claude mcp add --transport http lrs "http://localhost:3300/mcp" \
  --header "Authorization: Bearer <GATEWAY_API_KEY>"
```

**Cursor / 通用 MCP JSON：**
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

**Codex (`~/.codex/config.toml`)：**
```toml
[mcp_servers.lrs]
url = "http://localhost:3300/mcp"
http_headers = { Authorization = "Bearer <GATEWAY_API_KEY>" }
```

### 3. OpenAPI 3.1 与 `llms.txt`（自描述发现）

以下两个发现端点**无需鉴权**，AI 读取后即可了解整个网站如何运行并直接调用 `/api/v1/*`：

- `GET /openapi.json`（别名：`GET /api/v1/openapi.json`）：完整 OpenAPI 3.1.0 规范，含 `x-lrs-discovery` 元数据
- `GET /llms.txt`（别名：`GET /api/v1/llms.txt`）：面向 AI 的 Markdown 站点说明、转发规则与端点清单

管理接口统一使用 `Authorization: Bearer $GATEWAY_API_KEY` 鉴权（`GET /api/v1/health` 无需鉴权）：
- `GET /api/v1/system`：实例版本、资源统计与发现地址
- `GET/POST/PATCH/DELETE /api/v1/providers`、`PATCH /providers/:channelName/enabled`、`POST /providers/:channelName/test`、`GET /providers/:channelName/upstream-models`、`POST /upstream-models-preview`
- `GET /api/v1/models`、`PATCH /api/v1/models/:channelName/:modelId/metadata`
- `GET/POST/PATCH/DELETE /api/v1/aliases`、`PATCH /aliases/:id/enabled`
- `GET/POST/PATCH/DELETE /api/v1/keys`、`PATCH /keys/:id/allowed-models`、`PATCH /keys/:id/quota`
- `GET/PATCH /api/v1/settings/timeouts`、`GET/PATCH /api/v1/settings/failover`
- `GET /api/v1/requests`、`GET /api/v1/requests/:requestId`、`GET /api/v1/stats`、`GET /api/v1/filters`

---

## Web 控制台

访问 `http://localhost:3300` 进入控制台，右上角还提供 **Agent 与 API** 接入中心（实时同步 `/api/v1/openapi.json`）：

| 路由全景与自愈策略 | 模型目录与自定义计价 | 请求审计与全文明细 |
|:---:|:---:|:---:|
| ![路由配置](docs/screenshots/lrs-routing.png) | ![模型目录](docs/screenshots/lrs-models.png) | ![请求日志](docs/screenshots/lrs-logs.png) |

---

## 环境变量与部署

| 环境变量 | 必填 | 默认值 | 说明 |
| :--- | :---: | :---: | :--- |
| `GATEWAY_API_KEY` | ✅ | - | 管理员主密钥（控制台登录、`/api/v1/*` 管理、`/mcp` 鉴权与网关调用） |
| `DATABASE_URL` | ✅ | - | SQLite: `sqlite:///data/llm-relay.db`；PostgreSQL: `postgresql://...` |
| `PORT` | - | `3300` | HTTP 监听端口 |
| `UPSTREAM_DEFAULT_FIRST_BYTE_TIMEOUT_MS` | - | `300000` | 非流式请求等待首字节超时（毫秒） |
| `UPSTREAM_STREAM_FIRST_BYTE_TIMEOUT_MS` | - | `300000` | 流式请求等待首字节超时（毫秒） |
| `UPSTREAM_RESPONSE_IDLE_TIMEOUT_MS` | - | `300000` | 流式响应体空闲超时（毫秒），`0` 关闭 |
| `DEBUG_DB_MAX_RECORDS` | - | `50000` | 请求日志最大保留行数，超额自动清理 |

单容器 SQLite 启动：
```bash
docker run -d \
  --name lrs \
  -p 3300:3300 \
  -e GATEWAY_API_KEY=your-secure-key \
  -e DATABASE_URL=sqlite:///data/llm-relay.db \
  -v lrs_data:/data \
  ghcr.io/gojam11/llmrelayservice:main
```

搭配独立 PostgreSQL：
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

本项目基于 [MITNC-1.0](LICENSE)（MIT + No Claude）协议开源。欢迎提交 Issue 与 Pull Request！  
社区交流与使用讨论：[linux.do 专帖](https://linux.do/t/topic/2056392)

## Star History

<picture>
  <source media="(prefers-color-scheme: dark)"
    srcset="https://api.star-history.com/svg?repos=GoJam11/LLMRelayService&type=Date&theme=dark" />
  <source media="(prefers-color-scheme: light)"
    srcset="https://api.star-history.com/svg?repos=GoJam11/LLMRelayService&type=Date" />
  <img alt="Star History Chart"
    src="https://api.star-history.com/svg?repos=GoJam11/LLMRelayService&type=Date" />
</picture>
