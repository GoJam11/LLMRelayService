import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Combobox, type ComboboxOption } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  fetchModelAliases,
  fetchModels,
  fetchProviders,
  sendPlaygroundChat,
} from "@/features/dashboard/api"
import {
  consumePlaygroundResponse,
  mergePlaygroundUsage,
  type PlaygroundProtocol,
  type PlaygroundUsage,
} from "@/features/dashboard/lib/playground-stream"
import type { GatewayModel, ModelAlias, ProviderInfo } from "@/features/dashboard/types"
import { cn } from "@/lib/utils"

type TargetMode = "route" | "channel_model"

type PlaygroundTurn = {
  id: string
  role: "user" | "assistant"
  content: string
  reasoning?: string
  streaming?: boolean
  stopped?: boolean
  error?: string
  status?: number
  requestId?: string | null
  responseModel?: string
  finishReason?: string
  ttftMs?: number | null
  durationMs?: number | null
  usage?: PlaygroundUsage
  rawText?: string
  targetLabel?: string
  protocol?: PlaygroundProtocol
}

function makeTurnId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function dedupeModels(items: GatewayModel[]): GatewayModel[] {
  const seen = new Map<string, GatewayModel>()
  for (const m of items) {
    const key = `${m.channelName}\u0000${m.id}`
    const existing = seen.get(key)
    if (!existing) {
      seen.set(key, {
        ...m,
        protocols: m.protocols && m.protocols.length > 0 ? [...m.protocols] : [m.type],
      })
    } else {
      const protos = existing.protocols ?? [existing.type]
      if (!protos.includes(m.type)) protos.push(m.type)
      existing.protocols = protos
    }
  }
  return Array.from(seen.values())
}

function getModelSupportedProtocols(model: GatewayModel | undefined): PlaygroundProtocol[] {
  if (!model) return ["openai", "anthropic"]
  if (model.protocols && model.protocols.length > 0) return model.protocols
  return [model.type]
}

function getProviderSupportedProtocols(provider: ProviderInfo | undefined): PlaygroundProtocol[] {
  if (!provider) return ["openai", "anthropic"]
  if (provider.endpoints && provider.endpoints.length > 0) {
    return Array.from(new Set(provider.endpoints.map((ep) => ep.type)))
  }
  return [provider.type]
}

