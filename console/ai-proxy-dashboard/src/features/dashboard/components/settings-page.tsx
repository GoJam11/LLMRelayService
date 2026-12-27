import { useEffect, useRef, useState } from "react"
import { Clock, Database, Globe, Loader2, Palette, RefreshCw, Save, Trash2 } from "lucide-react"
import { useTranslation } from "react-i18next"

import { ConfirmDialog } from "@/components/patterns"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"
import {
  fetchGatewayCorsSettings,
  fetchGatewayTimeoutSettings,
  fetchRequestDetailStorageSettings,
  pruneRequestDetails,
  updateGatewayCorsSettings,
  updateGatewayTimeoutSettings,
  updateRequestDetailStorageSettings,
} from "@/features/dashboard/api"
import type {
  GatewayCorsSettingsPayload,
  GatewayTimeoutSettingsPayload,
  RequestDetailStorageLimit,
  RequestDetailStorageSettingsPayload,
  TimeoutLimit,
} from "@/features/dashboard/types"
import { formatBytes } from "@/features/dashboard/utils"

const BYTES_PER_GB = 1024 * 1024 * 1024

function bytesToGbText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0"
  const gb = bytes / BYTES_PER_GB
  return Number.isInteger(gb) ? String(gb) : String(Number(gb.toFixed(2)))
}

function parseGbToBytes(
  value: string,
  label: string,
  limit: RequestDetailStorageLimit,
  t: (key: string, options?: Record<string, unknown>) => string,
): number {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(t("settings.validationRequired", { label }))
  const gb = Number(trimmed)
  if (!Number.isFinite(gb) || gb < 0) {
    throw new Error(t("settings.validationNumber", { label }))
  }
  if (gb === 0) return 0
  const bytes = Math.round(gb * BYTES_PER_GB)
  if (bytes < limit.minPositiveBytes || bytes > limit.maxBytes) {
    throw new Error(
      t("settings.detailStorageValidationRange", {
        label,
        min: bytesToGbText(limit.minPositiveBytes),
        max: bytesToGbText(limit.maxBytes),
      }),
    )
  }
  return bytes
}

type TimeoutFormState = {
  defaultFirstByteTimeoutSeconds: string
  streamFirstByteTimeoutSeconds: string
  imageFirstByteTimeoutSeconds: string
  responseIdleTimeoutSeconds: string
}

type SectionId = "upstream" | "records" | "cors"

function secondsText(ms: number): string {
  const seconds = ms / 1000
  return Number.isInteger(seconds) ? String(seconds) : String(Number(seconds.toFixed(3)))
}

function toForm(settings: GatewayTimeoutSettingsPayload): TimeoutFormState {
  return {
    defaultFirstByteTimeoutSeconds: secondsText(settings.defaultFirstByteTimeoutMs),
    streamFirstByteTimeoutSeconds: secondsText(settings.streamFirstByteTimeoutMs),
    imageFirstByteTimeoutSeconds: secondsText(settings.imageFirstByteTimeoutMs),
    responseIdleTimeoutSeconds: secondsText(settings.responseIdleTimeoutMs),
  }
}

function parseSeconds(
  value: string,
  label: string,
  limit: TimeoutLimit,
  t: (key: string, options?: Record<string, unknown>) => string,
): number {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(t("settings.validationRequired", { label }))
  const seconds = Number(trimmed)
  if (!Number.isFinite(seconds)) throw new Error(t("settings.validationNumber", { label }))
  const ms = Math.round(seconds * 1000)
  if (ms < limit.minMs || ms > limit.maxMs) {
    throw new Error(
      t("settings.validationRange", {
        label,
        min: secondsText(limit.minMs),
        max: secondsText(limit.maxMs),
      }),
    )
  }
  return ms
}

