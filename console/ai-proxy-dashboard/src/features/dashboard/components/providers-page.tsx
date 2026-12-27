import { useCallback, useEffect, useMemo, useState } from "react"
import { cn } from "@/lib/utils"
import {
  Copy,
  Download,
  Eye,
  EyeOff,
  Import,
  Search,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Upload,
  X,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
} from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { JsonViewer } from "@/components/ui/json-viewer"
import { Checkbox } from "@/components/ui/checkbox"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { Textarea } from "@/components/ui/textarea"
import {
  createProvider,
  deleteProvider,
  fetchBuiltinProviders,
  fetchProvider,
  fetchProviderQuota,
  fetchProviders,
  fetchUpstreamModels,
  fetchUpstreamModelsPreview,
  testProvider,
  toggleProvider,
  updateProvider,
} from "@/features/dashboard/api"
import {
  ProviderInlineQuotaStrip,
  ProviderQuotaPanel,
  type ProviderQuotaState,
} from "@/features/dashboard/components/provider-quota-panel"
import type {
  BuiltinProviderDefinition,
  OpenAiResponsesMode,
  PricingBillingMode,
  ProviderChannelKind,
  ProviderInfo,
  ProviderModelInfo,
  ProviderMutationPayload,
  RoutingVisibility,
  TestProviderResult,
} from "@/features/dashboard/types"

export type TestStatusMap = Map<string, TestProviderResult>

const typeLabels: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
}

// ── Built-in channels (kept in sync with `src/builtin-providers.ts` and guarded
// by `test/preset-channels.test.ts`). Also fetched live from
// `/__console/api/builtin-providers` on mount.
export type PresetChannelEndpoint = {
  type: ProviderFormState["type"]
  baseUrl: string
  matchBaseUrls?: string[]
  defaultAuthHeader: "x-api-key" | "authorization"
}

export type PresetChannel = {
  id: string
  label: string
  type: ProviderFormState["type"]
  baseUrl: string
  matchBaseUrls?: string[]
  suggestedName: string
  defaultAuthHeader?: "x-api-key" | "authorization"
  defaultAutoSyncModels?: boolean
  iconText: string
  iconBg: string
  iconFg: string
  capabilities?: {
    quota: boolean
    claudeCodeCompat?: boolean
    upstreamCostReporting?: boolean
  }
  endpoints: PresetChannelEndpoint[]
}

export const PRESET_CHANNELS: PresetChannel[] = [
  {
    id: "vercel",
    label: "Vercel AI Gateway",
    type: "openai",
    baseUrl: "https://ai-gateway.vercel.sh/v1",
    suggestedName: "vercel",
    defaultAuthHeader: "authorization",
    defaultAutoSyncModels: true,
    iconText: "▲",
    iconBg: "#f1f5f9",
    iconFg: "#0f172a",
    capabilities: { quota: true, upstreamCostReporting: true },
    endpoints: [
      {
        type: "openai",
        baseUrl: "https://ai-gateway.vercel.sh/v1",
        defaultAuthHeader: "authorization",
      },
      {
        type: "anthropic",
        baseUrl: "https://ai-gateway.vercel.sh",
        defaultAuthHeader: "authorization",
      },
    ],
  },
  {
    id: "commandcode",
    label: "CommandCode",
    type: "openai",
    baseUrl: "https://api.commandcode.ai/provider/v1",
    suggestedName: "commandcode",
    defaultAuthHeader: "authorization",
    iconText: "CC",
    iconBg: "#e0f2fe",
    iconFg: "#0284c7",
    capabilities: { quota: true },
    endpoints: [
      {
        type: "openai",
        baseUrl: "https://api.commandcode.ai/provider/v1",
        defaultAuthHeader: "authorization",
      },
      {
        type: "anthropic",
        baseUrl: "https://api.commandcode.ai/provider",
        matchBaseUrls: [
          "https://api.commandcode.ai/provider",
          "https://api.commandcode.ai/provider/v1",
        ],
        defaultAuthHeader: "authorization",
      },
    ],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    type: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    matchBaseUrls: ["https://api.deepseek.com/v1", "https://api.deepseek.com"],
    suggestedName: "deepseek",
    defaultAuthHeader: "authorization",
    iconText: "DS",
    iconBg: "#e7edfb",
    iconFg: "#3358cc",
    capabilities: { quota: true },
    endpoints: [
      {
        type: "openai",
        baseUrl: "https://api.deepseek.com/v1",
        matchBaseUrls: ["https://api.deepseek.com/v1", "https://api.deepseek.com"],
        defaultAuthHeader: "authorization",
      },
      {
        type: "anthropic",
        baseUrl: "https://api.deepseek.com/anthropic",
        defaultAuthHeader: "x-api-key",
      },
    ],
  },
  {
    id: "volcengine-ark",
    label: "火山方舟 CodingPlan",
    type: "openai",
    baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
    suggestedName: "ark-coding",
    defaultAuthHeader: "authorization",
    iconText: "舟",
    iconBg: "#fbe9e1",
    iconFg: "#c8552c",
    capabilities: { quota: false },
    endpoints: [
      {
        type: "openai",
        baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
        defaultAuthHeader: "authorization",
      },
      {
        type: "anthropic",
        baseUrl: "https://ark.cn-beijing.volces.com/api/coding",
        defaultAuthHeader: "x-api-key",
      },
    ],
  },
  {
    id: "openai",
    label: "OpenAI",
    type: "openai",
    baseUrl: "https://api.openai.com/v1",
    matchBaseUrls: ["https://api.openai.com/v1", "https://api.openai.com"],
    suggestedName: "openai",
    defaultAuthHeader: "authorization",
    iconText: "AI",
    iconBg: "#e6f5f2",
    iconFg: "#10a37f",
    capabilities: { quota: false },
    endpoints: [
      {
        type: "openai",
        baseUrl: "https://api.openai.com/v1",
        matchBaseUrls: ["https://api.openai.com/v1", "https://api.openai.com"],
        defaultAuthHeader: "authorization",
      },
    ],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    type: "anthropic",
    baseUrl: "https://api.anthropic.com",
    suggestedName: "anthropic",
    defaultAuthHeader: "x-api-key",
    iconText: "An",
    iconBg: "#f6ece4",
    iconFg: "#d97757",
    capabilities: { quota: false },
    endpoints: [
      {
        type: "anthropic",
        baseUrl: "https://api.anthropic.com",
        defaultAuthHeader: "x-api-key",
      },
    ],
  },
  {
    id: "cliproxyapi",
    label: "CLIProxyAPI (CPA)",
    type: "openai",
    baseUrl: "",
    suggestedName: "cpa",
    defaultAuthHeader: "authorization",
    iconText: "CPA",
    iconBg: "#f3e8ff",
    iconFg: "#7c3aed",
    capabilities: { quota: false, claudeCodeCompat: true },
    endpoints: [
      {
        type: "openai",
        baseUrl: "",
        defaultAuthHeader: "authorization",
      },
      {
        type: "anthropic",
        baseUrl: "",
        defaultAuthHeader: "x-api-key",
      },
    ],
  },
]

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "").toLowerCase()
}

export function matchPreset(
  type: string,
  baseUrl: string,
  presets: readonly PresetChannel[] = PRESET_CHANNELS,
): PresetChannel | null {
  const target = normalizeBaseUrl(baseUrl)
  if (!target) return null
  return (
    presets.find((preset) =>
      preset.endpoints.some((ep) => {
        if (ep.type !== type) return false
        const candidates = ep.matchBaseUrls ?? [ep.baseUrl]
        return candidates.some((candidate) => {
          const normalized = normalizeBaseUrl(candidate)
          return normalized.length > 0 && normalized === target
        })
      }),
    ) ?? null
  )
}

function toPresetChannel(def: BuiltinProviderDefinition): PresetChannel {
  return {
    id: def.id,
    label: def.label,
    type: def.type,
    baseUrl: def.baseUrl,
    matchBaseUrls: def.matchBaseUrls,
    suggestedName: def.suggestedName,
    defaultAuthHeader: def.defaultAuthHeader,
    defaultAutoSyncModels: def.defaultAutoSyncModels,
    iconText: def.iconText,
    iconBg: def.iconBg,
    iconFg: def.iconFg,
    capabilities: def.capabilities,
    endpoints: def.endpoints.map((ep) => ({
      type: ep.type,
      baseUrl: ep.baseUrl,
      matchBaseUrls: ep.matchBaseUrls,
      defaultAuthHeader: ep.defaultAuthHeader,
    })),
  }
}

type DialogMode = "create" | "edit"

type ModelRowState = {
  id: string
  model: string
}

type EndpointFormRow = {
  type: "anthropic" | "openai"
  targetBaseUrl: string
  authHeader: "auto" | "x-api-key" | "authorization"
}

type ProviderFormState = {
  channelName: string
  channelKind: ProviderChannelKind
  builtinProvider: string | null
  type: "anthropic" | "openai"
  targetBaseUrl: string
  endpoints: EndpointFormRow[]
  priority: string
  routingVisibility: RoutingVisibility
  systemPrompt: string
  authHeader: "auto" | "x-api-key" | "authorization"
  responsesMode: OpenAiResponsesMode
  apiKey: string
  apiKeyDirty: boolean
  clearAuth: boolean
  extraFieldsJson: string
  autoSyncModels: boolean
  claudeCodeCompat: boolean
  billingMode: PricingBillingMode
  discountMultiplier: string
  preferUpstreamCost: boolean
  models: ModelRowState[]
}

function getProviderEndpointList(provider: ProviderInfo): Array<{
  type: "anthropic" | "openai"
  targetBaseUrl: string
  authHeader?: "x-api-key" | "authorization"
}> {
  if (provider.endpoints && provider.endpoints.length > 0) {
    return provider.endpoints
  }
  return [
    {
      type: provider.type,
      targetBaseUrl: provider.targetBaseUrl,
      ...(provider.auth?.header ? { authHeader: provider.auth.header } : {}),
    },
  ]
}

function endpointsFromPreset(
  preset: PresetChannel,
  fallbackEndpoints?: readonly EndpointFormRow[],
): EndpointFormRow[] {
  return preset.endpoints.map((ep) => {
    const fallbackUrl = fallbackEndpoints?.find((f) => f.type === ep.type)?.targetBaseUrl ?? ""
    return {
      type: ep.type,
      targetBaseUrl: ep.baseUrl || fallbackUrl,
      authHeader: ep.defaultAuthHeader === getDefaultAuthHeaderForType(ep.type) ? "auto" : ep.defaultAuthHeader,
    }
  })
}