export function PlaygroundPage({
  onUnauthorized,
  onViewRequestDetail,
}: {
  onUnauthorized: () => void
  onViewRequestDetail: (requestId: string) => void
}) {
  const { t } = useTranslation()

  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [models, setModels] = useState<GatewayModel[]>([])
  const [aliases, setAliases] = useState<ModelAlias[]>([])
  const [loadingTargets, setLoadingTargets] = useState(false)

  const [targetMode, setTargetMode] = useState<TargetMode>("route")
  const [selectedChannel, setSelectedChannel] = useState("")
  const [selectedModel, setSelectedModel] = useState("")
  const [protocol, setProtocol] = useState<PlaygroundProtocol>("openai")
  const [systemPrompt, setSystemPrompt] = useState("")
  const [stream, setStream] = useState(true)
  const [temperature, setTemperature] = useState("")
  const [maxTokens, setMaxTokens] = useState("")
  const [extraParamsJson, setExtraParamsJson] = useState("")
  const [configError, setConfigError] = useState("")

  const [turns, setTurns] = useState<PlaygroundTurn[]>([])
  const [composer, setComposer] = useState("")
  const [isSending, setIsSending] = useState(false)
  const [showRaw, setShowRaw] = useState(false)
  const [expandedThinkingIds, setExpandedThinkingIds] = useState<Set<string>>(new Set())
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)

  const loadTargets = useCallback(async () => {
    setLoadingTargets(true)
    try {
      const [modelsRes, aliasesRes, providersRes] = await Promise.all([
        fetchModels(),
        fetchModelAliases(),
        fetchProviders(),
      ])
      const unified = modelsRes.items ?? dedupeModels([...modelsRes.openai, ...modelsRes.anthropic])
      const enabledProviders = (providersRes.providers ?? []).filter((p) => p.enabled !== false)
      const enabledAliases = (aliasesRes.aliases ?? []).filter((a) => a.enabled !== false)

      setModels(unified)
      setAliases(enabledAliases)
      setProviders(enabledProviders)

      setSelectedChannel((prev) => {
        if (prev && enabledProviders.some((p) => p.channelName === prev)) return prev
        return enabledProviders[0]?.channelName ?? ""
      })
      setSelectedModel((prev) => {
        if (prev) return prev
        return enabledAliases[0]?.alias ?? unified[0]?.id ?? ""
      })
    } catch (err) {
      if (err instanceof Error && err.message === "unauthorized") {
        onUnauthorized()
      }
    } finally {
      setLoadingTargets(false)
    }
  }, [onUnauthorized])

  useEffect(() => {
    void loadTargets()
    return () => {
      abortRef.current?.abort()
    }
  }, [loadTargets])

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" })
  }, [turns])

  const routeOptions = useMemo<ComboboxOption[]>(() => {
    const opts: ComboboxOption[] = []
    const seen = new Set<string>()
    for (const a of aliases) {
      if (seen.has(a.alias)) continue
      seen.add(a.alias)
      opts.push({
        value: a.alias,
        label: `${a.alias} (${t("playground.aliasTag")})`,
      })
    }
    const pureIds = Array.from(new Set(models.map((m) => m.id))).sort((a, b) => a.localeCompare(b))
    for (const id of pureIds) {
      if (seen.has(id)) continue
      seen.add(id)
      opts.push({
        value: id,
        label: id,
      })
    }
    return opts
  }, [aliases, models, t])

  const channelModels = useMemo(() => {
    if (!selectedChannel) return []
    return models.filter((m) => m.channelName === selectedChannel)
  }, [models, selectedChannel])

  const channelModelOptions = useMemo<ComboboxOption[]>(
    () => channelModels.map((m) => ({ value: m.id, label: m.id })),
    [channelModels],
  )

  const activeProvider = useMemo(
    () => providers.find((p) => p.channelName === selectedChannel),
    [providers, selectedChannel],
  )

  const activeChannelModel = useMemo(
    () => channelModels.find((m) => m.id === selectedModel),
    [channelModels, selectedModel],
  )

  const allowedProtocols = useMemo<PlaygroundProtocol[]>(() => {
    if (targetMode === "route") return ["openai", "anthropic"]
    if (activeChannelModel) return getModelSupportedProtocols(activeChannelModel)
    return getProviderSupportedProtocols(activeProvider)
  }, [activeChannelModel, activeProvider, targetMode])

  useEffect(() => {
    if (!allowedProtocols.includes(protocol) && allowedProtocols[0]) {
      setProtocol(allowedProtocols[0])
    }
  }, [allowedProtocols, protocol])

  const handleSelectChannel = (channelName: string) => {
    setSelectedChannel(channelName)
    const firstModel = models.find((m) => m.channelName === channelName)
    if (firstModel) {
      setSelectedModel(firstModel.id)
      const protos = getModelSupportedProtocols(firstModel)
      if (!protos.includes(protocol) && protos[0]) setProtocol(protos[0])
    }
  }

  const handleSwitchTargetMode = (mode: TargetMode) => {
    setTargetMode(mode)
    setConfigError("")
    if (mode === "channel_model") {
      const ch = selectedChannel || providers[0]?.channelName || ""
      setSelectedChannel(ch)
      const chModels = models.filter((m) => m.channelName === ch)
      if (chModels.length > 0 && !chModels.some((m) => m.id === selectedModel)) {
        setSelectedModel(chModels[0]!.id)
      }
    } else if (!selectedModel) {
      setSelectedModel(aliases[0]?.alias ?? models[0]?.id ?? "")
    }
  }

  const latestAssistantRaw = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i]
      if (turn?.role === "assistant" && turn.rawText) return turn.rawText
    }
    return ""
  }, [turns])

  const toggleThinking = (turnId: string) => {
    setExpandedThinkingIds((prev) => {
      const next = new Set(prev)
      if (next.has(turnId)) next.delete(turnId)
      else next.add(turnId)
      return next
    })
  }

  const handleCopy = async (turnId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(turnId)
      window.setTimeout(() => setCopiedId((cur) => (cur === turnId ? null : cur)), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  const handleStop = () => {
    abortRef.current?.abort()
  }

  const handleSend = async (promptOverride?: string) => {
    const content = (promptOverride ?? composer).trim()
    if (!content || isSending) return
    setConfigError("")

    const modelTrimmed = selectedModel.trim()
    if (!modelTrimmed) {
      setConfigError(t("playground.modelPlaceholder"))
      return
    }
    if (targetMode === "channel_model" && !selectedChannel) {
      setConfigError(t("playground.channelPlaceholder"))
      return
    }

    let extraParams: Record<string, unknown> | undefined
    const rawExtra = extraParamsJson.trim()
    if (rawExtra) {
      try {
        const parsed = JSON.parse(rawExtra)
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setConfigError(t("playground.extraParamsInvalid"))
          return
        }
        extraParams = parsed as Record<string, unknown>
      } catch {
        setConfigError(t("playground.extraParamsInvalid"))
        return
      }
    }

    let parsedTemp: number | undefined
    if (temperature.trim()) {
      const n = Number(temperature.trim())
      if (!Number.isFinite(n) || n < 0 || n > 2) {
        setConfigError("Temperature must be between 0 and 2")
        return
      }
      parsedTemp = n
    }

    let parsedMaxTokens: number | undefined
    if (maxTokens.trim()) {
      const n = Number(maxTokens.trim())
      if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
        setConfigError("Max Tokens must be a positive integer")
        return
      }
      parsedMaxTokens = n
    }

    const historyMessages = turns
      .filter((turn) => !turn.error && turn.content.trim().length > 0)
      .map((turn) => ({ role: turn.role, content: turn.content }))
    const outboundMessages = [...historyMessages, { role: "user" as const, content }]

    const userTurn: PlaygroundTurn = {
      id: makeTurnId(),
      role: "user",
      content,
    }
    const assistantId = makeTurnId()
    const targetLabel =
      targetMode === "channel_model" ? `${selectedChannel} / ${modelTrimmed}` : modelTrimmed
    const assistantPlaceholder: PlaygroundTurn = {
      id: assistantId,
      role: "assistant",
      content: "",
      reasoning: "",
      streaming: true,
      targetLabel,
      protocol,
    }

    setTurns((prev) => [...prev, userTurn, assistantPlaceholder])
    if (promptOverride === undefined) setComposer("")
    setIsSending(true)

    const controller = new AbortController()
    abortRef.current = controller
    const startedAt = performance.now()
    let ttftMs: number | null = null

    try {
      const response = await sendPlaygroundChat(
        {
          targetMode,
          ...(targetMode === "channel_model" ? { channelName: selectedChannel } : {}),
          model: modelTrimmed,
          protocol,
          stream,
          ...(systemPrompt.trim() ? { system: systemPrompt.trim() } : {}),
          messages: outboundMessages,
          ...(parsedTemp !== undefined ? { temperature: parsedTemp } : {}),
          ...(parsedMaxTokens !== undefined ? { max_tokens: parsedMaxTokens } : {}),
          ...(extraParams ? { extraParams } : {}),
        },
        controller.signal,
      )

      const result = await consumePlaygroundResponse(response, protocol, {
        onFirstToken: () => {
          ttftMs = Math.round(performance.now() - startedAt)
          setTurns((prev) =>
            prev.map((turn) => (turn.id === assistantId ? { ...turn, ttftMs } : turn)),
          )
        },
        onDelta: (delta) => {
          if (delta.reasoningDelta) {
            setExpandedThinkingIds((prev) => {
              if (prev.has(assistantId)) return prev
              const next = new Set(prev)
              next.add(assistantId)
              return next
            })
          }
          setTurns((prev) =>
            prev.map((turn) => {
              if (turn.id !== assistantId) return turn
              return {
                ...turn,
                content: turn.content + (delta.contentDelta ?? ""),
                reasoning: (turn.reasoning ?? "") + (delta.reasoningDelta ?? ""),
                responseModel: delta.responseModel ?? turn.responseModel,
                finishReason: delta.finishReason ?? turn.finishReason,
                usage: mergePlaygroundUsage(turn.usage, delta.usage),
                ...(delta.errorMessage ? { error: delta.errorMessage } : {}),
              }
            }),
          )
        },
        onRawText: (rawText) => {
          setTurns((prev) =>
            prev.map((turn) => (turn.id === assistantId ? { ...turn, rawText } : turn)),
          )
        },
      })

      const durationMs = Math.round(performance.now() - startedAt)
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === assistantId
            ? {
                ...turn,
                streaming: false,
                status: result.status,
                requestId: result.requestId,
                ttftMs,
                durationMs,
                ...(result.error ? { error: result.error } : {}),
              }
            : turn,
        ),
      )
    } catch (err) {
      const durationMs = Math.round(performance.now() - startedAt)
      if (err instanceof Error && err.message === "unauthorized") {
        onUnauthorized()
        return
      }
      const aborted = err instanceof Error && err.name === "AbortError"
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === assistantId
            ? {
                ...turn,
                streaming: false,
                stopped: aborted,
                ttftMs,
                durationMs,
                ...(!aborted
                  ? { error: err instanceof Error ? err.message : String(err) }
                  : {}),
              }
            : turn,
        ),
      )
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
      }
      setIsSending(false)
    }
  }

  const starters = [
    t("playground.starterOk"),
    t("playground.starterCache"),
    t("playground.starterCode"),
  ]

  const activeTargetSummary =
    targetMode === "channel_model" && selectedChannel
      ? `${selectedChannel} / ${selectedModel || "--"}`
      : selectedModel || "--"

  return (
    <div className="grid h-full min-h-0 grid-cols-1 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      {/* Left configuration sidebar */}
      <Card className="flex min-h-0 flex-col overflow-hidden">
        <CardHeader className="shrink-0 border-b border-border pb-4">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-4 w-4 text-lrs-success" />
              {t("playground.title")}
            </CardTitle>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={loadingTargets}
              onClick={() => void loadTargets()}
            >
              <RefreshCw data-icon="inline-start" className={loadingTargets ? "animate-spin" : ""} />
              {t("playground.refreshTargets")}
            </Button>
          </div>
          <CardDescription className="text-xs leading-relaxed">
            {t("playground.description")}
          </CardDescription>
        </CardHeader>

        <CardContent className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-4">
          {configError ? (
            <Alert variant="destructive">
              <AlertTitle>{t("common.error", "Error")}</AlertTitle>
              <AlertDescription className="text-xs">{configError}</AlertDescription>
            </Alert>
          ) : null}

          <Field>
            <FieldLabel>{t("playground.targetModeLabel")}</FieldLabel>
            <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-input text-xs">
              <button
                type="button"
                onClick={() => handleSwitchTargetMode("route")}
                className={cn(
                  "h-9 px-2 transition-colors",
                  targetMode === "route"
                    ? "bg-primary font-semibold text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("playground.targetModeRoute")}
              </button>
              <button
                type="button"
                onClick={() => handleSwitchTargetMode("channel_model")}
                className={cn(
                  "h-9 border-l border-input px-2 transition-colors",
                  targetMode === "channel_model"
                    ? "bg-primary font-semibold text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("playground.targetModeChannelModel")}
              </button>
            </div>
          </Field>

          {targetMode === "channel_model" ? (
            <Field>
              <FieldLabel>{t("playground.channelLabel")}</FieldLabel>
              <Select value={selectedChannel} onValueChange={handleSelectChannel}>
                <SelectTrigger className="w-full text-xs">
                  <SelectValue placeholder={t("playground.channelPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {providers.map((p) => (
                      <SelectItem key={p.channelName} value={p.channelName}>
                        {p.channelName}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          ) : null}

          <Field>
            <FieldLabel>{t("playground.modelLabel")}</FieldLabel>
            <Combobox
              options={targetMode === "channel_model" ? channelModelOptions : routeOptions}
              value={selectedModel}
              onChange={(val) => {
                if (val) setSelectedModel(val)
              }}
              placeholder={t("playground.modelPlaceholder")}
              searchPlaceholder={t("playground.modelPlaceholder")}
              className="h-9 text-xs font-mono"
            />
            <Input
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              placeholder={t("playground.modelPlaceholder")}
              className="h-8 font-mono text-xs"
            />
            {routeOptions.length === 0 && targetMode === "route" ? (
              <FieldDescription>{t("playground.noTargetsHint")}</FieldDescription>
            ) : null}
          </Field>

          <Field>
            <FieldLabel>{t("playground.protocolLabel")}</FieldLabel>
            <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-input text-xs">
              {(["openai", "anthropic"] as PlaygroundProtocol[]).map((proto, index) => {
                const supported = allowedProtocols.includes(proto)
                const active = protocol === proto
                return (
                  <button
                    key={proto}
                    type="button"
                    disabled={!supported}
                    onClick={() => setProtocol(proto)}
                    className={cn(
                      "h-8 px-2 transition-colors",
                      index > 0 && "border-l border-input",
                      active
                        ? "bg-primary font-semibold text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                      !supported && "cursor-not-allowed opacity-40",
                    )}
                  >
                    {proto === "openai" ? "OpenAI" : "Anthropic"}
                  </button>
                )
              })}
            </div>
          </Field>

          <Separator />

          <Field>
            <FieldLabel htmlFor="playground-system">{t("playground.systemPromptLabel")}</FieldLabel>
            <Textarea
              id="playground-system"
              rows={3}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder={t("playground.systemPromptPlaceholder")}
              className="text-xs"
            />
          </Field>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
            <label htmlFor="playground-stream" className="cursor-pointer text-xs font-medium text-foreground">
              {t("playground.streamLabel")}
            </label>
            <Switch
              id="playground-stream"
              checked={stream}
              onCheckedChange={setStream}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="playground-temp">{t("playground.temperatureLabel")}</FieldLabel>
              <Input
                id="playground-temp"
                inputMode="decimal"
                placeholder="auto"
                value={temperature}
                onChange={(e) => setTemperature(e.target.value)}
                className="h-8 font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="playground-max-tokens">{t("playground.maxTokensLabel")}</FieldLabel>
              <Input
                id="playground-max-tokens"
                inputMode="numeric"
                placeholder={protocol === "anthropic" ? "4096" : "auto"}
                value={maxTokens}
                onChange={(e) => setMaxTokens(e.target.value)}
                className="h-8 font-mono text-xs"
              />
            </Field>
          </div>

          <Field>
            <FieldLabel htmlFor="playground-extra-params">{t("playground.extraParamsLabel")}</FieldLabel>
            <Textarea
              id="playground-extra-params"
              rows={3}
              value={extraParamsJson}
              onChange={(e) => setExtraParamsJson(e.target.value)}
              placeholder={t("playground.extraParamsPlaceholder")}
              className="font-mono text-xs"
            />
          </Field>
        </CardContent>
      </Card>

      {/* Right chat workspace */}
      <Card className="flex min-h-0 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Badge variant="outline" className="max-w-[320px] truncate font-mono text-[11px]">
              {activeTargetSummary}
            </Badge>
            <Badge variant="secondary" className="text-[10.5px]">
              {protocol === "openai" ? "OpenAI" : "Anthropic"}
            </Badge>
            {stream ? (
              <Badge variant="outline" className="text-[10.5px] font-normal text-muted-foreground">
                SSE
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!latestAssistantRaw}
              onClick={() => setShowRaw((v) => !v)}
            >
              <Code2 data-icon="inline-start" />
              {showRaw ? t("playground.hideRaw") : t("playground.rawResponse")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={turns.length === 0 || isSending}
              onClick={() => {
                setTurns([])
                setShowRaw(false)
              }}
            >
              <RotateCcw data-icon="inline-start" />
              {t("playground.clearChat")}
            </Button>
          </div>
        </div>

        {/* Message feed */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 lg:px-6">
          {turns.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-muted/40">
                <Sparkles className="h-5 w-5 text-lrs-success" />
              </div>
              <div className="max-w-md space-y-1">
                <h2 className="text-base font-semibold text-foreground">{t("playground.emptyTitle")}</h2>
                <p className="text-xs leading-relaxed text-muted-foreground">{t("playground.emptyDesc")}</p>
              </div>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {starters.map((prompt) => (
                  <Button
                    key={prompt}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isSending}
                    onClick={() => void handleSend(prompt)}
                  >
                    {prompt}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto flex max-w-3xl flex-col gap-5">
              {turns.map((turn) => {
                if (turn.role === "user") {
                  return (
                    <div key={turn.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl bg-primary px-4 py-2.5 text-sm leading-relaxed text-primary-foreground whitespace-pre-wrap break-words">
                        {turn.content}
                      </div>
                    </div>
                  )
                }

                const thinkingOpen = expandedThinkingIds.has(turn.id)
                const hasThinking = Boolean(turn.reasoning && turn.reasoning.trim().length > 0)

                return (
                  <div key={turn.id} className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      <span className="font-semibold text-foreground">
                        {turn.responseModel || turn.targetLabel || "Assistant"}
                      </span>
                      {turn.streaming ? (
                        <span className="inline-flex items-center gap-1 text-lrs-success">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          streaming
                        </span>
                      ) : null}
                      {turn.stopped ? (
                        <Badge variant="outline" className="text-[10px]">
                          {t("playground.stoppedByUser")}
                        </Badge>
                      ) : null}
                    </div>

                    {hasThinking ? (
                      <div className="overflow-hidden rounded-lg border border-border bg-muted/30">
                        <button
                          type="button"
                          onClick={() => toggleThinking(turn.id)}
                          className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[11.5px] font-medium text-muted-foreground hover:text-foreground"
                        >
                          {thinkingOpen ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                          <span>{t("playground.thinkingLabel")}</span>
                        </button>
                        {thinkingOpen ? (
                          <div className="border-t border-border/70 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
                            {turn.reasoning}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {turn.error ? (
                      <Alert variant="destructive">
                        <AlertTitle>{turn.status ? `HTTP ${turn.status}` : t("common.error", "Error")}</AlertTitle>
                        <AlertDescription className="text-xs whitespace-pre-wrap break-words">
                          {turn.error}
                        </AlertDescription>
                      </Alert>
                    ) : null}

                    {turn.content || turn.streaming ? (
                      <div className="rounded-xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-foreground whitespace-pre-wrap break-words">
                        {turn.content}
                        {turn.streaming ? (
                          <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-foreground/70 align-middle" />
                        ) : null}
                      </div>
                    ) : null}

                    {!turn.streaming ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
                          {turn.status != null ? (
                            <Badge
                              variant={turn.status >= 200 && turn.status < 300 ? "secondary" : "destructive"}
                              className="px-1.5 py-0 text-[10px]"
                            >
                              {turn.status}
                            </Badge>
                          ) : null}
                          {turn.ttftMs != null ? <span>TTFT {turn.ttftMs}ms</span> : null}
                          {turn.durationMs != null ? <span>{turn.durationMs}ms</span> : null}
                          {turn.usage?.inputTokens != null || turn.usage?.outputTokens != null ? (
                            <span>
                              In {turn.usage.inputTokens ?? 0} / Out {turn.usage.outputTokens ?? 0}
                            </span>
                          ) : null}
                          {turn.usage?.cachedTokens ? (
                            <span>{t("playground.cachedLabel", { count: turn.usage.cachedTokens })}</span>
                          ) : null}
                          {turn.usage?.upstreamCost != null ? (
                            <span>${turn.usage.upstreamCost.toFixed(6)}</span>
                          ) : null}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {turn.content ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              onClick={() => void handleCopy(turn.id, turn.content)}
                            >
                              {copiedId === turn.id ? (
                                <Check data-icon="inline-start" />
                              ) : (
                                <Copy data-icon="inline-start" />
                              )}
                              {copiedId === turn.id ? t("playground.copied") : t("playground.copy")}
                            </Button>
                          ) : null}
                          {turn.requestId ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() => onViewRequestDetail(turn.requestId!)}
                            >
                              <ExternalLink data-icon="inline-start" />
                              {t("playground.viewLog")}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {/* Optional raw inspector */}
        {showRaw && latestAssistantRaw ? (
          <div className="max-h-52 shrink-0 overflow-auto border-t border-border bg-muted/30 px-4 py-3">
            <pre className="font-mono text-[11px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-all">
              {latestAssistantRaw}
            </pre>
          </div>
        ) : null}

        {/* Composer */}
        <div className="shrink-0 border-t border-border bg-card p-3">
          <div className="flex items-end gap-2">
            <Textarea
              rows={2}
              value={composer}
              onChange={(e) => setComposer(e.target.value)}
              placeholder={t("playground.composerPlaceholder")}
              className="min-h-[52px] flex-1 resize-none text-sm"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleSend()
                }
              }}
            />
            {isSending ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="shrink-0"
                onClick={handleStop}
              >
                <Square data-icon="inline-start" />
                {t("playground.stop")}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                className="shrink-0"
                disabled={!composer.trim() || !selectedModel.trim()}
                onClick={() => void handleSend()}
              >
                <Send data-icon="inline-start" />
                {t("playground.send")}
              </Button>
            )}
          </div>
        </div>
      </Card>
    </div>
  )
}
