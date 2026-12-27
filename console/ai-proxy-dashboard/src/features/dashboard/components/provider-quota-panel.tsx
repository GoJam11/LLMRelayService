import { Gauge, RefreshCw } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import type { ProviderQuotaSnapshot, ProviderQuotaWindow } from "@/features/dashboard/types"
import { formatCost, formatCostDetailed } from "@/features/dashboard/utils"
import { useCurrency } from "@/lib/currency"
import { cn } from "@/lib/utils"

export type ProviderQuotaState = {
  loading: boolean
  data?: ProviderQuotaSnapshot
  error?: string
}

function formatWindowLabel(w: ProviderQuotaWindow, t: (key: string) => string): string {
  switch (w.period) {
    case "5h":
      return t("providers.quotaWindow5h")
    case "monthly":
      return t("providers.quotaWindowMonthly")
    case "daily":
      return t("providers.quotaWindowDaily")
    case "weekly":
      return t("providers.quotaWindowWeekly")
    default:
      return w.label || w.period
  }
}

function formatCountdown(iso: string | null, isEn: boolean): string | null {
  if (!iso) return null
  const targetMs = Date.parse(iso)
  if (!Number.isFinite(targetMs)) return null
  const diffMs = targetMs - Date.now()
  if (diffMs <= 0) return isEn ? "soon" : "即将"
  const totalMinutes = Math.floor(diffMs / 60_000)
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) {
    return isEn ? `${days}d ${hours}h` : `${days}天${hours}小时`
  }
  if (hours > 0) {
    return isEn ? `${hours}h ${minutes}m` : `${hours}小时${minutes}分`
  }
  return isEn ? `${Math.max(1, minutes)}m` : `${Math.max(1, minutes)}分钟`
}

function formatLocalTime(iso: string | null): string {
  if (!iso) return "--"
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  return new Date(ms).toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
}

function getBarColor(w: ProviderQuotaWindow): string {
  if (w.status === "exhausted" || (w.remainingPercent != null && w.remainingPercent <= 0)) {
    return "var(--lrs-danger)"
  }
  if (w.remainingPercent != null && w.remainingPercent <= 20) {
    return "var(--lrs-warn)"
  }
  return "var(--lrs-success)"
}

function formatQuotaAmount(value: number, currency: string): string {
  const code = (currency || "USD").toUpperCase()
  if (code === "USD") {
    return formatCost(value)
  }
  if (code === "CNY") {
    return `¥${Math.abs(value) > 0 && Math.abs(value) < 0.01 ? value.toFixed(4) : value.toFixed(2)}`
  }
  return `${code} ${value.toFixed(2)}`
}

function formatQuotaAmountDetailed(value: number, currency: string): string {
  const code = (currency || "USD").toUpperCase()
  if (code === "USD") {
    return formatCostDetailed(value)
  }
  if (code === "CNY") {
    return `¥${Math.abs(value) > 0 && Math.abs(value) < 0.01 ? value.toFixed(6) : value.toFixed(4)}`
  }
  return `${code} ${value.toFixed(4)}`
}