function SettingRow({
  label,
  desc,
  value,
  onChange,
  limit,
}: {
  label: string
  desc: string
  value: string
  onChange: (value: string) => void
  limit: TimeoutLimit
}) {
  const { t } = useTranslation()
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
      <div className="min-w-0">
        <div className="text-[13.5px] font-semibold text-foreground">{label}</div>
        <div className="mt-0.5 text-[11.5px] text-muted-foreground">{desc}</div>
      </div>
      <div className="relative w-[132px] shrink-0">
        <Input
          type="number"
          min={secondsText(limit.minMs)}
          max={secondsText(limit.maxMs)}
          step="1"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="pr-9 font-mono tabular-nums"
        />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
          {t("settings.secondsSuffix")}
        </span>
      </div>
    </div>
  )
}

function parseMaxRecords(
  value: string,
  label: string,
  limit: RequestDetailStorageLimit,
  t: (key: string, options?: Record<string, unknown>) => string,
): number {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(t("settings.validationRequired", { label }))
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
    throw new Error(
      t("settings.maxRecordsValidationRange", {
        label,
        min: limit.minPositiveRecords.toLocaleString(),
        max: limit.maxRecords.toLocaleString(),
      }),
    )
  }
  if (parsed === 0) return 0
  if (parsed < limit.minPositiveRecords || parsed > limit.maxRecords) {
    throw new Error(
      t("settings.maxRecordsValidationRange", {
        label,
        min: limit.minPositiveRecords.toLocaleString(),
        max: limit.maxRecords.toLocaleString(),
      }),
    )
  }
  return parsed
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-primary">{children}</div>
  )
}

function SectionNavItem({
  icon,
  label,
  count,
  active,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  count: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex items-center gap-3 rounded-xl px-3.5 py-3 text-left transition-colors",
        active
          ? "border border-[color:var(--accent-foreground)]/20 bg-accent"
          : "border border-transparent hover:bg-muted/50",
      )}
    >
      <span
        className={cn(
          "flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg",
          active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
        )}
      >
        {icon}
      </span>
      <div>
        <div
          className={cn(
            "text-[13.5px]",
            active ? "font-bold text-accent-foreground" : "font-semibold text-foreground",
          )}
        >
          {label}
        </div>
        <div className="text-[11px] text-muted-foreground">{count}</div>
      </div>
    </button>
  )
}