function getDefaultAuthHeaderForType(type: ProviderFormState["type"]): ProviderFormState["authHeader"] {
  return type === "anthropic" ? "x-api-key" : "authorization"
}

function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  // Fallback for non-secure contexts (HTTP over LAN)
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function createModelRow(model?: ProviderModelInfo): ModelRowState {
  const { model: modelName = "" } = model ?? {}
  return {
    id: generateId(),
    model: modelName,
  }
}

function stripResponsesModeFromExtraFields(extraFields: Record<string, unknown> | null | undefined) {
  if (!extraFields) return null
  const { responsesMode: _responsesMode, ...rest } = extraFields
  return Object.keys(rest).length > 0 ? rest : null
}

function createFormState(provider?: ProviderInfo, presets: readonly PresetChannel[] = PRESET_CHANNELS): ProviderFormState {
  if (!provider) {
    const defaultBuiltin = presets[0] ?? null
    const defaultEndpoints: EndpointFormRow[] = defaultBuiltin
      ? endpointsFromPreset(defaultBuiltin)
      : [{ type: "openai", targetBaseUrl: "", authHeader: "auto" }]
    return {
      channelName: "",
      channelKind: defaultBuiltin ? "builtin" : "custom",
      builtinProvider: defaultBuiltin?.id ?? null,
      type: defaultEndpoints[0]!.type,
      targetBaseUrl: defaultEndpoints[0]!.targetBaseUrl,
      endpoints: defaultEndpoints,
      priority: "0",
      routingVisibility: "direct",
      systemPrompt: "",
      authHeader: "auto",
      responsesMode: "native",
      apiKey: "",
      apiKeyDirty: false,
      clearAuth: false,
      extraFieldsJson: "",
      autoSyncModels: defaultBuiltin?.defaultAutoSyncModels ?? false,
      claudeCodeCompat: false,
      billingMode: "list",
      discountMultiplier: "1",
      preferUpstreamCost: Boolean(defaultBuiltin?.capabilities?.upstreamCostReporting),
      models: [createModelRow()],
    }
  }

  const matched =
    (provider.builtinProvider ? presets.find((p) => p.id === provider.builtinProvider) : null) ??
    (provider.channelKind === "builtin" || provider.builtinProvider == null
      ? matchPreset(provider.type, provider.targetBaseUrl, presets)
      : null)
  const channelKind: ProviderChannelKind =
    provider.channelKind ?? (matched ? "builtin" : "custom")
  const rawEndpoints = getProviderEndpointList(provider)
  const endpoints: EndpointFormRow[] = rawEndpoints.map((ep) => {
    const defaultHdr = getDefaultAuthHeaderForType(ep.type)
    const effectiveHdr = ep.authHeader ?? provider.auth?.header
    return {
      type: ep.type,
      targetBaseUrl: ep.targetBaseUrl,
      authHeader: !effectiveHdr || effectiveHdr === defaultHdr ? "auto" : effectiveHdr,
    }
  })
  const type = endpoints[0]?.type ?? provider.type ?? "anthropic"
  const extraFields = stripResponsesModeFromExtraFields(provider.extraFields)

  return {
    channelName: provider.channelName ?? "",
    channelKind,
    builtinProvider: channelKind === "builtin" ? (provider.builtinProvider ?? matched?.id ?? null) : null,
    type,
    targetBaseUrl: endpoints[0]?.targetBaseUrl ?? provider.targetBaseUrl ?? "",
    endpoints,
    priority: String(provider.priority ?? 0),
    routingVisibility: provider.routingVisibility ?? "direct",
    systemPrompt: provider.systemPrompt ?? "",
    authHeader: (() => {
      if (!provider.auth?.header) return "auto"
      return provider.auth.header === getDefaultAuthHeaderForType(type) ? "auto" : provider.auth.header
    })(),
    responsesMode: provider.responsesMode ?? "native",
    apiKey: provider.auth?.value ?? "",
    apiKeyDirty: false,
    clearAuth: false,
    extraFieldsJson: (() => {
      if (!extraFields) return ""
      return Object.keys(extraFields).length > 0
        ? JSON.stringify(extraFields, null, 2)
        : ""
    })(),
    autoSyncModels: provider.autoSyncModels ?? false,
    claudeCodeCompat: provider.claudeCodeCompat ?? false,
    billingMode: provider.pricingConfig?.billingMode ?? "list",
    discountMultiplier: String(provider.pricingConfig?.discountMultiplier ?? 1),
    preferUpstreamCost: provider.pricingConfig?.preferUpstreamCost ?? Boolean(matched?.capabilities?.upstreamCostReporting),
    models: provider.models.length
      ? provider.models.map((model) => createModelRow(model))
      : [createModelRow()],
  }
}

function parseExtraJson(value: string): Record<string, unknown> | null {
  const trimmed = value.trim()
  if (!trimmed) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error("Extra fields must be valid JSON object")
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Extra fields must be a JSON object")
  }

  return parsed as Record<string, unknown>
}

function buildModels(rows: ModelRowState[]): ProviderModelInfo[] {
  const normalized = rows
    .map((row) => {
      const model = row.model.trim()
      if (!model) return null
      return { model } as ProviderModelInfo
    })
    .filter((item): item is ProviderModelInfo => item !== null)

  return normalized
}

function buildProviderPayload(
  state: ProviderFormState,
  mode: DialogMode,
  presets: readonly PresetChannel[] = PRESET_CHANNELS,
): ProviderMutationPayload {
  const priorityText = state.priority.trim()
  const apiKey = state.apiKey.trim()
  const normalizedEndpoints = state.endpoints.map((ep) => ({
    type: ep.type,
    targetBaseUrl: ep.targetBaseUrl.trim(),
    authHeader: ep.authHeader === "auto"
      ? (ep.type === "anthropic" ? "x-api-key" : "authorization")
      : ep.authHeader,
  }))
  const primary = normalizedEndpoints[0] ?? {
    type: state.type,
    targetBaseUrl: state.targetBaseUrl.trim(),
    authHeader: state.authHeader === "auto"
      ? (state.type === "anthropic" ? "x-api-key" : "authorization")
      : state.authHeader,
  }
  const hasOpenAi = normalizedEndpoints.some((ep) => ep.type === "openai")
  const hasAnthropic = normalizedEndpoints.some((ep) => ep.type === "anthropic")
  const selectedPreset =
    state.channelKind === "builtin" && state.builtinProvider
      ? (presets.find((p) => p.id === state.builtinProvider) ?? null)
      : null
  const supportsClaudeCodeCompat = Boolean(selectedPreset?.capabilities?.claudeCodeCompat)

  const payload: ProviderMutationPayload = {
    channelName: state.channelName.trim(),
    builtinProvider: state.channelKind === "builtin" ? state.builtinProvider : null,
    type: primary.type,
    targetBaseUrl: primary.targetBaseUrl,
    endpoints: normalizedEndpoints,
    systemPrompt: state.systemPrompt.trim() || null,
    models: buildModels(state.models),
    priority: priorityText ? Number(priorityText) : 0,
    routingVisibility: state.routingVisibility,
    responsesMode: hasOpenAi ? state.responsesMode : null,
    extraFields: parseExtraJson(state.extraFieldsJson),
    autoSyncModels: state.autoSyncModels,
    // 仅对声明了 claudeCodeCompat 能力的内置适配器（如 CLIProxyAPI / CPA）且含 anthropic 协议时生效。
    claudeCodeCompat: hasAnthropic && supportsClaudeCodeCompat ? state.claudeCodeCompat : false,
    pricingConfig: {
      billingMode: state.billingMode,
      discountMultiplier: state.discountMultiplier.trim() ? Number(state.discountMultiplier.trim()) : 1,
      preferUpstreamCost: state.preferUpstreamCost,
    },
  }

  const explicitHeader = primary.authHeader

  if (state.clearAuth) {
    payload.auth = null
  } else if (mode === "create") {
    if (apiKey) {
      payload.auth = { header: explicitHeader, value: apiKey }
    }
  } else if (state.apiKeyDirty) {
    payload.auth = apiKey ? { header: explicitHeader, value: apiKey } : null
  }

  return payload
}

