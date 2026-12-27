import { useEffect, useMemo, useState } from "react"
import { BookOpen, RefreshCw, Search, Terminal, Wifi } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { PageHeader } from "@/components/ui/page-header"
import { TableRowActions } from "@/components/patterns"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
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
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { JsonViewer } from "@/components/ui/json-viewer"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { fetchModels, testProvider, updateModelMetadata } from "@/features/dashboard/api"
import type {
  ConsoleModelPricing,
  GatewayModel,
  ModelPricingBillingMode,
  ParameterMergeMode,
  TestProviderResult,
} from "@/features/dashboard/types"
import {
  convertDisplayAmountToUsd,
  convertUsdToDisplayAmount,
  getCurrencySymbol,
  useCurrency,
} from "@/lib/currency"

function formatContext(context?: number) {
  if (!context) return "--"
  if (context >= 1000) return `${(context / 1000).toLocaleString("en-US")}K`
  return String(context)
}

function formatPrice(price?: number) {
  if (price === undefined || price === null) return "--"
  const amount = convertUsdToDisplayAmount(price)
  const symbol = getCurrencySymbol()
  if (amount > 0 && amount < 1) return `${symbol}${Number(amount.toFixed(4))}`
  return `${symbol}${amount.toFixed(2)}`
}

function getModelProtocols(model: GatewayModel): Array<"openai" | "anthropic"> {
  if (model.protocols && model.protocols.length > 0) return model.protocols
  return [model.type]
}

function dedupeFallbackModels(openai: GatewayModel[], anthropic: GatewayModel[]): GatewayModel[] {
  const map = new Map<string, GatewayModel>()
  for (const m of [...openai, ...anthropic]) {
    const key = `${m.channelName}\u0000${m.id}`
    const existing = map.get(key)
    if (!existing) {
      map.set(key, { ...m, protocols: [m.type], channelProtocols: [m.type] })
    } else {
      const protos = existing.protocols ?? [existing.type]
      if (!protos.includes(m.type)) {
        protos.push(m.type)
      }
      existing.protocols = protos
      existing.channelProtocols = [...protos]
    }
  }
  return Array.from(map.values())
}