export function SettingsPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<GatewayTimeoutSettingsPayload | null>(null)
  const [storageSettings, setStorageSettings] = useState<RequestDetailStorageSettingsPayload | null>(null)
  const [corsSettings, setCorsSettings] = useState<GatewayCorsSettingsPayload | null>(null)
  const [maxDetailGb, setMaxDetailGb] = useState("10")
  const [maxRecordsDraft, setMaxRecordsDraft] = useState("50000")
  const [corsEnabled, setCorsEnabled] = useState(true)
  const [corsAllowOrigin, setCorsAllowOrigin] = useState("*")
  const [pruneDialogOpen, setPruneDialogOpen] = useState(false)
  const [pruning, setPruning] = useState(false)
  const [form, setForm] = useState<TimeoutFormState>({
    defaultFirstByteTimeoutSeconds: "300",
    streamFirstByteTimeoutSeconds: "300",
    imageFirstByteTimeoutSeconds: "300",
    responseIdleTimeoutSeconds: "300",
  })
  const [error, setError] = useState("")
  const [feedback, setFeedback] = useState("")
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [activeSection, setActiveSection] = useState<SectionId>("upstream")

  const scrollRef = useRef<HTMLDivElement>(null)
  const sectionRefs = useRef<Record<SectionId, HTMLDivElement | null>>({
    upstream: null,
    records: null,
    cors: null,
  })

  const goToSection = (id: SectionId) => {
    setActiveSection(id)
    sectionRefs.current[id]?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  const handleUnauthorized = (message: string) => {
    if (message === "unauthorized") {
      onUnauthorized()
      return true
    }
    return false
  }

  const loadSettings = async () => {
    setLoading(true)
    try {
      const [data, storageData, corsData] = await Promise.all([
        fetchGatewayTimeoutSettings(),
        fetchRequestDetailStorageSettings(),
        fetchGatewayCorsSettings(),
      ])
      setSettings(data)
      setForm(toForm(data))
      setStorageSettings(storageData)
      setMaxDetailGb(bytesToGbText(storageData.maxDetailBytes))
      setMaxRecordsDraft(String(storageData.maxRecords))
      setCorsSettings(corsData)
      setCorsEnabled(corsData.enabled)
      setCorsAllowOrigin(corsData.allowOrigin)
      setError("")
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (handleUnauthorized(message)) return
      setError(message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadSettings()
  }, [])

  const canSubmit = settings !== null && storageSettings !== null && corsSettings !== null && !saving

  const restoreDefaults = () => {
    if (!settings) return
    setForm({
      defaultFirstByteTimeoutSeconds: secondsText(settings.defaults.defaultFirstByteTimeoutMs),
      streamFirstByteTimeoutSeconds: secondsText(settings.defaults.streamFirstByteTimeoutMs),
      imageFirstByteTimeoutSeconds: secondsText(settings.defaults.imageFirstByteTimeoutMs),
      responseIdleTimeoutSeconds: secondsText(settings.defaults.responseIdleTimeoutMs),
    })
    if (storageSettings) {
      setMaxDetailGb(bytesToGbText(storageSettings.defaults.maxDetailBytes))
      setMaxRecordsDraft(String(storageSettings.defaults.maxRecords))
    }
    if (corsSettings) {
      setCorsEnabled(corsSettings.defaults.enabled)
      setCorsAllowOrigin(corsSettings.defaults.allowOrigin)
    }
  }

  const handleSave = async () => {
    if (!settings || !storageSettings || !corsSettings) return
    try {
      setSaving(true)
      const timeoutPayload = {
        defaultFirstByteTimeoutMs: parseSeconds(form.defaultFirstByteTimeoutSeconds, t("settings.defaultFirstByteLabel"), settings.limits.firstByte, t),
        streamFirstByteTimeoutMs: parseSeconds(form.streamFirstByteTimeoutSeconds, t("settings.streamFirstByteLabel"), settings.limits.firstByte, t),
        imageFirstByteTimeoutMs: parseSeconds(form.imageFirstByteTimeoutSeconds, t("settings.imageFirstByteLabel"), settings.limits.firstByte, t),
        responseIdleTimeoutMs: parseSeconds(form.responseIdleTimeoutSeconds, t("settings.responseIdleLabel"), settings.limits.responseIdle, t),
      }
      const nextMaxDetailBytes = parseGbToBytes(
        maxDetailGb,
        t("settings.detailStorageLabel"),
        storageSettings.limits,
        t,
      )
      const nextMaxRecords = parseMaxRecords(
        maxRecordsDraft,
        t("settings.maxRecordsLabel"),
        storageSettings.limits,
        t,
      )
      const trimmedOrigin = corsAllowOrigin.trim()
      if (corsEnabled && !trimmedOrigin) {
        throw new Error(t("settings.corsOriginRequired"))
      }
      const [next, nextStorage, nextCors] = await Promise.all([
        updateGatewayTimeoutSettings(timeoutPayload),
        updateRequestDetailStorageSettings({
          maxDetailBytes: nextMaxDetailBytes,
          maxRecords: nextMaxRecords,
        }),
        updateGatewayCorsSettings({
          enabled: corsEnabled,
          allowOrigin: trimmedOrigin || "*",
        }),
      ])
      setSettings(next)
      setForm(toForm(next))
      setStorageSettings(nextStorage)
      setMaxDetailGb(bytesToGbText(nextStorage.maxDetailBytes))
      setMaxRecordsDraft(String(nextStorage.maxRecords))
      setCorsSettings(nextCors)
      setCorsEnabled(nextCors.enabled)
      setCorsAllowOrigin(nextCors.allowOrigin)
      setError("")
      setFeedback(t("settings.saved"))
      window.setTimeout(() => setFeedback(""), 1800)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (handleUnauthorized(message)) return
      setError(message)
    } finally {
      setSaving(false)
    }
  }

  const handlePruneDetails = async () => {
    try {
      setPruning(true)
      const result = await pruneRequestDetails()
      setPruneDialogOpen(false)
      setStorageSettings((prev) => (prev ? { ...prev, usage: result.usage } : prev))
      setError("")
      const deleted = result.deletedRecords ?? 0
      if (deleted > 0 && result.prunedRows > 0) {
        setFeedback(
          t("settings.pruneDetailsAndRecordsDone", {
            deleted,
            count: result.prunedRows,
            freed: formatBytes(result.freedBytes),
          }),
        )
      } else if (deleted > 0) {
        setFeedback(t("settings.pruneRecordsOnlyDone", { deleted }))
      } else if (result.prunedRows > 0) {
        setFeedback(
          t("settings.pruneDetailsDone", {
            count: result.prunedRows,
            freed: formatBytes(result.freedBytes),
          }),
        )
      } else {
        setFeedback(t("settings.pruneDetailsNoop"))
      }
      window.setTimeout(() => setFeedback(""), 2800)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (handleUnauthorized(message)) return
      setError(message)
    } finally {
      setPruning(false)
    }
  }

  const fieldDesc = (defaultMs: number, limit: TimeoutLimit) =>
    `${t("settings.defaultValue", { value: secondsText(defaultMs) })} · ${t("settings.rangeHint", { min: secondsText(limit.minMs), max: secondsText(limit.maxMs) })}`

  return (
    <div className="flex flex-col gap-6">
      {/* Toolbar — actions */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void loadSettings()}>
          <RefreshCw data-icon="inline-start" className={loading ? "animate-spin" : ""} />
          {t("common.refresh")}
        </Button>
        <Button type="button" size="sm" disabled={!canSubmit} onClick={() => void handleSave()}>
          {saving ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Save data-icon="inline-start" />}
          {saving ? t("common.saving") : t("common.save")}
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>{settings ? t("common.errorOccurred") : t("settings.loadFailed")}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {feedback ? (
        <Alert>
          <AlertTitle>{t("common.done")}</AlertTitle>
          <AlertDescription>{feedback}</AlertDescription>
        </Alert>
      ) : null}

      {settings === null ? (
        <div className="space-y-4">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[280px_1fr]">
          {/* Section nav */}
          <div className="flex flex-col gap-1.5">
            <SectionNavItem
              icon={<Clock className="h-4 w-4" />}
              label={t("settings.navUpstream")}
              count={t("settings.itemCount", { count: 4 })}
              active={activeSection === "upstream"}
              onClick={() => goToSection("upstream")}
            />
            <SectionNavItem
              icon={<Database className="h-4 w-4" />}
              label={t("settings.navRecords")}
              count={t("settings.itemCount", { count: 3 })}
              active={activeSection === "records"}
              onClick={() => goToSection("records")}
            />
            <SectionNavItem
              icon={<Globe className="h-4 w-4" />}
              label={t("settings.navCors")}
              count={t("settings.itemCount", { count: 2 })}
              active={activeSection === "cors"}
              onClick={() => goToSection("cors")}
            />
            <div className="mt-auto rounded-xl border border-border bg-muted/40 p-4">
              <div className="text-[11.5px] font-bold text-foreground">{t("settings.applyTitle")}</div>
              <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">{t("settings.applyNote")}</p>
            </div>
          </div>

          {/* Content */}
          <div className="flex flex-col">
            <div ref={scrollRef} className="flex flex-col gap-7">
              {/* Upstream timeouts */}
              <div
                ref={(el) => {
                  sectionRefs.current.upstream = el
                }}
                className="scroll-mt-4"
              >
                <SectionTitle>{t("settings.firstByteTitle")}</SectionTitle>
                <div className="mt-4 grid gap-3.5 md:grid-cols-2">
                  <SettingRow
                    label={t("settings.defaultFirstByteLabel")}
                    desc={fieldDesc(settings.defaults.defaultFirstByteTimeoutMs, settings.limits.firstByte)}
                    value={form.defaultFirstByteTimeoutSeconds}
                    onChange={(value) => setForm((c) => ({ ...c, defaultFirstByteTimeoutSeconds: value }))}
                    limit={settings.limits.firstByte}
                  />
                  <SettingRow
                    label={t("settings.streamFirstByteLabel")}
                    desc={fieldDesc(settings.defaults.streamFirstByteTimeoutMs, settings.limits.firstByte)}
                    value={form.streamFirstByteTimeoutSeconds}
                    onChange={(value) => setForm((c) => ({ ...c, streamFirstByteTimeoutSeconds: value }))}
                    limit={settings.limits.firstByte}
                  />
                  <SettingRow
                    label={t("settings.imageFirstByteLabel")}
                    desc={fieldDesc(settings.defaults.imageFirstByteTimeoutMs, settings.limits.firstByte)}
                    value={form.imageFirstByteTimeoutSeconds}
                    onChange={(value) => setForm((c) => ({ ...c, imageFirstByteTimeoutSeconds: value }))}
                    limit={settings.limits.firstByte}
                  />
                  <SettingRow
                    label={t("settings.responseIdleLabel")}
                    desc={fieldDesc(settings.defaults.responseIdleTimeoutMs, settings.limits.responseIdle)}
                    value={form.responseIdleTimeoutSeconds}
                    onChange={(value) => setForm((c) => ({ ...c, responseIdleTimeoutSeconds: value }))}
                    limit={settings.limits.responseIdle}
                  />
                </div>
              </div>

              {/* Records & storage */}
              <div
                ref={(el) => {
                  sectionRefs.current.records = el
                }}
                className="scroll-mt-4"
              >
                <SectionTitle>{t("settings.recordsTitle")}</SectionTitle>
                <div className="mt-4 grid gap-3.5">
                  {storageSettings ? (
                    <>
                      <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-semibold text-foreground">
                            {t("settings.detailStorageLabel")}
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                            {t("settings.detailStorageDesc", {
                              defaultGb: bytesToGbText(storageSettings.defaults.maxDetailBytes),
                              minGb: bytesToGbText(storageSettings.limits.minPositiveBytes),
                              maxGb: bytesToGbText(storageSettings.limits.maxBytes),
                            })}
                          </div>
                        </div>
                        <div className="relative w-[132px] shrink-0">
                          <Input
                            type="number"
                            min="0"
                            max={bytesToGbText(storageSettings.limits.maxBytes)}
                            step="0.5"
                            value={maxDetailGb}
                            onChange={(event) => setMaxDetailGb(event.target.value)}
                            className="pr-9 font-mono tabular-nums"
                          />
                          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                            {t("settings.detailStorageUnit")}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border p-4">
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-semibold text-foreground">
                            {t("settings.detailStorageUsageLabel")}
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-muted-foreground font-mono tabular-nums">
                            {storageSettings.usage
                              ? t("settings.detailStorageUsageSummary", {
                                  used: formatBytes(storageSettings.usage.currentDetailBytes),
                                  limit:
                                    storageSettings.maxDetailBytes > 0
                                      ? formatBytes(storageSettings.maxDetailBytes)
                                      : t("settings.detailStorageUnlimited"),
                                  withDetails: storageSettings.usage.rowsWithDetails.toLocaleString(),
                                  total: storageSettings.usage.totalRows.toLocaleString(),
                                })
                              : "—"}
                            {storageSettings.usage?.tableTotalBytes != null
                              ? ` · ${t("settings.detailStorageTableSize", {
                                  size: formatBytes(storageSettings.usage.tableTotalBytes),
                                })}`
                              : ""}
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={
                            pruning
                            || (storageSettings.maxDetailBytes <= 0 && storageSettings.maxRecords <= 0)
                          }
                          onClick={() => setPruneDialogOpen(true)}
                        >
                          {pruning ? (
                            <Loader2 data-icon="inline-start" className="animate-spin" />
                          ) : (
                            <Trash2 data-icon="inline-start" />
                          )}
                          {pruning ? t("settings.pruningDetails") : t("settings.pruneDetailsButton")}
                        </Button>
                      </div>

                      <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-semibold text-foreground">
                            {t("settings.maxRecordsLabel")}
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                            {t("settings.maxRecordsDesc", {
                              defaultCount: storageSettings.defaults.maxRecords.toLocaleString(),
                              minCount: storageSettings.limits.minPositiveRecords.toLocaleString(),
                              maxCount: storageSettings.limits.maxRecords.toLocaleString(),
                            })}
                          </div>
                        </div>
                        <div className="relative w-[152px] shrink-0">
                          <Input
                            type="number"
                            min="0"
                            max={storageSettings.limits.maxRecords}
                            step="100"
                            value={maxRecordsDraft}
                            onChange={(event) => setMaxRecordsDraft(event.target.value)}
                            className="pr-10 font-mono tabular-nums"
                          />
                          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                            {t("settings.maxRecordsUnit")}
                          </span>
                        </div>
                      </div>
                    </>
                  ) : null}
                </div>
              </div>

              {/* CORS */}
              <div
                ref={(el) => {
                  sectionRefs.current.cors = el
                }}
                className="scroll-mt-4"
              >
                <SectionTitle>{t("settings.corsTitle")}</SectionTitle>
                <div className="mt-4 grid gap-3.5">
                  <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold text-foreground">
                        {t("settings.corsEnabledLabel")}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                        {t("settings.corsEnabledDesc")}
                      </div>
                    </div>
                    <Switch
                      checked={corsEnabled}
                      onCheckedChange={setCorsEnabled}
                      aria-label={t("settings.corsEnabledLabel")}
                    />
                  </div>
                  <div className="flex flex-col gap-2.5 rounded-xl border border-border p-4">
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold text-foreground">
                        {t("settings.corsOriginLabel")}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                        {t("settings.corsOriginDesc")}
                      </div>
                    </div>
                    <Input
                      value={corsAllowOrigin}
                      disabled={!corsEnabled}
                      placeholder={t("settings.corsOriginPlaceholder")}
                      onChange={(event) => setCorsAllowOrigin(event.target.value)}
                      className="font-mono text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Design System & Guidelines link */}
              <div className="border-t border-border pt-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h4 className="text-[13.5px] font-semibold text-foreground">设计系统与组件模式规范</h4>
                    <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                      查看控制台标准按钮、状态徽章、3 态测试按钮、表格操作列与通用对话框设计规范。
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => { window.location.hash = "#/design" }}
                  >
                    <Palette data-icon="inline-start" />
                    查看设计规范
                  </Button>
                </div>
              </div>
            </div>

            {/* Footer save bar */}
            <div className="mt-7 flex items-center gap-3 border-t border-border pt-5">
              <span className="text-[11.5px] text-muted-foreground">{t("settings.applyNote")}</span>
              <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={restoreDefaults}>
                {t("settings.restoreDefaults")}
              </Button>
              <Button type="button" size="sm" disabled={!canSubmit} onClick={() => void handleSave()}>
                {saving ? t("common.saving") : t("common.save")}
              </Button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pruneDialogOpen}
        onOpenChange={setPruneDialogOpen}
        title={t("settings.pruneDetailsConfirmTitle")}
        description={t("settings.pruneDetailsConfirmDesc", {
          maxRecords:
            storageSettings && storageSettings.maxRecords > 0
              ? `${storageSettings.maxRecords.toLocaleString()} ${t("settings.maxRecordsUnit")}`
              : t("settings.detailStorageUnlimited"),
          limit:
            storageSettings && storageSettings.maxDetailBytes > 0
              ? formatBytes(storageSettings.maxDetailBytes)
              : t("settings.detailStorageUnlimited"),
        })}
        confirmText={t("settings.pruneDetailsButton")}
        loading={pruning}
        onConfirm={handlePruneDetails}
      />
    </div>
  )
}