function ProtocolEndpointsEditor({
  idPrefix,
  endpoints,
  builtinPreset,
  presetLocked,
  onChange,
}: {
  idPrefix: string
  endpoints: EndpointFormRow[]
  builtinPreset: PresetChannel | null
  presetLocked: boolean
  onChange: (next: EndpointFormRow[]) => void
}) {
  const { t } = useTranslation()
  const protocolOrder: Array<"openai" | "anthropic"> = ["openai", "anthropic"]

  function toggleProtocol(proto: "openai" | "anthropic", enabled: boolean) {
    const exists = endpoints.some((ep) => ep.type === proto)
    if (enabled && !exists) {
      const presetEp = builtinPreset?.endpoints.find((ep) => ep.type === proto)
      const nextRow: EndpointFormRow = {
        type: proto,
        targetBaseUrl: presetEp?.baseUrl ?? "",
        authHeader: presetEp
          ? (presetEp.defaultAuthHeader === getDefaultAuthHeaderForType(proto) ? "auto" : presetEp.defaultAuthHeader)
          : "auto",
      }
      onChange([...endpoints, nextRow])
    } else if (!enabled && exists) {
      if (endpoints.length <= 1) return
      onChange(endpoints.filter((ep) => ep.type !== proto))
    }
  }

  function updateEndpoint(proto: "openai" | "anthropic", patch: Partial<EndpointFormRow>) {
    onChange(endpoints.map((ep) => (ep.type === proto ? { ...ep, ...patch } : ep)))
  }

  return (
    <Field>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FieldLabel>{t("providers.protocolsEndpointsLabel")}</FieldLabel>
        <div className="flex items-center gap-3">
          {protocolOrder.map((proto) => {
            const checked = endpoints.some((ep) => ep.type === proto)
            const supportedByPreset = !presetLocked || !builtinPreset || builtinPreset.endpoints.some((ep) => ep.type === proto)
            const isOnlyOne = checked && endpoints.length <= 1
            return (
              <label
                key={proto}
                className={cn(
                  "flex items-center gap-1.5 text-xs font-medium select-none",
                  !supportedByPreset || isOnlyOne ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                )}
                title={isOnlyOne ? t("providers.protocolEnableHint") : undefined}
              >
                <Checkbox
                  checked={checked}
                  disabled={!supportedByPreset || isOnlyOne}
                  onCheckedChange={(val) => toggleProtocol(proto, val === true)}
                />
                <span>{typeLabels[proto]}</span>
              </label>
            )
          })}
        </div>
      </div>

      <div className="flex flex-col gap-2.5">
        {endpoints.map((ep) => {
          const defaultUrl = presetLocked
            ? (builtinPreset?.endpoints.find((b) => b.type === ep.type)?.baseUrl ?? "")
            : ""
          const isModifiedFromDefault =
            Boolean(defaultUrl) && normalizeBaseUrl(ep.targetBaseUrl) !== normalizeBaseUrl(defaultUrl)
          return (
            <div key={ep.type} className="flex flex-col gap-2 border border-border bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="bg-accent px-2 py-0.5 text-[10.5px] font-semibold text-accent-foreground">
                  {typeLabels[ep.type]}
                </span>
                <div className="w-[180px]">
                  <Select
                    value={ep.authHeader}
                    onValueChange={(value) =>
                      updateEndpoint(ep.type, { authHeader: value as EndpointFormRow["authHeader"] })
                    }
                  >
                    <SelectTrigger id={`${idPrefix}-auth-${ep.type}`} className="h-7 w-full text-xs">
                      <SelectValue placeholder={t("providers.selectAuthMethod")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="auto">{t("providers.authMethodAuto")}</SelectItem>
                        <SelectItem value="authorization">Authorization: Bearer</SelectItem>
                        <SelectItem value="x-api-key">x-api-key</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  id={`${idPrefix}-url-${ep.type}`}
                  value={ep.targetBaseUrl}
                  placeholder={
                    defaultUrl ||
                    (ep.type === "openai" ? "https://api.example.com/v1" : "https://api.example.com")
                  }
                  className="min-w-0 flex-1 font-mono text-xs"
                  onChange={(event) => updateEndpoint(ep.type, { targetBaseUrl: event.target.value })}
                />
                {isModifiedFromDefault ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0"
                    onClick={() => updateEndpoint(ep.type, { targetBaseUrl: defaultUrl })}
                  >
                    <RotateCcw data-icon="inline-start" />
                    {t("providers.resetDefaultUrl")}
                  </Button>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>

      <FieldDescription>
        {presetLocked && builtinPreset
          ? builtinPreset.endpoints.every((ep) => !ep.baseUrl)
            ? t("providers.builtinCustomUrlRequiredHint")
            : t("providers.builtinEditableHint")
          : t("providers.protocolsEndpointsHint")}
      </FieldDescription>
    </Field>
  )
}

function SegmentedToggle({
  value,
  onChange,
  options,
  disabled = false,
}: {
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  disabled?: boolean
}) {
  return (
    <div
      className={cn(
        "flex overflow-hidden border border-input text-xs",
        disabled && "opacity-60",
      )}
    >
      {options.map((opt, i) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={cn(
              "flex h-10 flex-1 items-center justify-center px-2 text-center leading-tight transition-colors",
              disabled && "cursor-not-allowed",
              i > 0 && !active && "border-l border-input",
              active
                ? "bg-primary font-semibold text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

function BuiltinChannelPicker({
  presets,
  selectedId,
  onPick,
}: {
  presets: readonly PresetChannel[]
  selectedId: string | null
  onPick: (preset: PresetChannel) => void
}) {
  const { t } = useTranslation()
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline gap-2">
        <span className="text-[12px] font-semibold text-foreground/70">{t("providers.presetsLabel")}</span>
        <span className="text-[11.5px] text-muted-foreground">{t("providers.presetsHint")}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {presets.map((preset) => {
          const active = selectedId === preset.id
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onPick(preset)}
              className={cn(
                "flex items-center gap-2 border bg-card px-2.5 py-2 text-left transition-colors",
                active
                  ? "border-[1.5px] border-primary bg-accent/40"
                  : "border-border hover:border-foreground/30 hover:bg-accent/20",
              )}
            >
              <span
                className="flex h-[22px] w-[22px] shrink-0 items-center justify-center text-[10px] font-extrabold"
                style={{ background: preset.iconBg, color: preset.iconFg }}
              >
                {preset.iconText}
              </span>
              <span className={cn("text-[12.5px] font-semibold", active ? "text-foreground" : "text-muted-foreground")}>
                {preset.label}
              </span>
              {preset.capabilities?.quota ? (
                <span className="border border-primary/30 bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-foreground">
                  {t("providers.builtinQuotaTag")}
                </span>
              ) : null}
              {preset.capabilities?.claudeCodeCompat ? (
                <span className="border border-border bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                  {t("providers.builtinClaudeCodeCompatTag")}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function ProvidersPage({
  onUnauthorized,
}: {
  onUnauthorized: () => void
}) {
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null)
  const [builtinPresets, setBuiltinPresets] = useState<PresetChannel[]>(PRESET_CHANNELS)
  const [quotaMap, setQuotaMap] = useState<Map<string, ProviderQuotaState>>(new Map())
  const [error, setError] = useState("")
  const { t } = useTranslation()
  const [searchQuery, setSearchQuery] = useState("")
  const [kindFilter, setKindFilter] = useState("all")
  const [typeFilter, setTypeFilter] = useState("all")
  const [statusFilter, setStatusFilter] = useState("all")
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<DialogMode>("create")
  const [createOpen, setCreateOpen] = useState(false)
  const [createEnabled, setCreateEnabled] = useState(true)
  const [activeProvider, setActiveProvider] = useState<ProviderInfo | null>(null)
  const [formState, setFormState] = useState<ProviderFormState>(() => createFormState(undefined, PRESET_CHANNELS))
  const presetLocked = formState.channelKind === "builtin" && formState.builtinProvider !== null
  const selectedBuiltinPreset = presetLocked
    ? (builtinPresets.find((p) => p.id === formState.builtinProvider) ?? null)
    : null
  const showClaudeCodeCompat =
    Boolean(selectedBuiltinPreset?.capabilities?.claudeCodeCompat) &&
    formState.endpoints.some((ep) => ep.type === "anthropic")
  const [formError, setFormError] = useState("")
  const [submitPending, setSubmitPending] = useState(false)
  const [testingAll, setTestingAll] = useState(false)
  const [testResults, setTestResults] = useState<TestStatusMap>(new Map())
  const [, setTestingChannels] = useState<Set<string>>(new Set())
  const [testDialogOpen, setTestDialogOpen] = useState(false)
  const [testDialogProvider] = useState<ProviderInfo | null>(null)
  const [testDialogModel, setTestDialogModel] = useState<string>("")
  const [testDialogResult, setTestDialogResult] = useState<TestProviderResult | null>(null)
  const [testDialogLoading, setTestDialogLoading] = useState(false)
  const [showApiKey, setShowApiKey] = useState(false)
  const [togglingChannels, setTogglingChannels] = useState<Set<string>>(new Set())

  // 同步上游模型弹窗
  const [syncDialogOpen, setSyncDialogOpen] = useState(false)
  const [syncLoading, setSyncLoading] = useState(false)
  const [syncError, setSyncError] = useState("")
  const [syncModels, setSyncModels] = useState<Array<{ id: string }>>([])
  const [syncSelected, setSyncSelected] = useState<Set<string>>(new Set())

  // 配置导入/导出弹窗
  const [configDialogOpen, setConfigDialogOpen] = useState(false)
  const [configDialogMode, setConfigDialogMode] = useState<"import" | "export">("export")
  const [configJson, setConfigJson] = useState("")
  const [configError, setConfigError] = useState("")

  const fetchQuotaForProvider = useCallback(
    async (channelName: string, options?: { refresh?: boolean }) => {
      setQuotaMap((prev) => {
        const next = new Map(prev)
        const existing = next.get(channelName)
        next.set(channelName, { loading: true, data: existing?.data })
        return next
      })
      try {
        const data = await fetchProviderQuota(channelName, options)
        setQuotaMap((prev) => {
          const next = new Map(prev)
          next.set(channelName, { loading: false, data })
          return next
        })
      } catch (err) {
        if (err instanceof Error && err.message === "unauthorized") {
          onUnauthorized()
          return
        }
        setQuotaMap((prev) => {
          const next = new Map(prev)
          const existing = next.get(channelName)
          next.set(channelName, {
            loading: false,
            data: existing?.data,
            error: err instanceof Error ? err.message : String(err),
          })
          return next
        })
      }
    },
    [onUnauthorized],
  )

  const loadProviders = useCallback(async () => {
    try {
      const data = await fetchProviders()
      setProviders(data.providers)
      setError("")
      for (const p of data.providers) {
        if (p.supportsQuota && p.auth?.configured) {
          void fetchQuotaForProvider(p.channelName)
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message === "unauthorized") {
        onUnauthorized()
        return
      }

      setError(err instanceof Error ? err.message : String(err))
    }
  }, [onUnauthorized, fetchQuotaForProvider])

  const testSingleProvider = useCallback(async (channelName: string, model?: string) => {
    setTestingChannels((prev) => new Set(prev).add(channelName))
    try {
      const result = await testProvider(channelName, model)
      setTestResults((prev) => new Map(prev).set(channelName, result))
      return result
    } catch (err) {
      const errorResult: TestProviderResult = {
        status: "error",
        statusCode: 0,
        message: err instanceof Error ? err.message : String(err),
      }
      setTestResults((prev) => new Map(prev).set(channelName, errorResult))
      return errorResult
    } finally {
      setTestingChannels((prev) => {
        const next = new Set(prev)
        next.delete(channelName)
        return next
      })
    }
  }, [])

  const testAllProviders = useCallback(async () => {
    if (!providers || testingAll) return

    setTestingAll(true)
    setTestResults(new Map())

    // 并发测试所有provider
    await Promise.all(
      providers.map((provider) => testSingleProvider(provider.channelName))
    )

    setTestingAll(false)
  }, [providers, testingAll, testSingleProvider])

  const toggleSingleProvider = useCallback(
    async (channelName: string, enabled: boolean) => {
      setTogglingChannels((prev) => new Set(prev).add(channelName))
      try {
        const updated = await toggleProvider(channelName, enabled)
        // Keep the open edit pane in sync — it renders from activeProvider, not
        // the list, so without this the toggle would visually stay stale.
        setActiveProvider((current) =>
          current && current.channelName === channelName ? { ...current, ...updated } : current
        )
        await loadProviders()
      } catch (err) {
        // Toggle failure — silently reload to restore original state
        await loadProviders()
      } finally {
        setTogglingChannels((prev) => {
          const next = new Set(prev)
          next.delete(channelName)
          return next
        })
      }
    },
    [loadProviders]
  )

  useEffect(() => {
    void loadProviders()
    void fetchBuiltinProviders()
      .then((res) => {
        if (Array.isArray(res.builtinProviders) && res.builtinProviders.length > 0) {
          setBuiltinPresets(res.builtinProviders.map(toPresetChannel))
        }
      })
      .catch(() => {
        // Fallback to bundled PRESET_CHANNELS
      })
  }, [loadProviders])

  const providerStats = useMemo(() => {
    const list = providers ?? []

    return {
      total: list.length,
      anthropicCount: list.filter((provider) =>
        getProviderEndpointList(provider).some((ep) => ep.type === "anthropic"),
      ).length,
      openAiCount: list.filter((provider) =>
        getProviderEndpointList(provider).some((ep) => ep.type === "openai"),
      ).length,
      enabledCount: list.filter((provider) => provider.enabled).length,
      explicitOnlyCount: list.filter((provider) => provider.routingVisibility === "explicit_only").length,
    }
  }, [providers])

  const displayedProviders = useMemo(() => {
    const list = providers ?? []
    const query = searchQuery.trim().toLowerCase()

    return list.filter((provider) => {
      const eps = getProviderEndpointList(provider)
      const kind: ProviderChannelKind =
        provider.channelKind ??
        (eps.some((ep) => matchPreset(ep.type, ep.targetBaseUrl, builtinPresets)) ? "builtin" : "custom")
      const matchesSearch = !query || [
        provider.channelName,
        ...eps.map((ep) => ep.targetBaseUrl),
        ...eps.map((ep) => ep.type),
        provider.builtinProviderLabel ?? "",
        provider.routingVisibility,
        provider.models.map((model) => model.model).join(" "),
      ].some((value) => value.toLowerCase().includes(query))
      const matchesKind = kindFilter === "all" || kind === kindFilter
      const matchesType = typeFilter === "all" || eps.some((ep) => ep.type === typeFilter)
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "enabled" && provider.enabled) ||
        (statusFilter === "disabled" && !provider.enabled)

      return matchesSearch && matchesKind && matchesType && matchesStatus
    })
  }, [providers, searchQuery, kindFilter, statusFilter, typeFilter, builtinPresets])

  function openCreateDialog() {
    setDialogMode("create")
    setActiveProvider(null)
    setFormState(createFormState(undefined, builtinPresets))
    setFormError("")
    setShowApiKey(false)
    setCreateEnabled(true)
    setDialogOpen(false)
    setCreateOpen(true)
  }

  async function openEditDialog(provider: ProviderInfo) {
    setDialogMode("edit")
    setActiveProvider(provider)
    setFormState(createFormState(provider, builtinPresets))
    setFormError("")
    setShowApiKey(false)

    try {
      const detail = await fetchProvider(provider.channelName)
      setActiveProvider(detail)
      setFormState(createFormState(detail, builtinPresets))
      if (detail.supportsQuota && detail.auth?.configured) {
        void fetchQuotaForProvider(detail.channelName)
      }
    } catch (err) {
      if (err instanceof Error && err.message === "unauthorized") {
        onUnauthorized()
        return
      }

      setFormError(err instanceof Error ? `${t("providers.loadApiKeyFailed", { error: err.message })}` : `${t("providers.loadApiKeyFailed", { error: String(err) })}`)
    }

    setDialogOpen(true)
  }


  async function handleTestDialogTest() {
    if (!testDialogProvider) return
    setTestDialogLoading(true)
    try {
      const result = await testSingleProvider(testDialogProvider.channelName, testDialogModel || undefined)
      setTestDialogResult(result)
    } finally {
      setTestDialogLoading(false)
    }
  }

  function addModelRow() {
    setFormState((current) => ({
      ...current,
      models: [...current.models, createModelRow()],
    }))
  }

  async function openSyncDialog() {
    const syncEp =
      formState.endpoints.find((ep) => ep.type === "openai") ??
      formState.endpoints[0]
    if (!dialogMode || !syncEp?.targetBaseUrl.trim()) return
    setSyncError("")
    setSyncModels([])
    setSyncSelected(new Set())
    setSyncDialogOpen(true)
    setSyncLoading(true)
    try {
      let data: { models: Array<{ id: string }> }
      // 新建渠道尚未保存到后台，channelName 查不到 Provider，必须用表单实时值预览。
      // 编辑模式下若填了新密钥也优先用实时值，否则回退到按 channelName 读库内认证信息。
      if (dialogMode === "create" || formState.apiKey?.trim()) {
        data = await fetchUpstreamModelsPreview({
          targetBaseUrl: syncEp.targetBaseUrl.trim(),
          type: syncEp.type,
          authHeader: syncEp.authHeader ?? undefined,
          authValue: formState.apiKey?.trim() || undefined,
        })
      } else if (formState.channelName.trim()) {
        // 已保存的渠道，用 channelName 从数据库读取认证信息
        data = await fetchUpstreamModels(formState.channelName.trim())
      } else {
        throw new Error(t("providers.syncNeedUrl"))
      }
      const existingIds = new Set(formState.models.map((r) => r.model.trim()).filter(Boolean))
      setSyncModels(data.models)
      // 默认选中不存在的模型
      setSyncSelected(new Set(data.models.map((m) => m.id).filter((id) => !existingIds.has(id))))
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err))
    } finally {
      setSyncLoading(false)
    }
  }

  function handleSyncConfirm() {
    if (syncSelected.size === 0) {
      setSyncDialogOpen(false)
      return
    }
    const existingIds = new Set(formState.models.map((r) => r.model.trim()).filter(Boolean))
    const toAdd = [...syncSelected].filter((id) => !existingIds.has(id))
    if (toAdd.length === 0) {
      setSyncDialogOpen(false)
      return
    }
    setFormState((current) => {
      // 过滤掉空白占位行（只有一个空行时）
      const nonEmpty = current.models.filter((r) => r.model.trim() !== "")
      const newRows = toAdd.map((id) => createModelRow({ model: id }))
      return {
        ...current,
        models: nonEmpty.length > 0 ? [...nonEmpty, ...newRows] : newRows,
      }
    })
    setSyncDialogOpen(false)
  }


  function removeModelRow(id: string) {
    setFormState((current) => ({
      ...current,
      models: current.models.length > 1
        ? current.models.filter((row) => row.id !== id)
        : [createModelRow()],
    }))
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError("")
    setSubmitPending(true)

    try {
      const payload = buildProviderPayload(formState, dialogMode, builtinPresets)

      if (dialogMode === "create") {
        const created = await createProvider(payload)
        // Backend defaults new channels to enabled; honor the "enable on create" toggle.
        if (!createEnabled) {
          await toggleProvider(created.channelName, false)
        }
        if (created.supportsQuota && created.auth?.configured) {
          void fetchQuotaForProvider(created.channelName, { refresh: true })
        }
      } else if (activeProvider) {
        const updated = await updateProvider(activeProvider.channelName, payload)
        setActiveProvider(updated)
        if (updated.supportsQuota && updated.auth?.configured) {
          void fetchQuotaForProvider(updated.channelName, { refresh: true })
        }
      }

      await loadProviders()
      setDialogOpen(false)
      setCreateOpen(false)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitPending(false)
    }
  }

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteDialogProvider, setDeleteDialogProvider] = useState<ProviderInfo | null>(null)
  const [deletePending, setDeletePending] = useState(false)

  const openDeleteDialog = useCallback((provider: ProviderInfo) => {
    setDeleteDialogProvider(provider)
    setDeleteDialogOpen(true)
  }, [])

  const handleDeleteProvider = useCallback(async () => {
    if (!deleteDialogProvider) return
    setDeletePending(true)

    try {
      await deleteProvider(deleteDialogProvider.channelName)
      setDeleteDialogOpen(false)
      setDeleteDialogProvider(null)
      await loadProviders()
    } catch (err) {
      // Error will be shown in dialog
    } finally {
      setDeletePending(false)
    }
  }, [deleteDialogProvider, loadProviders])

  if (error) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t("providers.loadFailed")}</EmptyTitle>
          <EmptyDescription>{error}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  if (providers === null) {
    return <ProvidersPageSkeleton />
  }

  const handleExportConfig = () => {
    setConfigDialogMode("export")
    setConfigError("")
    const exportData = {
      version: 1,
      exportedAt: Date.now(),
      providers: providers.map((p) => ({
        channelName: p.channelName,
        builtinProvider: p.builtinProvider ?? null,
        type: p.type,
        targetBaseUrl: p.targetBaseUrl,
        endpoints: getProviderEndpointList(p),
        systemPrompt: p.systemPrompt,
        priority: p.priority,
        enabled: p.enabled,
        models: p.models,
        auth: p.auth,
        responsesMode: p.responsesMode,
        extraFields: p.extraFields,
        autoSyncModels: p.autoSyncModels,
        claudeCodeCompat: p.claudeCodeCompat,
        pricingConfig: p.pricingConfig,
      })),
    }
    setConfigJson(JSON.stringify(exportData, null, 2))
    setConfigDialogOpen(true)
  }

  const handleImportConfig = () => {
    setConfigDialogMode("import")
    setConfigJson("")
    setConfigError("")
    setConfigDialogOpen(true)
  }

  const renderEditPane = () => {
    if (!dialogOpen) {
      return (
        <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
          <Server className="h-7 w-7 opacity-40" />
          <p className="text-sm">{t("providers.selectHint")}</p>
        </div>
      )
    }
    return (
      <form className="flex flex-col" onSubmit={handleSubmit}>
        <div className="flex items-center gap-2.5 border-b border-border px-6 py-4">
          <span className="text-[15px] font-extrabold">
            {t("providers.editChannel")}
          </span>
          <span className="font-mono text-[11px] text-muted-foreground">{activeProvider?.channelName}</span>
          {activeProvider ? (
            <span
              className={cn(
                "px-1.5 py-0.5 text-[10px] font-semibold",
                activeProvider.channelKind === "builtin"
                  ? "border border-primary/30 bg-accent text-accent-foreground"
                  : "border border-border bg-muted text-muted-foreground",
              )}
            >
              {activeProvider.channelKind === "builtin"
                ? `${t("providers.builtinBadge")}${activeProvider.builtinProviderLabel ? ` · ${activeProvider.builtinProviderLabel}` : ""}`
                : t("providers.customBadge")}
            </span>
          ) : null}
          {activeProvider ? (
            <>
              {/* 启用状态是最常用的开关，放在标题栏最显眼的位置，改动即时生效。 */}
              <button
                type="button"
                className={cn(
                  "ml-auto flex items-center gap-2 rounded-full border px-3 py-1.5 text-[12.5px] font-semibold transition-colors disabled:opacity-50",
                  activeProvider.enabled
                    ? "border-lrs-success/40 bg-lrs-success-bg text-lrs-success"
                    : "border-border bg-muted text-muted-foreground",
                )}
                disabled={togglingChannels.has(activeProvider.channelName)}
                onClick={() => toggleSingleProvider(activeProvider.channelName, !activeProvider.enabled)}
                aria-pressed={activeProvider.enabled}
                aria-label={activeProvider.enabled ? t("providers.disableChannel") : t("providers.enableChannel")}
                title={activeProvider.enabled ? t("providers.disableChannel") : t("providers.enableChannel")}
              >
                <span
                  className="relative h-[18px] w-8 rounded-full transition-colors"
                  style={{ background: activeProvider.enabled ? "var(--lrs-success)" : "var(--lrs-faint)" }}
                >
                  <span
                    className="absolute top-[3px] h-3 w-3 rounded-full bg-white transition-all"
                    style={{ [activeProvider.enabled ? "right" : "left"]: "3px" } as React.CSSProperties}
                  />
                </span>
                {activeProvider.enabled ? t("common.enabled") : t("common.disabled")}
              </button>
              <button
                type="button"
                className="text-[11.5px] font-semibold text-destructive"
                onClick={() => openDeleteDialog(activeProvider)}
              >
                {t("common.delete")}
              </button>
            </>
          ) : null}
        </div>
        {activeProvider?.supportsQuota ? (
          <ProviderQuotaPanel
            channelName={activeProvider.channelName}
            builtinProviderLabel={activeProvider.builtinProviderLabel ?? null}
            hasAuth={Boolean(activeProvider.auth?.configured)}
            state={quotaMap.get(activeProvider.channelName)}
            onRefresh={() => void fetchQuotaForProvider(activeProvider.channelName, { refresh: true })}
          />
        ) : null}
        <div className="flex flex-col gap-5 px-6 py-5">
          {formError ? (
            <Alert variant="destructive">
              <AlertTitle>{t("common.saveFailed")}</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}
          <FieldGroup>
            <Field>
              <FieldLabel>{t("providers.channelKindLabel")}</FieldLabel>
              <SegmentedToggle
                value={formState.channelKind}
                onChange={(value) => {
                  const nextKind = value as ProviderChannelKind
                  if (nextKind === "builtin") {
                    const matched =
                      (formState.builtinProvider
                        ? builtinPresets.find((p) => p.id === formState.builtinProvider)
                        : null) ??
                      matchPreset(formState.type, formState.targetBaseUrl, builtinPresets) ??
                      builtinPresets[0]
                    if (matched) {
                      setFormState((current) => {
                        const nextEps = endpointsFromPreset(matched, current.endpoints)
                        return {
                          ...current,
                          channelKind: "builtin",
                          builtinProvider: matched.id,
                          type: nextEps[0]!.type,
                          targetBaseUrl: nextEps[0]!.targetBaseUrl,
                          endpoints: nextEps,
                          authHeader: "auto",
                          claudeCodeCompat: matched.capabilities?.claudeCodeCompat ? current.claudeCodeCompat : false,
                          preferUpstreamCost: Boolean(matched.capabilities?.upstreamCostReporting),
                        }
                      })
                    }
                  } else {
                    setFormState((current) => ({
                      ...current,
                      channelKind: "custom",
                      builtinProvider: null,
                      claudeCodeCompat: false,
                    }))
                  }
                }}
                options={[
                  { value: "builtin", label: t("providers.channelKindBuiltin") },
                  { value: "custom", label: t("providers.channelKindCustom") },
                ]}
              />
              <FieldDescription>
                {formState.channelKind === "builtin"
                  ? t("providers.builtinSelectHint")
                  : t("providers.targetUrlOpenaiHint")}
              </FieldDescription>
            </Field>

            {formState.channelKind === "builtin" ? (
              <BuiltinChannelPicker
                presets={builtinPresets}
                selectedId={formState.builtinProvider}
                onPick={(preset) => {
                  setFormState((current) => {
                    const nextEps = endpointsFromPreset(preset, current.endpoints)
                    return {
                      ...current,
                      channelKind: "builtin",
                      builtinProvider: preset.id,
                      type: nextEps[0]!.type,
                      targetBaseUrl: nextEps[0]!.targetBaseUrl,
                      endpoints: nextEps,
                      authHeader: "auto",
                      claudeCodeCompat: preset.capabilities?.claudeCodeCompat ? current.claudeCodeCompat : false,
                      preferUpstreamCost: Boolean(preset.capabilities?.upstreamCostReporting),
                    }
                  })
                }}
              />
            ) : null}

            <div className="grid gap-4 sm:grid-cols-3">
              <Field className="sm:col-span-2">
                <FieldLabel htmlFor="pane-channel-name">{t("providers.channelNameLabel")}</FieldLabel>
                <Input
                  id="pane-channel-name"
                  value={formState.channelName}
                  onChange={(event) => setFormState((current) => ({ ...current, channelName: event.target.value }))}
                />
                <FieldDescription>{t("providers.channelNameHint", { name: formState.channelName || "channel-name" })}</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="pane-priority">{t("providers.priorityLabel")}</FieldLabel>
                <Input
                  id="pane-priority"
                  inputMode="numeric"
                  value={formState.priority}
                  onChange={(event) => setFormState((current) => ({ ...current, priority: event.target.value }))}
                />
              </Field>
            </div>

            <ProtocolEndpointsEditor
              idPrefix="pane"
              endpoints={formState.endpoints}
              builtinPreset={builtinPresets.find((p) => p.id === formState.builtinProvider) ?? null}
              presetLocked={presetLocked}
              onChange={(nextEndpoints) =>
                setFormState((current) => ({
                  ...current,
                  endpoints: nextEndpoints,
                  type: nextEndpoints[0]?.type ?? current.type,
                  targetBaseUrl: nextEndpoints[0]?.targetBaseUrl ?? current.targetBaseUrl,
                }))
              }
            />

            <Field>
              <FieldLabel htmlFor="pane-auth-value">{t("providers.credentialLabel")}</FieldLabel>
              <div className="relative">
                <Input
                  id="pane-auth-value"
                  type={showApiKey ? "text" : "password"}
                  value={formState.apiKey}
                  onChange={(event) => setFormState((current) => ({ ...current, apiKey: event.target.value, apiKeyDirty: true, clearAuth: false }))}
                  placeholder={dialogMode === "edit" ? t("providers.noApiKey") : ""}
                  className="pr-8"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                  onClick={() => setShowApiKey((v) => !v)}
                  aria-label={showApiKey ? t("providers.hideApiKey") : t("providers.showApiKey")}
                >
                  {showApiKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              {dialogMode === "edit" ? (
                <button
                  type="button"
                  className="text-xs text-primary hover:underline self-start"
                  onClick={() => setFormState((current) => ({ ...current, apiKey: "", apiKeyDirty: true, clearAuth: true }))}
                >
                  {t("providers.clearAuth")}
                </button>
              ) : null}
            </Field>

            {/* Models as chips */}
            <Field>
              <FieldLabel>{t("providers.modelsLabel")}</FieldLabel>
              <div className="flex flex-wrap items-center gap-1.5">
                {formState.models.filter((r) => r.model.trim() !== "").map((row) => (
                  <span
                    key={row.id}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary px-2.5 py-1 text-xs text-foreground"
                  >
                    {row.model}
                    <button
                      type="button"
                      className="text-muted-foreground transition-colors hover:text-destructive"
                      onClick={() => removeModelRow(row.id)}
                      aria-label={t("providers.removeModel")}
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
                <div className="flex items-center gap-1">
                  <input
                    className="w-28 rounded-md border border-dashed border-input bg-transparent px-2.5 py-1 text-xs text-muted-foreground outline-none placeholder:text-muted-foreground/50 focus:ring-0"
                    placeholder={t("providers.addButton")}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        const target = event.target as HTMLInputElement;
                        if (target.value.trim()) {
                          addModelRow();
                          target.value = "";
                        }
                      }
                    }}
                  />
                  <Button type="button" variant="ghost" size="sm" onClick={addModelRow}>
                    <Plus data-icon="inline-start" />
                    {t("providers.addButton")}
                  </Button>
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={() => void openSyncDialog()} disabled={!formState.targetBaseUrl.trim()}>
                  <Download data-icon="inline-start" />
                  {t("providers.syncButton")}
                </Button>
              </div>
              <div className="mt-2 flex items-start gap-2 rounded-[10px] border border-input bg-muted/30 px-3 py-2">
                <Checkbox
                  id="pane-auto-sync-models"
                  checked={formState.autoSyncModels}
                  onCheckedChange={(checked) =>
                    setFormState((current) => ({ ...current, autoSyncModels: checked === true }))
                  }
                  className="mt-0.5"
                />
                <label htmlFor="pane-auto-sync-models" className="cursor-pointer select-none">
                  <span className="block text-[13px] font-medium text-foreground">
                    {t("providers.autoSyncModelsLabel")}
                  </span>
                  <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">
                    {t("providers.autoSyncModelsHint")}
                  </span>
                </label>
              </div>
            </Field>

            {formState.endpoints.some((ep) => ep.type === "openai") ? (
              <Field>
                <FieldLabel>{t("providers.responsesModeLabel")}</FieldLabel>
                <SegmentedToggle
                  value={formState.responsesMode}
                  onChange={(value) => setFormState((current) => ({ ...current, responsesMode: value as OpenAiResponsesMode }))}
                  options={[
                    { value: "native", label: t("providers.responsesModeNative") },
                    { value: "chat_compat", label: t("providers.responsesModeChatCompat") },
                    { value: "disabled", label: t("providers.responsesModeDisabled") },
                  ]}
                />
              </Field>
            ) : null}

            {showClaudeCodeCompat ? (
              <Field>
                <FieldLabel>{t("providers.claudeCodeCompatLabel")}</FieldLabel>
                <div className="flex items-start gap-2 rounded-[10px] border border-input bg-muted/30 px-3 py-2">
                  <Checkbox
                    id="pane-claude-code-compat"
                    checked={formState.claudeCodeCompat}
                    onCheckedChange={(checked) =>
                      setFormState((current) => ({ ...current, claudeCodeCompat: checked === true }))
                    }
                    className="mt-0.5"
                  />
                  <label htmlFor="pane-claude-code-compat" className="cursor-pointer select-none">
                    <span className="block text-[13px] font-medium text-foreground">
                      {t("providers.claudeCodeCompatCheckboxLabel")}
                    </span>
                    <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">
                      {t("providers.claudeCodeCompatHint")}
                    </span>
                  </label>
                </div>
              </Field>
            ) : null}

            <Field>
              <FieldLabel>{t("providers.billingSectionLabel")}</FieldLabel>
              <SegmentedToggle
                value={formState.billingMode}
                onChange={(value) => setFormState((current) => ({ ...current, billingMode: value as PricingBillingMode }))}
                options={[
                  { value: "list", label: t("providers.billingModeList") },
                  { value: "actual", label: t("providers.billingModeActual") },
                ]}
              />
              {formState.billingMode === "actual" ? (
                <div className="mt-2 flex flex-col gap-2.5 rounded-[10px] border border-input bg-muted/30 p-3">
                  <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
                    <Field>
                      <FieldLabel htmlFor="pane-discount-multiplier">{t("providers.billingDiscountLabel")}</FieldLabel>
                      <Input
                        id="pane-discount-multiplier"
                        inputMode="decimal"
                        value={formState.discountMultiplier}
                        onChange={(event) =>
                          setFormState((current) => ({ ...current, discountMultiplier: event.target.value }))
                        }
                        placeholder="1"
                      />
                    </Field>
                    <p className="text-[11.5px] leading-snug text-muted-foreground">
                      {t("providers.billingDiscountHint")}
                    </p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Checkbox
                      id="pane-prefer-upstream-cost"
                      checked={formState.preferUpstreamCost}
                      onCheckedChange={(checked) =>
                        setFormState((current) => ({ ...current, preferUpstreamCost: checked === true }))
                      }
                      className="mt-0.5"
                    />
                    <label htmlFor="pane-prefer-upstream-cost" className="cursor-pointer select-none">
                      <span className="block text-[13px] font-medium text-foreground">
                        {t("providers.preferUpstreamCostLabel")}
                      </span>
                      <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">
                        {t("providers.preferUpstreamCostHint")}
                      </span>
                    </label>
                  </div>
                </div>
              ) : null}
            </Field>

            <Field>
              <FieldLabel>{t("providers.routingVisibilityLabel")}</FieldLabel>
              <SegmentedToggle
                value={formState.routingVisibility}
                onChange={(value) => setFormState((current) => ({ ...current, routingVisibility: value as RoutingVisibility }))}
                options={[
                  { value: "direct", label: t("providers.routingVisibilityDirect") },
                  { value: "explicit_only", label: t("providers.routingVisibilityExplicitOnly") },
                ]}
              />
              <FieldDescription>{t("providers.routingVisibilityHint")}</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="pane-system-prompt">{t("providers.systemPromptLabel")}</FieldLabel>
              <Textarea
                id="pane-system-prompt"
                rows={3}
                value={formState.systemPrompt}
                onChange={(event) => setFormState((current) => ({ ...current, systemPrompt: event.target.value }))}
              />
              <FieldDescription>{t("providers.systemPromptHint")}</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="pane-extra-fields">{t("providers.extraFieldsLabel")}</FieldLabel>
              <Textarea
                id="pane-extra-fields"
                rows={2}
                value={formState.extraFieldsJson}
                onChange={(event) => setFormState((current) => ({ ...current, extraFieldsJson: event.target.value }))}
                placeholder='{"vendor": "internal"}'
                className="text-xs"
              />
              <FieldDescription>{t("providers.extraFieldsHint")}</FieldDescription>
            </Field>
          </FieldGroup>

          {/* Bottom: save */}
          <div className="flex items-center justify-end border-t border-border pt-4">
            <Button type="submit" size="sm" disabled={submitPending}>
              {submitPending ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        </div>
      </form>
    )
  }

  return (
    <>
      <div className="flex h-full flex-col">
        {providers.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Server />
              </EmptyMedia>
              <EmptyTitle>{t("providers.emptyTitle")}</EmptyTitle>
              <EmptyDescription>
                {t("providers.emptyDescription")}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button type="button" size="sm" onClick={openCreateDialog}>
                <Plus data-icon="inline-start" />
                {t("providers.createChannel")}
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <div className="grid min-h-[calc(100vh-9rem)] flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[1fr_1.05fr]">
            {/* Channel list */}
            <div className="flex min-h-0 flex-col border-b border-border lg:border-b-0 lg:border-r">
              <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3">
                <span className="text-[13px] text-muted-foreground">
                  共 <b className="font-mono font-semibold text-foreground">{displayedProviders.length}</b> 个渠道 · {providerStats.enabledCount} {t("common.enabled")}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="outline"
                    title={t("providers.testAll")}
                    onClick={testAllProviders}
                    disabled={testingAll || providers.length === 0}
                  >
                    <RefreshCw className={testingAll ? "animate-spin" : ""} />
                  </Button>
                  <Button type="button" size="icon-sm" variant="outline" title={t("providers.exportConfigButton")} onClick={handleExportConfig}>
                    <Download />
                  </Button>
                  <Button type="button" size="icon-sm" variant="outline" title={t("providers.importConfigButton")} onClick={handleImportConfig}>
                    <Upload />
                  </Button>
                  <Button type="button" size="sm" onClick={openCreateDialog}>
                    <Plus data-icon="inline-start" />
                    {t("providers.addChannel")}
                  </Button>
                </div>
              </div>
              <div className="flex items-center gap-2 border-b border-border px-5 py-2.5">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="搜索渠道、URL、模型..."
                    className="h-8 bg-card pl-8 text-xs"
                  />
                </div>
                <Select value={kindFilter} onValueChange={setKindFilter}>
                  <SelectTrigger className="h-8 w-[6rem] bg-card text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectGroup>
                    <SelectItem value="all">{t("providers.filterKindAll")}</SelectItem>
                    <SelectItem value="builtin">{t("providers.filterKindBuiltin")}</SelectItem>
                    <SelectItem value="custom">{t("providers.filterKindCustom")}</SelectItem>
                  </SelectGroup></SelectContent>
                </Select>
                <Select value={typeFilter} onValueChange={setTypeFilter}>
                  <SelectTrigger className="h-8 w-[5.5rem] bg-card text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectGroup>
                    <SelectItem value="all">全部类型</SelectItem>
                    <SelectItem value="openai">OpenAI</SelectItem>
                    <SelectItem value="anthropic">Anthropic</SelectItem>
                  </SelectGroup></SelectContent>
                </Select>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="h-8 w-[5.5rem] bg-card text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectGroup>
                    <SelectItem value="all">全部状态</SelectItem>
                    <SelectItem value="enabled">{t("common.enabled")}</SelectItem>
                    <SelectItem value="disabled">{t("common.disabled")}</SelectItem>
                  </SelectGroup></SelectContent>
                </Select>
              </div>
              <div className="flex flex-1 flex-col overflow-auto">
                {displayedProviders.length === 0 ? (
                  <div className="flex h-full min-h-[200px] items-center justify-center text-xs text-muted-foreground">
                    {t("common.noData")}
                  </div>
                ) : (
                  displayedProviders.map((provider) => {
                    const selected =
                      dialogOpen && dialogMode === "edit" && activeProvider?.channelName === provider.channelName
                    const testResult = testResults.get(provider.channelName)
                    const eps = getProviderEndpointList(provider)
                    const kind: ProviderChannelKind =
                      provider.channelKind ??
                      (eps.some((ep) => matchPreset(ep.type, ep.targetBaseUrl, builtinPresets)) ? "builtin" : "custom")
                    const quotaState = quotaMap.get(provider.channelName)
                    return (
                      <button
                        type="button"
                        key={provider.channelName}
                        onClick={() => void openEditDialog(provider)}
                        className={cn(
                          "block w-full border-b border-l-[3px] border-border/60 px-5 py-4 text-left transition-colors",
                          selected ? "border-l-primary bg-accent/50" : "border-l-transparent hover:bg-accent/30",
                          !provider.enabled && "opacity-60",
                        )}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ background: provider.enabled ? "var(--lrs-success)" : "var(--lrs-faint)" }}
                          />
                          <span className="text-[14px] font-bold">{provider.channelName}</span>
                          <span
                            className={cn(
                              "px-1.5 py-0.5 text-[10px] font-semibold",
                              kind === "builtin"
                                ? "border border-primary/30 bg-accent text-accent-foreground"
                                : "border border-border bg-muted text-muted-foreground",
                            )}
                          >
                            {kind === "builtin"
                              ? `${t("providers.builtinBadge")}${provider.builtinProviderLabel ? ` · ${provider.builtinProviderLabel}` : ""}`
                              : t("providers.customBadge")}
                          </span>
                          {eps.map((ep) => (
                            <span
                              key={ep.type}
                              className="bg-accent px-2 py-0.5 text-[10.5px] font-semibold text-accent-foreground"
                            >
                              {typeLabels[ep.type] ?? ep.type}
                            </span>
                          ))}
                          {provider.routingVisibility === "explicit_only" ? (
                            <span className="rounded-md bg-muted px-2 py-0.5 text-[10.5px] font-semibold text-muted-foreground">
                              backend-only
                            </span>
                          ) : null}
                          {provider.pricingConfig?.billingMode === "actual" ? (
                            <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[10.5px] font-semibold text-foreground">
                              {provider.pricingConfig.preferUpstreamCost
                                ? `${t("providers.billingBadgeActual")} · ${t("providers.billingBadgeUpstream")}`
                                : provider.pricingConfig.discountMultiplier !== 1
                                  ? `${t("providers.billingBadgeActual")} ${provider.pricingConfig.discountMultiplier}x`
                                  : t("providers.billingBadgeActual")}
                            </span>
                          ) : null}
                          {testResult ? (
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              title={testResult.message}
                              style={{ background: testResult.status === "ok" ? "var(--lrs-success)" : "var(--lrs-danger)" }}
                            />
                          ) : null}
                          <span className="ml-auto font-mono text-[11px] text-muted-foreground">priority {provider.priority}</span>
                        </div>
                        <div className="mt-1.5 flex flex-col gap-0.5 font-mono text-[11px] text-muted-foreground">
                          {eps.map((ep) => (
                            <div key={ep.type} className="truncate">
                              {eps.length > 1 ? (
                                <span className="mr-1.5 inline-block text-[10px] uppercase opacity-70">
                                  {ep.type}
                                </span>
                              ) : null}
                              {ep.targetBaseUrl}
                            </div>
                          ))}
                        </div>
                        {provider.supportsQuota ? (
                          <ProviderInlineQuotaStrip state={quotaState} />
                        ) : null}
                        {provider.models.length ? (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {provider.models.slice(0, 4).map((m) => (
                              <span
                                key={m.model}
                                className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                              >
                                {m.model}
                              </span>
                            ))}
                            {provider.models.length > 4 ? (
                              <span className="text-[10px] text-muted-foreground">+{provider.models.length - 4}</span>
                            ) : null}
                          </div>
                        ) : null}
                      </button>
                    )
                  })
                )}
              </div>
            </div>
            {/* Edit pane */}
            <div className="flex min-h-0 flex-col overflow-auto">{renderEditPane()}</div>
          </div>
        )}
      </div>

      {/* 新增渠道弹窗 — Design: LRS Clear 风格五 */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-[600px]">
          <DialogHeader className="flex-row items-center gap-3 space-y-0 border-b border-border px-7 py-5">
            <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px] bg-accent text-[17px] font-bold text-primary">
              +
            </span>
            <div className="flex flex-col gap-0.5">
              <DialogTitle className="text-base font-extrabold">{t("providers.createDialogTitle")}</DialogTitle>
              <DialogDescription className="text-[11.5px] text-muted-foreground">
                {t("providers.createDialogSubtitle")}
              </DialogDescription>
            </div>
          </DialogHeader>

          <form className="flex flex-col" onSubmit={handleSubmit}>
            <div className="flex max-h-[70vh] flex-col gap-[18px] overflow-y-auto px-7 py-6">
              {formError ? (
                <Alert variant="destructive">
                  <AlertTitle>{t("common.saveFailed")}</AlertTitle>
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              ) : null}

              <Field>
                <FieldLabel>{t("providers.channelKindLabel")}</FieldLabel>
                <SegmentedToggle
                  value={formState.channelKind}
                  onChange={(value) => {
                    const nextKind = value as ProviderChannelKind
                    if (nextKind === "builtin") {
                      const chosen =
                        (formState.builtinProvider
                          ? builtinPresets.find((p) => p.id === formState.builtinProvider)
                          : null) ?? builtinPresets[0]
                      if (chosen) {
                        setFormState((current) => {
                          const nextEps = endpointsFromPreset(chosen, current.endpoints)
                          return {
                            ...current,
                            channelKind: "builtin",
                            builtinProvider: chosen.id,
                            type: nextEps[0]!.type,
                            targetBaseUrl: nextEps[0]!.targetBaseUrl,
                            endpoints: nextEps,
                            channelName: current.channelName.trim() ? current.channelName : chosen.suggestedName,
                            authHeader: "auto",
                            autoSyncModels: chosen.defaultAutoSyncModels ?? current.autoSyncModels,
                            claudeCodeCompat: chosen.capabilities?.claudeCodeCompat ? current.claudeCodeCompat : false,
                            preferUpstreamCost: Boolean(chosen.capabilities?.upstreamCostReporting),
                          }
                        })
                      }
                    } else {
                      setFormState((current) => ({
                        ...current,
                        channelKind: "custom",
                        builtinProvider: null,
                        claudeCodeCompat: false,
                        targetBaseUrl: matchPreset(current.type, current.targetBaseUrl, builtinPresets) ? "" : current.targetBaseUrl,
                        endpoints: current.endpoints.map((ep) => ({
                          ...ep,
                          targetBaseUrl: matchPreset(ep.type, ep.targetBaseUrl, builtinPresets) ? "" : ep.targetBaseUrl,
                        })),
                      }))
                    }
                  }}
                  options={[
                    { value: "builtin", label: t("providers.channelKindBuiltin") },
                    { value: "custom", label: t("providers.channelKindCustom") },
                  ]}
                />
              </Field>

              {formState.channelKind === "builtin" ? (
                <BuiltinChannelPicker
                  presets={builtinPresets}
                  selectedId={formState.builtinProvider}
                  onPick={(preset) =>
                    setFormState((current) => {
                      const previousPreset = builtinPresets.find((p) => p.id === current.builtinProvider)
                      const shouldReplaceName =
                        !current.channelName.trim() ||
                        (previousPreset && current.channelName.trim() === previousPreset.suggestedName)
                      const nextEps = endpointsFromPreset(preset, current.endpoints)
                      return {
                        ...current,
                        channelKind: "builtin",
                        builtinProvider: preset.id,
                        type: nextEps[0]!.type,
                        targetBaseUrl: nextEps[0]!.targetBaseUrl,
                        endpoints: nextEps,
                        channelName: shouldReplaceName ? preset.suggestedName : current.channelName,
                        authHeader: "auto",
                        autoSyncModels: preset.defaultAutoSyncModels ?? false,
                        claudeCodeCompat: preset.capabilities?.claudeCodeCompat ? current.claudeCodeCompat : false,
                        preferUpstreamCost: Boolean(preset.capabilities?.upstreamCostReporting),
                      }
                    })
                  }
                />
              ) : null}

              <div className="grid gap-4 sm:grid-cols-3">
                <Field className="sm:col-span-2">
                  <FieldLabel htmlFor="create-channel-name">{t("providers.channelNameLabel")}</FieldLabel>
                  <Input
                    id="create-channel-name"
                    value={formState.channelName}
                    placeholder={t("providers.createChannelNamePlaceholder")}
                    onChange={(event) => setFormState((current) => ({ ...current, channelName: event.target.value }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="create-priority">{t("providers.priorityLabel")}</FieldLabel>
                  <Input
                    id="create-priority"
                    inputMode="numeric"
                    value={formState.priority}
                    onChange={(event) => setFormState((current) => ({ ...current, priority: event.target.value }))}
                  />
                </Field>
              </div>

              <ProtocolEndpointsEditor
                idPrefix="create"
                endpoints={formState.endpoints}
                builtinPreset={builtinPresets.find((p) => p.id === formState.builtinProvider) ?? null}
                presetLocked={presetLocked}
                onChange={(nextEndpoints) =>
                  setFormState((current) => ({
                    ...current,
                    endpoints: nextEndpoints,
                    type: nextEndpoints[0]?.type ?? current.type,
                    targetBaseUrl: nextEndpoints[0]?.targetBaseUrl ?? current.targetBaseUrl,
                  }))
                }
              />

              <Field>
                <FieldLabel htmlFor="create-auth-value">{t("providers.credentialLabel")}</FieldLabel>
                <div className="relative">
                  <Input
                    id="create-auth-value"
                    type={showApiKey ? "text" : "password"}
                    value={formState.apiKey}
                    placeholder={t("providers.createApiKeyPlaceholder")}
                    onChange={(event) => setFormState((current) => ({ ...current, apiKey: event.target.value, apiKeyDirty: true, clearAuth: false }))}
                    className="pr-8"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                    onClick={() => setShowApiKey((v) => !v)}
                    aria-label={showApiKey ? t("providers.hideApiKey") : t("providers.showApiKey")}
                  >
                    {showApiKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </Field>

              <Field>
                <FieldLabel>{t("providers.modelsLabel")}</FieldLabel>
                <div className="flex flex-wrap items-center gap-1.5">
                  {formState.models.filter((r) => r.model.trim() !== "").map((row) => (
                    <span
                      key={row.id}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary px-2.5 py-1 text-xs text-foreground"
                    >
                      {row.model}
                      <button
                        type="button"
                        className="text-muted-foreground transition-colors hover:text-destructive"
                        onClick={() => removeModelRow(row.id)}
                        aria-label={t("providers.removeModel")}
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  {formState.models.filter((r) => r.model.trim() !== "").length === 0 ? (
                    <span className="rounded-lg border border-border bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
                      {t("providers.createModelsHint")}
                    </span>
                  ) : null}
                  <div className="flex items-center gap-1">
                    <input
                      className="w-28 rounded-md border border-dashed border-input bg-transparent px-2.5 py-1 text-xs text-muted-foreground outline-none placeholder:text-muted-foreground/50 focus:ring-0"
                      placeholder={t("providers.addButton")}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault()
                          const target = event.target as HTMLInputElement
                          if (target.value.trim()) {
                            setFormState((current) => ({ ...current, models: [...current.models, createModelRow({ model: target.value.trim() } as ProviderModelInfo)] }))
                            target.value = ""
                          }
                        }
                      }}
                    />
                    <Button type="button" variant="ghost" size="sm" onClick={() => void openSyncDialog()} disabled={!formState.targetBaseUrl.trim()}>
                      <Download data-icon="inline-start" />
                      {t("providers.syncButton")}
                    </Button>
                  </div>
                </div>
              </Field>

              {formState.endpoints.some((ep) => ep.type === "openai") ? (
                <Field>
                  <FieldLabel>{t("providers.responsesModeLabel")}</FieldLabel>
                  <SegmentedToggle
                    value={formState.responsesMode}
                    onChange={(value) => setFormState((current) => ({ ...current, responsesMode: value as OpenAiResponsesMode }))}
                    options={[
                      { value: "native", label: t("providers.responsesModeNative") },
                      { value: "chat_compat", label: t("providers.responsesModeChatCompat") },
                      { value: "disabled", label: t("providers.responsesModeDisabled") },
                    ]}
                  />
                </Field>
              ) : null}

              {showClaudeCodeCompat ? (
                <Field>
                  <FieldLabel>{t("providers.claudeCodeCompatLabel")}</FieldLabel>
                  <div className="flex items-start gap-2 rounded-[10px] border border-input bg-muted/30 px-3 py-2">
                    <Checkbox
                      id="create-claude-code-compat"
                      checked={formState.claudeCodeCompat}
                      onCheckedChange={(checked) =>
                        setFormState((current) => ({ ...current, claudeCodeCompat: checked === true }))
                      }
                      className="mt-0.5"
                    />
                    <label htmlFor="create-claude-code-compat" className="cursor-pointer select-none">
                      <span className="block text-[13px] font-medium text-foreground">
                        {t("providers.claudeCodeCompatCheckboxLabel")}
                      </span>
                      <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">
                        {t("providers.claudeCodeCompatHint")}
                      </span>
                    </label>
                  </div>
                </Field>
              ) : null}

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  className="relative h-6 w-[42px] rounded-full transition-colors"
                  style={{ background: createEnabled ? "var(--primary)" : "var(--muted)" }}
                  onClick={() => setCreateEnabled((v) => !v)}
                  aria-label={t("providers.createEnabledHint")}
                >
                  <span
                    className="absolute top-[3px] h-[18px] w-[18px] rounded-full bg-white transition-all"
                    style={{ [createEnabled ? "right" : "left"]: "3px" } as React.CSSProperties}
                  />
                </button>
                <span className="text-[13px] text-muted-foreground">{t("providers.createEnabledHint")}</span>
              </div>
            </div>

            <DialogFooter className="border-t border-border px-7 py-4">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={submitPending}>
                {submitPending ? t("providers.saving") : t("providers.createChannel")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 测试弹窗 */}
      <Dialog open={testDialogOpen} onOpenChange={setTestDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("providers.testDialogTitle", { name: testDialogProvider?.channelName })}</DialogTitle>
            <DialogDescription>
              {t("providers.testDialogDesc")}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4">
            <Field>
              <FieldLabel>{t("providers.selectModel")}</FieldLabel>
              <Select
                value={testDialogModel}
                onValueChange={setTestDialogModel}
              >
                <SelectTrigger>
                  <SelectValue placeholder={t("providers.selectModelPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {testDialogProvider?.models.map((m) => (
                      <SelectItem key={m.model} value={m.model}>
                        {m.model}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {testDialogProvider?.models.length === 0 && (
                <FieldDescription className="text-destructive">
                  {t("providers.noModelsConfigured")}
                </FieldDescription>
              )}
            </Field>

            {testDialogResult && (
              <div className="flex flex-col gap-3">
                <Alert variant={testDialogResult.status === "ok" ? "default" : "destructive"}>
                  <AlertTitle>
                    {testDialogResult.status === "ok" ? t("providers.testSuccess") : t("providers.testFailed")}
                  </AlertTitle>
                  <AlertDescription className="flex items-center justify-between">
                    <span>{testDialogResult.message}</span>
                    <span className="text-muted-foreground">
                      {testDialogResult.model && `${testDialogResult.model} • `}
                      {testDialogResult.latencyMs}ms
                    </span>
                  </AlertDescription>
                </Alert>

                {testDialogResult.rawResponse ? (
                  <div className="flex flex-col gap-2">
                    <span className="text-sm font-medium">{t("providers.rawResponse")}</span>
                    <ScrollArea className="h-75 rounded-md border bg-muted/30 p-3">
                      <JsonViewer data={testDialogResult.rawResponse} defaultExpanded />
                    </ScrollArea>
                  </div>
                ) : null}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setTestDialogOpen(false)}
            >
              {t("common.close")}
            </Button>
            <Button
              type="button"
              onClick={handleTestDialogTest}
              disabled={testDialogLoading || !testDialogModel || testDialogProvider?.models.length === 0}
            >
              <RefreshCw
                data-icon="inline-start"
                className={testDialogLoading ? "animate-spin" : ""}
              />
              {testDialogLoading ? t("common.testing") + "..." : t("providers.startTest")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认对话框 */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("providers.deleteDialogTitle")}</DialogTitle>
            <DialogDescription>
              {t("providers.deleteDialogDesc", { name: deleteDialogProvider?.channelName })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteDialogOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleDeleteProvider}
              disabled={deletePending}
            >
              {deletePending ? t("common.deleting") : t("common.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 同步上游模型弹窗 */}
      <Dialog open={syncDialogOpen} onOpenChange={setSyncDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("providers.syncDialogTitle")}</DialogTitle>
            <DialogDescription>
              {t("providers.syncDialogDesc")}
            </DialogDescription>
          </DialogHeader>

          {syncLoading ? (
            <div className="flex flex-col gap-2 py-2">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <RefreshCw className="size-4 animate-spin" />
                {t("providers.syncLoading")}
              </div>
            </div>
          ) : syncError ? (
            <Alert variant="destructive">
              <AlertTitle>{t("providers.syncFailed")}</AlertTitle>
              <AlertDescription>{syncError}</AlertDescription>
            </Alert>
          ) : syncModels.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("providers.syncEmpty")}</p>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{t("providers.syncCount", { total: syncModels.length, selected: syncSelected.size })}</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-foreground transition-colors"
                    onClick={() => setSyncSelected(new Set(syncModels.map((m) => m.id)))}
                  >
                    {t("common.selectAll")}
                  </button>
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-foreground transition-colors"
                    onClick={() => setSyncSelected(new Set())}
                  >
                    {t("common.clear")}
                  </button>
                </div>
              </div>
              <ScrollArea className="h-72 rounded-md border">
                <div className="flex flex-col divide-y">
                  {syncModels.map((m) => {
                    const alreadyExists = formState.models.some(
                      (r) => r.model.trim() === m.id
                    )
                    return (
                      <label
                        key={m.id}
                        className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/50 transition-colors"
                      >
                        <Checkbox
                          checked={syncSelected.has(m.id)}
                          onCheckedChange={(checked) => {
                            setSyncSelected((prev) => {
                              const next = new Set(prev)
                              if (checked) next.add(m.id)
                              else next.delete(m.id)
                              return next
                            })
                          }}
                        />
                        <span className="font-mono text-xs flex-1">{m.id}</span>
                        {alreadyExists && (
                          <span className="text-xs text-muted-foreground">{t("common.alreadyExists")}</span>
                        )}
                      </label>
                    )
                  })}
                </div>
              </ScrollArea>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSyncDialogOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              onClick={handleSyncConfirm}
              disabled={syncLoading || syncSelected.size === 0}
            >
              {t("providers.addSelectedModels")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 配置导入/导出弹窗 */}
      <Dialog open={configDialogOpen} onOpenChange={setConfigDialogOpen}>
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {configDialogMode === "import" ? t("providers.importConfigTitle") : t("providers.exportConfigTitle")}
            </DialogTitle>
            <DialogDescription>
              {configDialogMode === "import" ? t("providers.importConfigDesc") : t("providers.exportConfigDesc")}
            </DialogDescription>
          </DialogHeader>

          <div className="flex min-h-0 flex-col gap-3">
            {configError ? (
              <Alert variant="destructive">
                <AlertTitle>{t("common.errorOccurred")}</AlertTitle>
                <AlertDescription>{configError}</AlertDescription>
              </Alert>
            ) : null}

            <Field className="min-h-0 flex-1">
              <FieldLabel htmlFor="provider-config-json">{t("providers.configJsonLabel")}</FieldLabel>
              <Textarea
                id="provider-config-json"
                value={configJson}
                onChange={(e) => setConfigJson(e.target.value)}
                readOnly={configDialogMode === "export"}
                rows={12}
                className="h-[min(52dvh,28rem)] min-h-40 resize-none overflow-auto font-mono text-xs [field-sizing:fixed]"
                placeholder={configDialogMode === "import" ? t("providers.importConfigPlaceholder") : undefined}
              />
            </Field>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfigDialogOpen(false)}>
              {t("common.close")}
            </Button>
            {configDialogMode === "import" ? (
              <Button
                type="button"
                onClick={async () => {
                  setConfigError("")
                  try {
                    const trimmed = configJson.trim()
                    if (!trimmed) {
                      throw new Error(t("providers.importConfigEmpty"))
                    }
                    const parsed = JSON.parse(trimmed)
                    if (parsed.version !== 1) {
                      throw new Error(t("providers.importConfigVersionMismatch", { version: parsed.version ?? "unknown" }))
                    }
                    if (!Array.isArray(parsed.providers)) {
                      throw new Error(t("providers.importConfigInvalid"))
                    }
                    // 逐个创建 provider
                    for (const p of parsed.providers) {
                      const payload: ProviderMutationPayload = {
                        channelName: p.channelName,
                        ...(p.builtinProvider !== undefined ? { builtinProvider: p.builtinProvider } : {}),
                        type: p.type,
                        targetBaseUrl: p.targetBaseUrl,
                        ...(Array.isArray(p.endpoints) && p.endpoints.length > 0 ? { endpoints: p.endpoints } : {}),
                        systemPrompt: p.systemPrompt ?? null,
                        models: p.models ?? [],
                        priority: p.priority ?? 0,
                        responsesMode:
                          (Array.isArray(p.endpoints) ? p.endpoints.some((ep: any) => ep.type === "openai") : p.type === "openai")
                            ? (p.responsesMode ?? "native")
                            : null,
                        extraFields: p.extraFields ?? null,
                        auth: p.auth ?? null,
                        // 导出里带了启用状态，导入时别把禁用渠道又打开。
                        enabled: p.enabled !== false,
                      }
                      await createProvider(payload)
                    }
                    await loadProviders()
                    setConfigDialogOpen(false)
                  } catch (err) {
                    setConfigError(err instanceof Error ? err.message : String(err))
                  }
                }}
                disabled={!configJson.trim()}
              >
                <Import data-icon="inline-start" />
                {t("providers.importConfigConfirm")}
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => {
                  navigator.clipboard
                    .writeText(configJson)
                    .then(() => toast.success(t("common.copied")))
                    .catch(() => toast.error(t("common.copyFailed")))
                }}
              >
                <Copy data-icon="inline-start" />
                {t("providers.copyExportConfig")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ProvidersPageSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader className="flex flex-col gap-2">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-96" />
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex gap-2">
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-5 w-20" />
          </div>
          <Skeleton className="h-20 w-full" />
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <Card key={index}>
            <CardHeader className="flex flex-col gap-3">
              <Skeleton className="h-5 w-36" />
              <Skeleton className="h-4 w-full" />
              <div className="flex gap-2">
                <Skeleton className="h-5 w-18" />
                <Skeleton className="h-5 w-18" />
                <Skeleton className="h-5 w-16" />
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex gap-2">
                <Skeleton className="h-5 w-20" />
                <Skeleton className="h-5 w-24" />
              </div>
              <Separator />
              <div className="flex gap-1.5">
                <Skeleton className="h-5 w-28" />
                <Skeleton className="h-5 w-24" />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  )
}