export function ProviderQuotaPanel({
  channelName,
  builtinProviderLabel,
  hasAuth,
  state,
  onRefresh,
}: {
  channelName: string
  builtinProviderLabel: string | null
  hasAuth: boolean
  state?: ProviderQuotaState
  onRefresh: () => void
}) {
  const { t, i18n } = useTranslation()
  // Subscribe to USD/CNY currency changes so formatCost re-renders immediately.
  useCurrency()
  const isEn = i18n.language.startsWith("en")

  const loading = state?.loading ?? false
  const data = state?.data
  const error = state?.error

  return (
    <TooltipProvider>
      <div className="border-b border-border bg-muted/20 px-6 py-4" data-quota-channel={channelName}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 text-[13px] font-bold text-foreground">
            <Gauge className="h-4 w-4 text-lrs-success" />
            <span>{t("providers.quotaTitle")}</span>
          </div>
          {builtinProviderLabel ? (
            <span className="border border-primary/30 bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-foreground">
              {builtinProviderLabel}
            </span>
          ) : null}
          {data?.planName ? (
            <span className="border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-semibold text-foreground">
              {data.planName}
            </span>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            {data ? (
              <span className="font-mono text-[11px] text-muted-foreground">
                {t("providers.quotaUpdatedAt", { time: formatClock(data.fetchedAt) })}
                {data.cached ? ` · ${t("providers.quotaCachedTag")}` : ""}
              </span>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onRefresh}
              disabled={loading || !hasAuth}
            >
              <RefreshCw
                data-icon="inline-start"
                className={loading ? "animate-spin" : ""}
              />
              {loading ? t("providers.quotaRefreshing") : t("providers.quotaRefresh")}
            </Button>
          </div>
        </div>

        {!hasAuth ? (
          <p className="text-xs text-muted-foreground">{t("providers.quotaNoAuthHint")}</p>
        ) : error ? (
          <Alert variant="destructive">
            <AlertTitle>{t("providers.quotaLoadFailed")}</AlertTitle>
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        ) : !data && loading ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : data ? (
          <div className="flex flex-col gap-3">
            {data.windows.length > 0 ? (
              <div className={cn("grid gap-3", data.windows.length >= 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
                {data.windows.map((w) => {
                  const pct = w.remainingPercent ?? 0
                  const barColor = getBarColor(w)
                  const countdown = w.status === "idle" ? null : formatCountdown(w.resetsAt, isEn)
                  const badgeStyle =
                    w.status === "exhausted"
                      ? { color: "var(--lrs-danger)", background: "var(--lrs-danger-bg)" }
                      : w.status === "idle"
                        ? { color: "var(--muted-foreground)", background: "var(--muted)" }
                        : { color: "var(--lrs-success)", background: "var(--lrs-success-bg)" }

                  return (
                    <div
                      key={w.id}
                      className="flex flex-col gap-2 border border-border bg-card p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          {formatWindowLabel(w, t)}
                        </span>
                        <span
                          className="px-1.5 py-0.5 text-[10px] font-semibold"
                          style={badgeStyle}
                        >
                          {w.status === "exhausted"
                            ? t("providers.quotaStatusExhausted")
                            : w.status === "idle"
                              ? t("providers.quotaStatusIdle")
                              : w.remainingPercent != null
                                ? t("providers.quotaRemainingPct", { pct: w.remainingPercent })
                                : t("providers.quotaStatusActive")}
                        </span>
                      </div>

                      <div className="flex items-baseline justify-between gap-2">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="cursor-help font-mono text-lg font-bold tracking-tight text-foreground">
                              {w.remaining != null ? formatQuotaAmount(w.remaining, data.currency) : "--"}
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>
                            <span className="font-mono text-xs">
                              {t("providers.quotaRemaining")}: {w.remaining != null ? formatQuotaAmountDetailed(w.remaining, data.currency) : "--"}
                              {w.used != null ? ` · ${t("providers.quotaUsed")}: ${formatQuotaAmountDetailed(w.used, data.currency)}` : ""}
                              {w.limit != null ? ` · ${t("providers.quotaLimit")}: ${formatQuotaAmountDetailed(w.limit, data.currency)}` : ""}
                            </span>
                          </TooltipContent>
                        </Tooltip>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {w.limit != null
                            ? `${t("providers.quotaUsed")} ${w.used != null ? formatQuotaAmount(w.used, data.currency) : "--"} / ${formatQuotaAmount(w.limit, data.currency)}`
                            : t("providers.quotaRemaining")}
                        </span>
                      </div>

                      <div className="h-1.5 w-full overflow-hidden bg-muted">
                        <div
                          className="h-full transition-all"
                          style={{
                            width: `${w.remainingPercent != null ? Math.max(0, Math.min(100, pct)) : 0}%`,
                            background: barColor,
                          }}
                        />
                      </div>

                      <div className="text-[11px] text-muted-foreground">
                        {w.status === "idle" ? (
                          <span>{t("providers.quotaIdleHint")}</span>
                        ) : w.resetsAt ? (
                          <span className="font-mono">
                            {t("providers.quotaResetsAt", { time: formatLocalTime(w.resetsAt) })}
                            {countdown ? ` · ${t("providers.quotaResetsIn", { remaining: countdown })}` : ""}
                          </span>
                        ) : (
                          <span>{t("providers.quotaStatusActive")}</span>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : data.balanceBreakdown && data.balanceBreakdown.length > 0 ? (
              <div className={cn("grid gap-3", data.balanceBreakdown.length > 1 && "sm:grid-cols-2")}>
                {data.balanceBreakdown.map((item) => {
                  const unavailable = data.isAvailable === false || item.total <= 0
                  const badgeStyle = unavailable
                    ? { color: "var(--lrs-danger)", background: "var(--lrs-danger-bg)" }
                    : { color: "var(--lrs-success)", background: "var(--lrs-success-bg)" }

                  return (
                    <div
                      key={item.currency}
                      className="flex flex-col gap-2 border border-border bg-card p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            {t("providers.quotaBalance")}
                          </span>
                          <span className="border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground">
                            {item.currency}
                          </span>
                        </div>
                        <span
                          className="px-1.5 py-0.5 text-[10px] font-semibold"
                          style={badgeStyle}
                        >
                          {unavailable
                            ? t("providers.quotaStatusUnavailable")
                            : t("providers.quotaStatusAvailable")}
                        </span>
                      </div>

                      <div className="flex items-baseline justify-between gap-2">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="cursor-help font-mono text-lg font-bold tracking-tight text-foreground">
                              {formatQuotaAmount(item.total, item.currency)}
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>
                            <span className="font-mono text-xs">
                              {t("providers.quotaBalance")}: {formatQuotaAmountDetailed(item.total, item.currency)}
                              {item.granted != null
                                ? ` · ${t("providers.quotaGrantedBalance")}: ${formatQuotaAmountDetailed(item.granted, item.currency)}`
                                : ""}
                              {item.toppedUp != null
                                ? ` · ${t("providers.quotaToppedUpBalance")}: ${formatQuotaAmountDetailed(item.toppedUp, item.currency)}`
                                : ""}
                            </span>
                          </TooltipContent>
                        </Tooltip>
                      </div>

                      {(item.granted != null || item.toppedUp != null) ? (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-2 font-mono text-[11px] text-muted-foreground">
                          {item.granted != null ? (
                            <span>
                              {t("providers.quotaGrantedBalance")}{" "}
                              <span className="font-medium text-foreground">
                                {formatQuotaAmount(item.granted, item.currency)}
                              </span>
                            </span>
                          ) : null}
                          {item.toppedUp != null ? (
                            <span>
                              {t("providers.quotaToppedUpBalance")}{" "}
                              <span className="font-medium text-foreground">
                                {formatQuotaAmount(item.toppedUp, item.currency)}
                              </span>
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t("providers.quotaNoWindows")}</p>
            )}

            {(data.windows.length > 0 || !data.balanceBreakdown?.length) ? (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border border-border bg-card px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">{t("providers.quotaBalance")}</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="cursor-help font-mono font-semibold text-foreground">
                        {data.balance != null ? formatQuotaAmount(data.balance, data.currency) : "--"}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      <span className="font-mono text-xs">
                        {data.balance != null ? formatQuotaAmountDetailed(data.balance, data.currency) : "--"}
                      </span>
                    </TooltipContent>
                  </Tooltip>
                </div>
                {(data.totalUsed != null || data.balance == null) ? (
                  <>
                    <span className="text-border">|</span>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground">{t("providers.quotaTotalUsed")}</span>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="cursor-help font-mono font-semibold text-foreground">
                            {data.totalUsed != null ? formatQuotaAmount(data.totalUsed, data.currency) : "--"}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          <span className="font-mono text-xs">
                            {data.totalUsed != null ? formatQuotaAmountDetailed(data.totalUsed, data.currency) : "--"}
                          </span>
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </TooltipProvider>
  )
}

export function ProviderInlineQuotaStrip({
  state,
}: {
  state?: ProviderQuotaState
}) {
  const { t } = useTranslation()
  useCurrency()

  if (!state) return null
  if (state.loading && !state.data) {
    return (
      <div className="mt-2 font-mono text-[10.5px] text-muted-foreground">
        {t("providers.quotaLoading")}
      </div>
    )
  }
  if (state.error && !state.data) {
    return (
      <div className="mt-2 truncate text-[10.5px] text-destructive">
        {t("providers.quotaLoadFailed")}: {state.error}
      </div>
    )
  }
  if (!state.data) return null

  const w5h = state.data.windows.find((w) => w.period === "5h")
  const wWeekly = state.data.windows.find((w) => w.period === "weekly")
  const wMonthly = state.data.windows.find((w) => w.period === "monthly")

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 border border-border bg-muted/40 px-2 py-1 font-mono text-[10.5px]">
      <Gauge className="h-3 w-3 shrink-0 text-lrs-success" />
      {state.data.planName ? (
        <span className="border border-border bg-background px-1 text-[9.5px] font-semibold text-foreground">
          {state.data.planName}
        </span>
      ) : null}
      {w5h ? (
        <span
          className={cn(
            w5h.status === "exhausted"
              ? "font-semibold text-destructive"
              : w5h.remainingPercent != null && w5h.remainingPercent <= 20
                ? "font-semibold text-[var(--lrs-warn)]"
                : "text-foreground",
          )}
        >
          {t("providers.quotaInline5h")} {w5h.remaining != null ? formatQuotaAmount(w5h.remaining, state.data.currency) : "--"}
          {w5h.limit != null ? `/${formatQuotaAmount(w5h.limit, state.data.currency)}` : ""}
        </span>
      ) : null}
      {wWeekly ? (
        <span
          className={cn(
            wWeekly.status === "exhausted"
              ? "font-semibold text-destructive"
              : wWeekly.remainingPercent != null && wWeekly.remainingPercent <= 20
                ? "font-semibold text-[var(--lrs-warn)]"
                : "text-foreground",
          )}
        >
          {t("providers.quotaInlineWeekly")} {wWeekly.remaining != null ? formatQuotaAmount(wWeekly.remaining, state.data.currency) : "--"}
          {wWeekly.limit != null ? `/${formatQuotaAmount(wWeekly.limit, state.data.currency)}` : ""}
        </span>
      ) : null}
      {wMonthly ? (
        <span
          className={cn(
            wMonthly.status === "exhausted"
              ? "font-semibold text-destructive"
              : wMonthly.remainingPercent != null && wMonthly.remainingPercent <= 20
                ? "font-semibold text-[var(--lrs-warn)]"
                : "text-foreground",
          )}
        >
          {t("providers.quotaInlineMonthly")} {wMonthly.remaining != null ? formatQuotaAmount(wMonthly.remaining, state.data.currency) : "--"}
          {wMonthly.limit != null ? `/${formatQuotaAmount(wMonthly.limit, state.data.currency)}` : ""}
        </span>
      ) : null}
      {!w5h && !wWeekly && !wMonthly && state.data.balanceBreakdown && state.data.balanceBreakdown.length > 0 ? (
        <span
          className={cn(
            state.data.isAvailable === false || (state.data.balance ?? 0) <= 0
              ? "font-semibold text-destructive"
              : "text-foreground",
          )}
        >
          {t("providers.quotaInlineBalance")}{" "}
          {state.data.balanceBreakdown
            .map((item) => formatQuotaAmount(item.total, item.currency))
            .join(" · ")}
          {state.data.isAvailable === false ? ` (${t("providers.quotaStatusUnavailable")})` : ""}
        </span>
      ) : !w5h && !wWeekly && !wMonthly && state.data.balance != null ? (
        <span className="text-foreground">
          {t("providers.quotaInlineBalance")} {formatQuotaAmount(state.data.balance, state.data.currency)}
        </span>
      ) : null}
    </div>
  )
}