function ModelTable({
  models,
  onTest,
  onEdit,
}: {
  models: GatewayModel[]
  onTest: (model: GatewayModel) => void
  onEdit: (model: GatewayModel) => void
}) {
  const { t } = useTranslation()
  if (models.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t("models.noModelsTitle")}</EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <EmptyDescription>{t("models.noModelsDesc")}</EmptyDescription>
        </EmptyContent>
      </Empty>
    )
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("models.unifiedTitle")}</TableHead>
          <TableHead>{t("models.protocolsCol")}</TableHead>
          <TableHead>{t("models.paramsCol")}</TableHead>
          <TableHead>{t("models.contextLength")}</TableHead>
          <TableHead>{t("models.billingModeLabel")}</TableHead>
          <TableHead>{t("models.inputPrice")}</TableHead>
          <TableHead>{t("models.outputPrice")}</TableHead>
          <TableHead>{t("models.cacheReadPrice")}</TableHead>
          <TableHead>{t("models.cacheWritePrice")}</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {models.map((model) => {
          const protocols = getModelProtocols(model)
          const paramCount = model.defaultParams ? Object.keys(model.defaultParams).length : 0
          return (
            <TableRow key={`${model.channelName}:${model.id}`}>
              <TableCell>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="font-normal">
                    {model.channelName}
                  </Badge>
                  <span className="text-muted-foreground">/</span>
                  <span className="font-mono text-xs text-foreground">{model.id}</span>
                </div>
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  {protocols.map((proto) => (
                    <span
                      key={proto}
                      className="bg-accent px-1.5 py-0.5 text-[10.5px] font-semibold text-accent-foreground"
                    >
                      {proto === "anthropic" ? "Anthropic" : "OpenAI"}
                    </span>
                  ))}
                </div>
              </TableCell>
              <TableCell>
                {paramCount > 0 ? (
                  <Badge
                    variant={model.paramMode === "override" ? "default" : "secondary"}
                    className="font-mono text-[10.5px]"
                  >
                    {model.paramMode === "override"
                      ? t("models.paramModeShortOverride")
                      : t("models.paramModeShortDefault")}{" "}
                    ({paramCount})
                  </Badge>
                ) : (
                  <span className="text-xs text-muted-foreground">--</span>
                )}
              </TableCell>
              <TableCell className="text-muted-foreground">
                <span>{formatContext(model.context)}</span>
                {model.override?.context != null && (
                  <Badge variant="secondary" className="ml-2 text-xs">
                    {t("models.manualBadge")}
                  </Badge>
                )}
              </TableCell>
              <TableCell>
                {(() => {
                  const isActual = model.effectiveBillingMode === "actual"
                  const mult = model.effectiveDiscountMultiplier ?? 1
                  const label = isActual
                    ? model.actualSource === "upstream"
                      ? `${t("models.billingModeShortActual")} · ${t("models.billingSourceUpstream")}`
                      : model.actualSource === "model_actual_override"
                        ? `${t("models.billingModeShortActual")} · ${t("models.billingSourceOverride")}`
                        : mult !== 1
                          ? `${t("models.billingModeShortActual")} ${mult}x`
                          : t("models.billingModeShortActual")
                    : t("models.billingModeShortList")
                  return (
                    <Badge variant={isActual ? "default" : "outline"} className="text-[10.5px] font-normal">
                      {label}
                    </Badge>
                  )
                })()}
              </TableCell>
              <TableCell className="text-muted-foreground tabular-nums">
                <div>
                  <span>{formatPrice(model.pricing?.input)}</span>
                  {model.override?.pricing && (
                    <Badge variant="secondary" className="ml-2 text-xs">
                      {t("models.manualBadge")}
                    </Badge>
                  )}
                </div>
                {model.effectiveBillingMode === "actual" &&
                model.listPricing?.input != null &&
                model.pricing?.input != null &&
                Math.abs(model.listPricing.input - model.pricing.input) > 1e-9 ? (
                  <div className="text-[10.5px] text-muted-foreground/75">
                    {t("models.billingModeShortList")} {formatPrice(model.listPricing.input)}
                  </div>
                ) : null}
              </TableCell>
              <TableCell className="text-muted-foreground tabular-nums">{formatPrice(model.pricing?.output)}</TableCell>
              <TableCell className="text-muted-foreground tabular-nums">{formatPrice(model.pricing?.cache_read)}</TableCell>
              <TableCell className="text-muted-foreground tabular-nums">{formatPrice(model.pricing?.cache_write)}</TableCell>
              <TableCell className="text-right">
                <TableRowActions>
                  <TableRowActions.Action
                    icon={<Wifi data-icon="inline-start" />}
                    label={t("common.test")}
                    onClick={() => onTest(model)}
                  />
                  <TableRowActions.Edit onClick={() => onEdit(model)} />
                </TableRowActions>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

type ModelMetadataDraft = {
  context: string
  input: string
  output: string
  cacheRead: string
  cacheWrite: string
  billingMode: ModelPricingBillingMode
  discountMultiplier: string
  actualInput: string
  actualOutput: string
  actualCacheRead: string
  actualCacheWrite: string
  protocols: Array<"openai" | "anthropic">
  defaultParamsJson: string
  paramMode: ParameterMergeMode
}

type ParsedModelMetadataDraft = {
  context: number | null
  pricing: Partial<ConsoleModelPricing> | null
  billingMode: ModelPricingBillingMode | null
  discountMultiplier: number | null
  actualPricing: Partial<ConsoleModelPricing> | null
  defaultParams: Record<string, unknown> | null
}

function numberToDraft(value: number | undefined): string {
  return value == null ? "" : String(value)
}

function priceToDraft(value: number | undefined): string {
  if (value == null) return ""
  return String(Number(convertUsdToDisplayAmount(value).toFixed(6)))
}

function createMetadataDraft(model: GatewayModel): ModelMetadataDraft {
  const pricing = model.override?.pricing ?? model.listPricing ?? model.pricing
  const actualPricing = model.override?.actualPricing
  const protocols = getModelProtocols(model)
  return {
    context: numberToDraft(model.override?.context ?? model.context),
    input: priceToDraft(pricing?.input),
    output: priceToDraft(pricing?.output),
    cacheRead: priceToDraft(pricing?.cache_read),
    cacheWrite: priceToDraft(pricing?.cache_write),
    billingMode: model.override?.billingMode ?? "inherit",
    discountMultiplier: numberToDraft(model.override?.discountMultiplier),
    actualInput: priceToDraft(actualPricing?.input),
    actualOutput: priceToDraft(actualPricing?.output),
    actualCacheRead: priceToDraft(actualPricing?.cache_read),
    actualCacheWrite: priceToDraft(actualPricing?.cache_write),
    protocols: [...protocols],
    defaultParamsJson:
      model.defaultParams && Object.keys(model.defaultParams).length > 0
        ? JSON.stringify(model.defaultParams, null, 2)
        : "",
    paramMode: model.paramMode ?? "default",
  }
}

function parseOptionalNumber(
  value: string,
  label: string,
  t: (key: string, options?: Record<string, unknown>) => string,
  options: { integer?: boolean; min?: number } = {},
): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const numeric = Number(trimmed)
  if (!Number.isFinite(numeric)) {
    throw new Error(t("models.validationNumber", { label }))
  }
  if (options.integer && !Number.isInteger(numeric)) {
    throw new Error(t("models.validationInteger", { label }))
  }
  if (options.min != null && numeric < options.min) {
    throw new Error(t("models.validationMin", { label, min: options.min }))
  }
  return numeric
}

function buildPricingDraftFromFields(
  fields: { input: string; output: string; cacheRead: string; cacheWrite: string },
  t: (key: string, options?: Record<string, unknown>) => string,
): Partial<ConsoleModelPricing> | null {
  const pricing = {
    input: parseOptionalNumber(fields.input, t("models.inputPrice"), t, { min: 0 }),
    output: parseOptionalNumber(fields.output, t("models.outputPrice"), t, { min: 0 }),
    cache_read: parseOptionalNumber(fields.cacheRead, t("models.cacheReadPrice"), t, { min: 0 }),
    cache_write: parseOptionalNumber(fields.cacheWrite, t("models.cacheWritePrice"), t, { min: 0 }),
  }
  if (pricing.input == null && pricing.output == null && pricing.cache_read == null && pricing.cache_write == null) {
    return null
  }
  if (pricing.input == null || pricing.output == null) {
    throw new Error(t("models.customPricingRequired"))
  }
  return {
    ...(pricing.input != null ? { input: convertDisplayAmountToUsd(pricing.input) } : {}),
    ...(pricing.output != null ? { output: convertDisplayAmountToUsd(pricing.output) } : {}),
    ...(pricing.cache_read != null ? { cache_read: convertDisplayAmountToUsd(pricing.cache_read) } : {}),
    ...(pricing.cache_write != null ? { cache_write: convertDisplayAmountToUsd(pricing.cache_write) } : {}),
  }
}

function parseParamsJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error("defaultParams must be a valid JSON object")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("defaultParams must be a JSON object")
  }
  return Object.keys(parsed as Record<string, unknown>).length > 0
    ? (parsed as Record<string, unknown>)
    : null
}

function parseMetadataDraft(
  draft: ModelMetadataDraft,
  t: (key: string, options?: Record<string, unknown>) => string,
): ParsedModelMetadataDraft {
  const context = parseOptionalNumber(draft.context, t("models.contextLength"), t, { integer: true, min: 1 })
  const pricing = buildPricingDraftFromFields(
    { input: draft.input, output: draft.output, cacheRead: draft.cacheRead, cacheWrite: draft.cacheWrite },
    t,
  )
  const actualPricing = buildPricingDraftFromFields(
    {
      input: draft.actualInput,
      output: draft.actualOutput,
      cacheRead: draft.actualCacheRead,
      cacheWrite: draft.actualCacheWrite,
    },
    t,
  )
  const discountMultiplier = parseOptionalNumber(
    draft.discountMultiplier,
    t("models.discountMultiplierLabel"),
    t,
    { min: 0 },
  )
  const billingMode: ModelPricingBillingMode | null = draft.billingMode === "inherit" ? null : draft.billingMode
  const defaultParams = parseParamsJson(draft.defaultParamsJson)
  return { context, pricing, billingMode, discountMultiplier, actualPricing, defaultParams }
}

function LoadingSkeleton() {
  return (
    <div className="space-y-3 p-4">
      {Array.from({ length: 6 }).map((_, i) => (
        <Skeleton key={i} className="h-8 w-full" />
      ))}
    </div>
  )
}

export function ModelsPage({
  onUnauthorized,
  embedded = false,
}: {
  onUnauthorized: () => void
  embedded?: boolean
}) {
  const { t } = useTranslation()
  useCurrency()
  const [models, setModels] = useState<GatewayModel[] | null>(null)
  const [searchQuery, setSearchQuery] = useState("")
  const [channelFilter, setChannelFilter] = useState("all")
  const [protocolFilter, setProtocolFilter] = useState<"all" | "openai" | "anthropic">("all")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const [testDialogOpen, setTestDialogOpen] = useState(false)
  const [testDialogModel, setTestDialogModel] = useState<GatewayModel | null>(null)
  const [testDialogProtocol, setTestDialogProtocol] = useState<"openai" | "anthropic">("openai")
  const [testDialogResult, setTestDialogResult] = useState<TestProviderResult | null>(null)
  const [testDialogLoading, setTestDialogLoading] = useState(false)
  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [editDialogModel, setEditDialogModel] = useState<GatewayModel | null>(null)
  const [editDraft, setEditDraft] = useState<ModelMetadataDraft>({
    context: "",
    input: "",
    output: "",
    cacheRead: "",
    cacheWrite: "",
    billingMode: "inherit",
    discountMultiplier: "",
    actualInput: "",
    actualOutput: "",
    actualCacheRead: "",
    actualCacheWrite: "",
    protocols: ["openai"],
    defaultParamsJson: "",
    paramMode: "default",
  })
  const [editError, setEditError] = useState("")
  const [savingMetadata, setSavingMetadata] = useState(false)

  const loadModels = async () => {
    setLoading(true)
    try {
      const data = await fetchModels()
      const unified = data.items ?? dedupeFallbackModels(data.openai, data.anthropic)
      setModels(unified)
      setError("")
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message === "unauthorized") {
        onUnauthorized()
        return
      }
      setError(message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadModels()
  }, [])

  const channelOptions = useMemo(() => {
    if (!models) return []
    return Array.from(new Set(models.map((m) => m.channelName))).sort((a, b) => a.localeCompare(b))
  }, [models])

  const filteredModels = useMemo(() => {
    if (!models) return []
    const q = searchQuery.trim().toLowerCase()
    return models.filter((model) => {
      const protos = getModelProtocols(model)
      if (channelFilter !== "all" && model.channelName !== channelFilter) return false
      if (protocolFilter !== "all" && !protos.includes(protocolFilter)) return false
      if (q && !`${model.channelName}/${model.id}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [models, searchQuery, channelFilter, protocolFilter])

  const openTestDialog = async (model: GatewayModel) => {
    const firstProto = getModelProtocols(model)[0] ?? model.type
    setTestDialogModel(model)
    setTestDialogProtocol(firstProto)
    setTestDialogResult(null)
    setTestDialogOpen(true)
    setTestDialogLoading(true)
    try {
      const result = await testProvider(model.channelName, model.id, firstProto)
      setTestDialogResult(result)
    } catch (err) {
      setTestDialogResult({
        status: "error",
        statusCode: 0,
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setTestDialogLoading(false)
    }
  }

  async function handleRetest(protoOverride?: "openai" | "anthropic") {
    if (!testDialogModel) return
    const targetProto = protoOverride ?? testDialogProtocol
    setTestDialogProtocol(targetProto)
    setTestDialogResult(null)
    setTestDialogLoading(true)
    try {
      const result = await testProvider(testDialogModel.channelName, testDialogModel.id, targetProto)
      setTestDialogResult(result)
    } catch (err) {
      setTestDialogResult({
        status: "error",
        statusCode: 0,
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setTestDialogLoading(false)
    }
  }

  const openEditDialog = (model: GatewayModel) => {
    setEditDialogModel(model)
    setEditDraft(createMetadataDraft(model))
    setEditError("")
    setEditDialogOpen(true)
  }

  const handleSaveMetadata = async () => {
    if (!editDialogModel) return
    setSavingMetadata(true)
    try {
      const parsedDraft = parseMetadataDraft(editDraft, t)
      const channelProtos = editDialogModel.channelProtocols ?? getModelProtocols(editDialogModel)
      const sendProtocols =
        channelProtos.length > 1
          ? editDraft.protocols.length === channelProtos.length
            ? null
            : editDraft.protocols
          : undefined
      const updated = await updateModelMetadata(editDialogModel.channelName, editDialogModel.id, {
        context: parsedDraft.context,
        pricing: parsedDraft.pricing,
        billingMode: parsedDraft.billingMode,
        discountMultiplier: parsedDraft.discountMultiplier,
        actualPricing: parsedDraft.actualPricing,
        ...(sendProtocols !== undefined ? { protocols: sendProtocols } : {}),
        defaultParams: parsedDraft.defaultParams,
        paramMode: parsedDraft.defaultParams ? editDraft.paramMode : null,
      })
      setModels((current) =>
        current?.map((model) =>
          model.channelName === updated.channelName && model.id === updated.id ? updated : model,
        ) ?? null,
      )
      setEditDialogOpen(false)
      setEditDialogModel(null)
      setEditError("")
      setError("")
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message === "unauthorized") {
        onUnauthorized()
        return
      }
      setEditError(message)
    } finally {
      setSavingMetadata(false)
    }
  }

  const totalCount = models?.length ?? 0

  return (
    <div className="flex flex-col gap-6">
      {!embedded ? (
        <PageHeader
          icon={BookOpen}
          title={t("models.title", "可用模型")}
          description={models !== null ? t("models.totalCount", { count: totalCount }) : undefined}
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void loadModels()}
            >
              <RefreshCw data-icon="inline-start" className={loading ? "animate-spin" : ""} />
              {t("common.refresh")}
            </Button>
          }
        />
      ) : (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void loadModels()}
          >
            <RefreshCw data-icon="inline-start" className={loading ? "animate-spin" : ""} />
            {t("common.refresh")}
          </Button>
        </div>
      )}

      {error && (
        <Alert variant="destructive">
          <AlertTitle>{t("common.loadFailed")}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* Endpoint reference */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-muted-foreground" />
            <CardTitle className="text-sm">{t("models.endpointsTitle")}</CardTitle>
          </div>
          <CardDescription>{t("models.endpointsDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="pb-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-foreground">{t("models.openaiProtocol")}</p>
              <div className="space-y-1">
                {["/openai/v1/chat/completions", "/openai/v1/responses", "/openai/v1/models"].map((path) => (
                  <code key={path} className="block rounded bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">
                    {path}
                  </code>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-foreground">{t("models.anthropicProtocol")}</p>
              <div className="space-y-1">
                {["/anthropic/v1/messages", "/anthropic/v1/messages/count_tokens", "/anthropic/v1/models"].map((path) => (
                  <code key={path} className="block rounded bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">
                    {path}
                  </code>
                ))}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Unified Channel / Model table */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <CardTitle>{t("models.unifiedTitle")}</CardTitle>
                {models !== null && <Badge variant="secondary">{filteredModels.length}</Badge>}
              </div>
              <CardDescription className="mt-1">{t("models.unifiedDesc")}</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-56">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t("models.filterSearchPlaceholder")}
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <Select value={channelFilter} onValueChange={setChannelFilter}>
                <SelectTrigger className="h-8 w-36 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">{t("models.filterAllChannels")}</SelectItem>
                    {channelOptions.map((ch) => (
                      <SelectItem key={ch} value={ch}>
                        {ch}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Select value={protocolFilter} onValueChange={(v) => setProtocolFilter(v as "all" | "openai" | "anthropic")}>
                <SelectTrigger className="h-8 w-32 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">{t("models.filterAllProtocols")}</SelectItem>
                    <SelectItem value="openai">OpenAI</SelectItem>
                    <SelectItem value="anthropic">Anthropic</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {models === null ? (
            <LoadingSkeleton />
          ) : (
            <ModelTable models={filteredModels} onTest={openTestDialog} onEdit={openEditDialog} />
          )}
        </CardContent>
      </Card>

      {/* 测试弹窗 */}
      <Dialog open={testDialogOpen} onOpenChange={setTestDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("models.testDialogTitle")}</DialogTitle>
            <DialogDescription>
              {t("models.testDialogDesc", { model: testDialogModel?.id, channel: testDialogModel?.channelName })}
            </DialogDescription>
          </DialogHeader>

          {testDialogModel && getModelProtocols(testDialogModel).length > 1 ? (
            <div className="flex items-center gap-2">
              {getModelProtocols(testDialogModel).map((proto) => (
                <Button
                  key={proto}
                  type="button"
                  size="xs"
                  variant={testDialogProtocol === proto ? "default" : "outline"}
                  disabled={testDialogLoading}
                  onClick={() => void handleRetest(proto)}
                >
                  {proto === "anthropic" ? "Anthropic" : "OpenAI"}
                </Button>
              ))}
            </div>
          ) : null}

          {testDialogLoading && !testDialogResult && (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <RefreshCw className="h-4 w-4 animate-spin" />
              {t("common.testing")}...
            </div>
          )}

          {testDialogResult && (
            <div className="flex flex-col gap-3">
              <Alert variant={testDialogResult.status === "ok" ? "default" : "destructive"}>
                <AlertTitle>
                  {testDialogResult.status === "ok" ? t("models.testSuccess") : t("models.testFailed")}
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
                  <span className="text-sm font-medium">{t("models.rawResponse")}</span>
                  <ScrollArea className="h-75 rounded-md border bg-muted/30 p-3">
                    <JsonViewer data={testDialogResult.rawResponse} defaultExpanded />
                  </ScrollArea>
                </div>
              ) : null}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setTestDialogOpen(false)}>
              {t("common.close")}
            </Button>
            {testDialogResult && (
              <Button type="button" onClick={() => void handleRetest()} disabled={testDialogLoading}>
                <RefreshCw data-icon="inline-start" className={testDialogLoading ? "animate-spin" : ""} />
                {testDialogLoading ? `${t("common.testing")}...` : t("models.retest")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 编辑弹窗 */}
      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("models.editDialogTitle")}</DialogTitle>
            <DialogDescription>
              {t("models.editDialogDesc", { model: editDialogModel?.id, channel: editDialogModel?.channelName })}
            </DialogDescription>
          </DialogHeader>
          {editError ? (
            <Alert variant="destructive">
              <AlertTitle>{t("common.saveFailed")}</AlertTitle>
              <AlertDescription>{editError}</AlertDescription>
            </Alert>
          ) : null}
          <FieldGroup className="grid gap-4 md:grid-cols-2">
            {(editDialogModel?.channelProtocols?.length ?? 0) > 1 ? (
              <Field className="md:col-span-2">
                <FieldLabel>{t("models.protocolsScopeLabel")}</FieldLabel>
                <div className="flex flex-wrap items-center gap-4">
                  {(editDialogModel?.channelProtocols ?? []).map((proto) => {
                    const checked = editDraft.protocols.includes(proto)
                    const isOnlyOne = checked && editDraft.protocols.length <= 1
                    return (
                      <label key={proto} className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={checked}
                          disabled={isOnlyOne}
                          onCheckedChange={(val) => {
                            setEditDraft((cur) => {
                              if (val === true) {
                                return cur.protocols.includes(proto)
                                  ? cur
                                  : { ...cur, protocols: [...cur.protocols, proto] }
                              }
                              if (cur.protocols.length <= 1) return cur
                              return { ...cur, protocols: cur.protocols.filter((p) => p !== proto) }
                            })
                          }}
                        />
                        <span>{proto === "anthropic" ? "Anthropic" : "OpenAI"}</span>
                      </label>
                    )
                  })}
                </div>
                <FieldDescription>{t("models.protocolsScopeHint")}</FieldDescription>
              </Field>
            ) : null}

            <Field>
              <FieldLabel htmlFor="model-context-override">{t("models.contextLength")}</FieldLabel>
              <FieldContent>
                <Input
                  id="model-context-override"
                  inputMode="numeric"
                  placeholder={t("models.emptyMeansAuto")}
                  value={editDraft.context}
                  onChange={(event) => setEditDraft((current) => ({ ...current, context: event.target.value }))}
                />
              </FieldContent>
            </Field>
            <Field className="md:col-span-2">
              <div className="text-xs font-semibold text-foreground/80">{t("models.listPricingSection")}</div>
            </Field>
            <Field>
              <FieldLabel htmlFor="model-input-price-override">{t("models.inputPrice")}</FieldLabel>
              <FieldContent>
                <Input
                  id="model-input-price-override"
                  inputMode="decimal"
                  placeholder={t("models.emptyMeansAuto")}
                  value={editDraft.input}
                  onChange={(event) => setEditDraft((current) => ({ ...current, input: event.target.value }))}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="model-output-price-override">{t("models.outputPrice")}</FieldLabel>
              <FieldContent>
                <Input
                  id="model-output-price-override"
                  inputMode="decimal"
                  placeholder={t("models.emptyMeansAuto")}
                  value={editDraft.output}
                  onChange={(event) => setEditDraft((current) => ({ ...current, output: event.target.value }))}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="model-cache-read-price-override">{t("models.cacheReadPrice")}</FieldLabel>
              <FieldContent>
                <Input
                  id="model-cache-read-price-override"
                  inputMode="decimal"
                  placeholder={t("models.emptyMeansAuto")}
                  value={editDraft.cacheRead}
                  onChange={(event) => setEditDraft((current) => ({ ...current, cacheRead: event.target.value }))}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="model-cache-write-price-override">{t("models.cacheWritePrice")}</FieldLabel>
              <FieldContent>
                <Input
                  id="model-cache-write-price-override"
                  inputMode="decimal"
                  placeholder={t("models.emptyMeansAuto")}
                  value={editDraft.cacheWrite}
                  onChange={(event) => setEditDraft((current) => ({ ...current, cacheWrite: event.target.value }))}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel>{t("models.billingModeLabel")}</FieldLabel>
              <Select
                value={editDraft.billingMode}
                onValueChange={(v) => setEditDraft((cur) => ({ ...cur, billingMode: v as ModelPricingBillingMode }))}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="inherit">{t("models.billingModeInherit")}</SelectItem>
                    <SelectItem value="list">{t("models.billingModeList")}</SelectItem>
                    <SelectItem value="actual">{t("models.billingModeActual")}</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="model-discount-multiplier">{t("models.discountMultiplierLabel")}</FieldLabel>
              <Input
                id="model-discount-multiplier"
                inputMode="decimal"
                placeholder={String(editDialogModel?.channelDiscountMultiplier ?? 1)}
                value={editDraft.discountMultiplier}
                onChange={(event) => setEditDraft((current) => ({ ...current, discountMultiplier: event.target.value }))}
              />
              <FieldDescription>
                {t("models.discountMultiplierHint", { rate: editDialogModel?.channelDiscountMultiplier ?? 1 })}
              </FieldDescription>
            </Field>
            <Field className="md:col-span-2">
              <div className="text-xs font-semibold text-foreground/80">{t("models.actualPricingSection")}</div>
            </Field>
            <Field>
              <FieldLabel htmlFor="model-actual-input-price">{t("models.inputPrice")}</FieldLabel>
              <Input
                id="model-actual-input-price"
                inputMode="decimal"
                placeholder={t("models.emptyMeansAuto")}
                value={editDraft.actualInput}
                onChange={(event) => setEditDraft((current) => ({ ...current, actualInput: event.target.value }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="model-actual-output-price">{t("models.outputPrice")}</FieldLabel>
              <Input
                id="model-actual-output-price"
                inputMode="decimal"
                placeholder={t("models.emptyMeansAuto")}
                value={editDraft.actualOutput}
                onChange={(event) => setEditDraft((current) => ({ ...current, actualOutput: event.target.value }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="model-actual-cache-read-price">{t("models.cacheReadPrice")}</FieldLabel>
              <Input
                id="model-actual-cache-read-price"
                inputMode="decimal"
                placeholder={t("models.emptyMeansAuto")}
                value={editDraft.actualCacheRead}
                onChange={(event) => setEditDraft((current) => ({ ...current, actualCacheRead: event.target.value }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="model-actual-cache-write-price">{t("models.cacheWritePrice")}</FieldLabel>
              <Input
                id="model-actual-cache-write-price"
                inputMode="decimal"
                placeholder={t("models.emptyMeansAuto")}
                value={editDraft.actualCacheWrite}
                onChange={(event) => setEditDraft((current) => ({ ...current, actualCacheWrite: event.target.value }))}
              />
            </Field>
            <Field>
              <FieldLabel>{t("models.paramModeLabel")}</FieldLabel>
              <Select
                value={editDraft.paramMode}
                onValueChange={(v) => setEditDraft((cur) => ({ ...cur, paramMode: v as ParameterMergeMode }))}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="default">{t("models.paramModeDefault")}</SelectItem>
                    <SelectItem value="override">{t("models.paramModeOverride")}</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field className="md:col-span-2">
              <FieldLabel htmlFor="model-default-params">{t("models.paramsLabel")}</FieldLabel>
              <Textarea
                id="model-default-params"
                rows={4}
                className="font-mono text-xs"
                placeholder={'{\n  "reasoning_effort": "medium"\n}'}
                value={editDraft.defaultParamsJson}
                onChange={(event) => setEditDraft((current) => ({ ...current, defaultParamsJson: event.target.value }))}
              />
              <FieldDescription>{t("models.paramsHint")}</FieldDescription>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditDialogOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={savingMetadata} onClick={() => void handleSaveMetadata()}>
              {savingMetadata ? t("common.saving") : t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
