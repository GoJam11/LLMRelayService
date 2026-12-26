import { useCallback, useEffect, useMemo, useState } from "react"
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  Plug,
  RefreshCw,
  Terminal,
} from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { PageHeader } from "@/components/ui/page-header"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

interface OpenApiParameter {
  name: string
  in: "path" | "query" | "header" | "cookie"
  required?: boolean
  description?: string
  schema?: {
    type?: string | string[]
    enum?: unknown[]
    default?: unknown
  }
}

interface OpenApiOperation {
  operationId?: string
  tags?: string[]
  summary?: string
  description?: string
  security?: Array<Record<string, unknown>>
  parameters?: OpenApiParameter[]
  requestBody?: {
    description?: string
    required?: boolean
    content?: {
      "application/json"?: {
        schema?: unknown
        example?: unknown
      }
    }
  }
}

interface OpenApiSpec {
  openapi: string
  info: {
    title: string
    version: string
    description?: string
  }
  tags?: Array<{ name: string; description?: string }>
  paths: Record<string, Record<string, OpenApiOperation>>
  "x-lrs-discovery"?: {
    openapiUrl?: string
    apiOpenapiUrl?: string
    llmsTxtUrl?: string
    mcpUrl?: string
    mcpTransport?: string
    cliPackage?: string
    cliCommand?: string
    gatewayForwarding?: {
      autoRoute?: string
      openaiForced?: string
      anthropicForced?: string
      explicitChannel?: string
    }
  }
}

interface NormalizedEndpoint {
  method: string
  path: string
  operationId: string
  tag: string
  summary: string
  description: string
  auth: boolean
  parameters: OpenApiParameter[]
  bodyDescription?: string
  bodyExample?: unknown
}

type McpClientKey = "claude-code" | "cursor" | "codex" | "cherry-studio" | "generic"

const MCP_CLIENT_OPTIONS: Array<{ key: McpClientKey; label: string }> = [
  { key: "claude-code", label: "Claude Code" },
  { key: "cursor", label: "Cursor" },
  { key: "codex", label: "Codex" },
  { key: "cherry-studio", label: "Cherry Studio" },
  { key: "generic", label: "通用 JSON" },
]

const METHOD_BADGE_CLASSES: Record<string, string> = {
  GET: "border-primary/30 bg-primary/10 text-primary hover:bg-primary/10",
  POST: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10",
  PATCH: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10",
  PUT: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10",
  DELETE: "border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/10",
}

const ORIGIN = typeof window !== "undefined" ? `${window.location.protocol}//${window.location.host}` : "http://localhost:3300"

function buildMcpSnippet(client: McpClientKey, mcpUrl: string): string {
  switch (client) {
    case "claude-code":
      return `claude mcp add --transport http lrs "${mcpUrl}" --header "Authorization: Bearer <GATEWAY_API_KEY>"`
    case "codex":
      return [
        "[mcp_servers.lrs]",
        `url = "${mcpUrl}"`,
        `http_headers = { Authorization = "Bearer <GATEWAY_API_KEY>" }`,
      ].join("\n")
    case "cherry-studio":
      return JSON.stringify(
        {
          name: "LRS",
          type: "streamableHttp",
          url: mcpUrl,
          headers: {
            Authorization: "Bearer <GATEWAY_API_KEY>",
          },
        },
        null,
        2,
      )
    case "cursor":
    case "generic":
    default:
      return JSON.stringify(
        {
          mcpServers: {
            lrs: {
              url: mcpUrl,
              headers: {
                Authorization: "Bearer <GATEWAY_API_KEY>",
              },
            },
          },
        },
        null,
        2,
      )
  }
}

function buildCurlExample(ep: NormalizedEndpoint, origin: string): string {
  const samplePath = ep.path.replace(/\{([^}]+)\}/g, "<$1>")
  const parts = [`curl -X ${ep.method} "${origin}${samplePath}"`]
  if (ep.auth) {
    parts.push(`-H "Authorization: Bearer $GATEWAY_API_KEY"`)
  }
  if (ep.bodyExample !== undefined) {
    parts.push(`-H "Content-Type: application/json"`)
    parts.push(`-d '${JSON.stringify(ep.bodyExample)}'`)
  }
  return parts.join(" \\\n  ")
}

function formatParamType(schema?: OpenApiParameter["schema"]): string {
  if (!schema) return "string"
  if (Array.isArray(schema.type)) return schema.type.join(" | ")
  return schema.type ?? "any"
}

function CopyTextButton({ text, label = "复制", size = "xs" }: { text: string; label?: string; size?: "xs" | "sm" }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  return (
    <Button type="button" variant="outline" size={size} onClick={handleCopy}>
      {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
      {copied ? "已复制" : label}
    </Button>
  )
}

function CodeBlock({
  label,
  code,
  extraActions,
}: {
  label?: string
  code: string
  extraActions?: React.ReactNode
}) {
  return (
    <div className="border border-border bg-muted/40">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <span className="text-xs font-medium text-muted-foreground">{label ?? "命令 / 配置"}</span>
        <div className="flex items-center gap-1.5">
          {extraActions}
          <CopyTextButton text={code} />
        </div>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function EndpointRow({ ep, origin }: { ep: NormalizedEndpoint; origin: string }) {
  const [expanded, setExpanded] = useState(false)

  return (
    <div className="border border-border">
      <div className="flex flex-wrap items-center gap-2.5 p-3 hover:bg-muted/40">
        <Badge
          variant="outline"
          className={`w-[68px] justify-center font-mono text-[11px] ${METHOD_BADGE_CLASSES[ep.method] ?? ""}`}
        >
          {ep.method}
        </Badge>
        <code className="font-mono text-xs font-medium text-foreground">{ep.path}</code>
        <span className="flex-1 text-xs text-muted-foreground">{ep.summary}</span>
        <Badge variant="outline" className="text-[11px] font-normal">
          {ep.tag}
        </Badge>
        {ep.auth ? (
          <Badge variant="outline" className="text-[11px]">
            需认证
          </Badge>
        ) : (
          <Badge variant="secondary" className="text-[11px]">
            公开
          </Badge>
        )}
        <Button type="button" variant="ghost" size="xs" onClick={() => setExpanded((v) => !v)}>
          {expanded ? <ChevronDown data-icon="inline-start" /> : <ChevronRight data-icon="inline-start" />}
          {expanded ? "收起" : "详情"}
        </Button>
      </div>

      {expanded && (
        <div className="space-y-4 border-t border-border bg-muted/15 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="text-xs font-medium text-foreground">{ep.description}</div>
              {ep.operationId && (
                <div className="text-xs text-muted-foreground">
                  operationId / MCP Tool: <code className="font-mono text-foreground">{ep.operationId}</code>
                </div>
              )}
            </div>
          </div>

          {ep.parameters.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">参数</div>
              <div className="border border-border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow className="text-xs uppercase tracking-wider text-muted-foreground">
                      <TableHead className="text-xs">名称</TableHead>
                      <TableHead className="text-xs">位置</TableHead>
                      <TableHead className="text-xs">类型</TableHead>
                      <TableHead className="text-xs">必填</TableHead>
                      <TableHead className="text-xs">说明</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ep.parameters.map((param) => (
                      <TableRow key={`${param.in}:${param.name}`}>
                        <TableCell className="font-mono text-xs font-medium">{param.name}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{param.in}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {formatParamType(param.schema)}
                        </TableCell>
                        <TableCell className="text-xs">{param.required ? "是" : "否"}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {param.description ?? "-"}
                          {param.schema?.enum ? ` (可选: ${param.schema.enum.map(String).join(", ")})` : ""}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}

          {ep.bodyExample !== undefined && (
            <CodeBlock
              label={ep.bodyDescription ? `请求体示例 · ${ep.bodyDescription}` : "请求体示例"}
              code={JSON.stringify(ep.bodyExample, null, 2)}
            />
          )}

          <CodeBlock label="cURL 示例" code={buildCurlExample(ep, origin)} />
        </div>
      )}
    </div>
  )
}

export function ApiDocsPage() {
  const [spec, setSpec] = useState<OpenApiSpec | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [filter, setFilter] = useState("")
  const [activeTag, setActiveTag] = useState<string>("__all__")
  const [mcpClient, setMcpClient] = useState<McpClientKey>("claude-code")

  const loadSpec = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await fetch("/api/v1/openapi.json", { cache: "no-store" })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`)
      }
      const data = (await res.json()) as OpenApiSpec
      setSpec(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSpec()
  }, [loadSpec])

  const discovery = spec?.["x-lrs-discovery"]
  const mcpUrl = discovery?.mcpUrl ?? `${ORIGIN}/mcp`
  const openApiUrl = discovery?.openapiUrl ?? `${ORIGIN}/openapi.json`
  const llmsTxtUrl = discovery?.llmsTxtUrl ?? `${ORIGIN}/llms.txt`
  const cliCommand = discovery?.cliCommand ?? "lrs"
  const cliPackage = discovery?.cliPackage ?? "@gojam26/lrs-cli"

  const endpoints = useMemo<NormalizedEndpoint[]>(() => {
    if (!spec?.paths) return []
    const list: NormalizedEndpoint[] = []
    for (const [path, methods] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        const upper = method.toUpperCase()
        if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(upper)) continue
        const jsonBody = op.requestBody?.content?.["application/json"]
        list.push({
          method: upper,
          path,
          operationId: op.operationId ?? "",
          tag: op.tags?.[0] ?? "Other",
          summary: op.summary ?? "",
          description: op.description ?? "",
          auth: Array.isArray(op.security) ? op.security.length > 0 : true,
          parameters: op.parameters ?? [],
          bodyDescription: op.requestBody?.description,
          bodyExample: jsonBody?.example,
        })
      }
    }
    return list
  }, [spec])

  const tags = useMemo(() => {
    if (spec?.tags && spec.tags.length > 0) {
      return spec.tags.map((t) => t.name)
    }
    return Array.from(new Set(endpoints.map((ep) => ep.tag)))
  }, [spec, endpoints])

  const filteredEndpoints = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return endpoints.filter((ep) => {
      if (activeTag !== "__all__" && ep.tag !== activeTag) return false
      if (!q) return true
      return (
        ep.path.toLowerCase().includes(q) ||
        ep.method.toLowerCase().includes(q) ||
        ep.summary.toLowerCase().includes(q) ||
        ep.description.toLowerCase().includes(q) ||
        ep.operationId.toLowerCase().includes(q) ||
        ep.tag.toLowerCase().includes(q)
      )
    })
  }, [endpoints, activeTag, filter])

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        icon={Code2}
        title="Agent 与 API 接入"
        description={
          spec
            ? `由单一 Schema 源实时同步（OpenAPI ${spec.openapi} · v${spec.info.version} · 共 ${endpoints.length} 个端点 / MCP 工具）`
            : "基于单一 Schema 源实时同步 OpenAPI、Remote MCP 与 CLI 能力"
        }
        actions={
          <Button type="button" size="sm" variant="outline" onClick={() => void loadSpec()} disabled={loading}>
            <RefreshCw className={loading ? "animate-spin" : ""} data-icon="inline-start" />
            刷新 Schema
          </Button>
        }
      />

      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>加载 OpenAPI Schema 失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>接入方式</CardTitle>
          <CardDescription>
            让 AI Agent、终端脚本或 MCP 客户端直接管理 LRS，无需浏览器自动化
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="mcp">
            <TabsList>
              <TabsTrigger value="mcp">
                <Plug className="mr-1.5 h-3.5 w-3.5" />
                Remote MCP
              </TabsTrigger>
              <TabsTrigger value="cli">
                <Terminal className="mr-1.5 h-3.5 w-3.5" />
                CLI ({cliPackage})
              </TabsTrigger>
              <TabsTrigger value="openapi">
                <Code2 className="mr-1.5 h-3.5 w-3.5" />
                OpenAPI &amp; AI 发现
              </TabsTrigger>
            </TabsList>

            <TabsContent value="mcp" className="mt-4 space-y-4">
              <p className="text-xs text-muted-foreground">
                LRS 内置无状态 Streamable HTTP Remote MCP 服务，所有管理操作自动映射为 MCP Tool（<code>get_provider</code> 默认脱敏密钥）。
              </p>

              <CodeBlock label="Remote MCP 地址" code={mcpUrl} />

              <div className="flex flex-wrap gap-1.5">
                {MCP_CLIENT_OPTIONS.map((opt) => (
                  <Button
                    key={opt.key}
                    type="button"
                    size="xs"
                    variant={mcpClient === opt.key ? "default" : "outline"}
                    onClick={() => setMcpClient(opt.key)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>

              <CodeBlock
                label={`${MCP_CLIENT_OPTIONS.find((o) => o.key === mcpClient)?.label ?? ""} 配置片段`}
                code={buildMcpSnippet(mcpClient, mcpUrl)}
              />
            </TabsContent>

            <TabsContent value="cli" className="mt-4 space-y-4">
              <p className="text-xs text-muted-foreground">
                源码位于仓库 <code>packages/cli</code>，通过 npm 发布为 <code>{cliPackage}</code>，零运行时依赖。
              </p>

              <CodeBlock
                label="安装与登录"
                code={[
                  `npm install -g ${cliPackage}`,
                  `${cliCommand} auth login --url ${ORIGIN} --token <GATEWAY_API_KEY>`,
                ].join("\n")}
              />

              <CodeBlock
                label="常用命令"
                code={[
                  `${cliCommand} status`,
                  `${cliCommand} providers list`,
                  `${cliCommand} providers test <channelName>`,
                  `${cliCommand} aliases list`,
                  `${cliCommand} keys create --name cherry-studio --quota 10`,
                  `${cliCommand} stats --range 24h`,
                  `${cliCommand} mcp-config cursor`,
                  `${cliCommand} schema`,
                ].join("\n")}
              />
            </TabsContent>

            <TabsContent value="openapi" className="mt-4 space-y-4">
              <p className="text-xs text-muted-foreground">
                <code>/openapi.json</code> 与 <code>/llms.txt</code> 为公开端点，AI 可直接读取完整接口契约；管理接口使用 <code>GATEWAY_API_KEY</code> 进行 Bearer 鉴权。
              </p>

              <CodeBlock
                label="OpenAPI 3.1 Spec（公开）"
                code={openApiUrl}
                extraActions={
                  <Button type="button" variant="outline" size="xs" asChild>
                    <a href={openApiUrl} target="_blank" rel="noreferrer">
                      <ExternalLink data-icon="inline-start" />
                      打开
                    </a>
                  </Button>
                }
              />

              <CodeBlock
                label="llms.txt 站点说明（公开）"
                code={llmsTxtUrl}
                extraActions={
                  <Button type="button" variant="outline" size="xs" asChild>
                    <a href={llmsTxtUrl} target="_blank" rel="noreferrer">
                      <ExternalLink data-icon="inline-start" />
                      打开
                    </a>
                  </Button>
                }
              />

              <CodeBlock label="管理面鉴权 Header" code="Authorization: Bearer <GATEWAY_API_KEY>" />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>OpenAPI 端点目录</CardTitle>
          <CardDescription>
            {loading
              ? "正在从 /api/v1/openapi.json 加载..."
              : `实时同步自 /api/v1/openapi.json · 当前显示 ${filteredEndpoints.length} / ${endpoints.length} 个端点`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Input
            placeholder="搜索路径、方法、operationId 或描述..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />

          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="xs"
              variant={activeTag === "__all__" ? "default" : "outline"}
              onClick={() => setActiveTag("__all__")}
            >
              全部 ({endpoints.length})
            </Button>
            {tags.map((tag) => {
              const count = endpoints.filter((ep) => ep.tag === tag).length
              return (
                <Button
                  key={tag}
                  type="button"
                  size="xs"
                  variant={activeTag === tag ? "default" : "outline"}
                  onClick={() => setActiveTag(tag)}
                >
                  {tag} ({count})
                </Button>
              )
            })}
          </div>

          {loading ? (
            <div className="space-y-2">
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-11 w-full" />
            </div>
          ) : filteredEndpoints.length === 0 ? (
            <div className="border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
              没有匹配的端点
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {filteredEndpoints.map((ep) => (
                <EndpointRow key={`${ep.method}:${ep.path}`} ep={ep} origin={ORIGIN} />
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
