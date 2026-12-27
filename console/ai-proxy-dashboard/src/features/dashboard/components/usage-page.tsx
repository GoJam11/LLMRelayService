import { useMemo, useState } from "react"
import { ArrowDown, ArrowUp, BarChart3, Download, MoveRight, X } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { PageHeader } from "@/components/ui/page-header"
import { DateRangePicker } from "@/components/patterns"
import { UsageTrendChart } from "@/features/dashboard/components/usage-trend-chart"
import { useUsageStats } from "@/features/dashboard/hooks/use-usage-stats"
import type { ConsoleStatsBucket } from "@/features/dashboard/types"
import { formatCost, formatCount, formatPercent } from "@/features/dashboard/utils"
import { cn } from "@/lib/utils"
import { useCostMode } from "@/lib/cost-mode"
import { convertUsdToDisplayAmount, useCurrency } from "@/lib/currency"

type Group = "clients" | "routes" | "models"
type SortKey = "cost" | "requests" | "tokens" | "cacheRate"
type SortDir = "asc" | "desc"

const GROUP_ORDER: Group[] = ["routes", "clients", "models"]

function compact(value: unknown): string {
  const n = Number(value ?? 0)
  if (!Number.isFinite(n)) return "--"
  const abs = Math.abs(n)
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k`
  return String(Math.round(n))
}

function cacheRateOf(row: ConsoleStatsBucket): number {
  return row.requests > 0 ? (row.cache_hits / row.requests) * 100 : 0
}

function formatShare(pct: number): string {
  if (pct <= 0) return "0%"
  if (pct < 10) return `${pct.toFixed(1)}%`
  return `${Math.round(pct)}%`
}

export function UsagePage({
  onUnauthorized,
  onNavigateToLogs,
  initialClientFilter,
}: {
  onUnauthorized: () => void
  onNavigateToLogs: () => void
  initialClientFilter?: string
}) {
  const {
    overview,
    stats,
    timeseries,
    refresh,
    routeFilter,
    setRouteFilter,
    modelFilter,
    setModelFilter,
    clientFilter,
    setClientFilter,
    dateRange,
    setDateRange,
  } = useUsageStats(onUnauthorized, { initialClientFilter })

  const { t } = useTranslation()
  useCurrency()
  const costMode = useCostMode()
  const [group, setGroup] = useState<Group>(initialClientFilter ? "clients" : "routes")
  const [sortKey, setSortKey] = useState<SortKey>("cost")
  const [sortDir, setSortDir] = useState<SortDir>("desc")

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"))
    } else {
      setSortKey(key)
      setSortDir("desc")
    }
  }

  const groupLabel: Record<Group, string> = {
    clients: t("usage.byClient"),
    routes: t("usage.byRoute"),
    models: t("usage.byModel"),
  }
  const groupNoun =
    group === "clients" ? t("usage.nounClient") : group === "routes" ? t("usage.nounRoute") : t("usage.nounModel")

  const total = overview?.total ?? 0
  const cacheCost = (overview?.total_cache_read_cost ?? 0) + (overview?.total_cache_write_cost ?? 0)
  const cacheSaved = overview?.total_cost_savings ?? overview?.estimated_savings ?? 0
  const totalListCost = overview?.total_list_cost
  const totalActualCost = overview?.total_actual_cost
  const hasDualCostDiff =
    totalListCost != null &&
    totalActualCost != null &&
    Math.abs(totalListCost - totalActualCost) > 1e-9
  const costModeBadgeLabel =
    costMode === "list"
      ? t("usage.costModeListBadge")
      : costMode === "actual"
        ? t("usage.costModeActualBadge")
        : t("usage.costModeConfiguredBadge")

  const rows = useMemo(() => {
    const source: ConsoleStatsBucket[] =
      group === "clients" ? stats.clients : group === "routes" ? stats.routes : stats.models
    const list = source ?? []
    const totalCost = list.reduce((s, r) => s + (r.total_cost ?? 0), 0)
    const maxCost = Math.max(...list.map((r) => r.total_cost ?? 0), 0)

    const valueOf = (r: ConsoleStatsBucket) => {
      if (sortKey === "requests") return r.requests ?? 0
      if (sortKey === "tokens") return r.total_tokens ?? 0
      if (sortKey === "cacheRate") return cacheRateOf(r)
      return r.total_cost ?? 0
    }
    const sorted = [...list].sort((a, b) => {
      const diff = valueOf(a) - valueOf(b)
      return sortDir === "desc" ? -diff : diff
    })

    return sorted.map((r) => {
      const cost = r.total_cost ?? 0
      const share = totalCost > 0 ? (cost / totalCost) * 100 : 0
      return {
        key: r.key,
        name: r.label || r.key,
        requests: r.requests,
        tokens: r.total_tokens ?? (r.total_input_tokens ?? 0) + (r.total_output_tokens ?? 0),
        cacheRate: cacheRateOf(r),
        cost,
        share,
        costBar: maxCost > 0 ? Math.round((cost / maxCost) * 100) : 0,
      }
    })
  }, [group, stats, sortKey, sortDir])

  const handleExportCsv = () => {
    const header = ["name", "cost", "cost_share", "requests", "tokens", "cache_rate"]
    const lines = rows.map((r) =>
      [
        r.name,
        Number(convertUsdToDisplayAmount(r.cost).toFixed(6)),
        `${r.share.toFixed(2)}%`,
        r.requests,
        r.tokens,
        `${r.cacheRate.toFixed(1)}%`,
      ].join(","),
    )
    const blob = new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `usage-${group}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleFilterByItem = (key: string) => {
    if (group === "clients") {
      setClientFilter(clientFilter === key ? "" : key)
    } else if (group === "routes") {
      setRouteFilter(routeFilter === key ? "" : key)
    } else if (group === "models") {
      setModelFilter(modelFilter === key ? "" : key)
    }
  }

  const isCurrentItemFiltered = (key: string) => {
    if (group === "clients") return clientFilter === key
    if (group === "routes") return routeFilter === key
    if (group === "models") return modelFilter === key
    return false
  }

  const hasActiveFilters = Boolean(clientFilter || routeFilter || modelFilter)
  const scopeLabel = hasActiveFilters
    ? [clientFilter, routeFilter, modelFilter].filter(Boolean).join(" · ")
    : t("usage.allScopes")

  const sortIcon = (key: SortKey) => {
    if (sortKey !== key) return null
    return sortDir === "desc" ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />
  }

  const sortableHeader = (key: SortKey, label: string) => (
    <button
      type="button"
      onClick={() => toggleSort(key)}
      className={cn(
        "inline-flex items-center gap-1 uppercase tracking-wide transition-colors hover:text-foreground",
        sortKey === key && "text-foreground",
      )}
    >
      {label}
      {sortIcon(key)}
    </button>
  )

  const tableCols =
    "grid-cols-[minmax(0,1.4fr)_minmax(200px,230px)_70px_80px_80px_72px]"

  return (
    <div className="flex flex-col gap-4">
      {/* 头部：标题 + 时间范围 + 操作 */}
      <PageHeader
        icon={BarChart3}
        title={t("usage.title")}
        description={t("usage.description")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <DateRangePicker value={dateRange} onChange={setDateRange} />
            <Button type="button" variant="outline" size="sm" onClick={handleExportCsv}>
              <Download data-icon="inline-start" />
              {t("usage.exportCsv")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>
              {t("common.refreshData")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onNavigateToLogs}>
              {t("common.viewLogs")}
              <MoveRight data-icon="inline-end" />
            </Button>
          </div>
        }
      />

      {/* Hero：费用合计是主角，其余指标退到右侧 */}
      <div className="grid grid-cols-1 gap-5 rounded-xl border border-border bg-card px-5 py-4 lg:grid-cols-[1.2fr_1fr] lg:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{t("usage.summaryCost")}</span>
            <Badge variant="outline" className="text-[10.5px] font-normal">
              {costModeBadgeLabel}
            </Badge>
          </div>
          <div className="mt-0.5 font-mono text-[40px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
            {formatCost(overview?.total_cost)}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>
              {t("usage.inputCol")}{" "}
              <b className="font-mono font-semibold text-foreground">{formatCost(overview?.total_input_cost)}</b>
            </span>
            <span>
              {t("usage.outputCol")}{" "}
              <b className="font-mono font-semibold text-foreground">{formatCost(overview?.total_output_cost)}</b>
            </span>
            <span>
              {t("usage.cacheRW")}{" "}
              <b className="font-mono font-semibold text-foreground">{formatCost(cacheCost)}</b>
            </span>
            <span>
              {t("usage.cacheSaved")}{" "}
              <b className="font-mono font-semibold text-foreground">{formatCost(cacheSaved)}</b>
            </span>
            {hasDualCostDiff ? (
              <span className="text-foreground/80">
                {t("usage.dualCostCompare", {
                  list: formatCost(totalListCost),
                  actual: formatCost(totalActualCost),
                })}
              </span>
            ) : null}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 border-t border-border pt-3 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
          {[
            { label: t("usage.summaryReqs"), value: formatCount(total) },
            { label: t("usage.summaryTokens"), value: compact(overview?.total_tokens) },
            { label: t("usage.summaryCache"), value: formatPercent(overview?.hit_rate) },
          ].map((s) => (
            <div key={s.label}>
              <div className="text-[11px] text-muted-foreground">{s.label}</div>
              <div className="mt-0.5 font-mono text-[17px] font-semibold text-foreground">{s.value}</div>
            </div>
          ))}
        </div>
      </div>

      {/* 维度切换 + 操作提示 */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
          {GROUP_ORDER.map((g) => (
            <button
              key={g}
              type="button"
              aria-pressed={group === g}
              onClick={() => setGroup(g)}
              className={cn(
                "rounded-md px-3.5 py-1 text-[13px] transition-colors",
                group === g
                  ? "bg-card font-semibold text-foreground shadow-sm"
                  : "font-medium text-muted-foreground hover:text-foreground",
              )}
            >
              {groupLabel[g]}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">{t("usage.hint")}</span>
      </div>

      {/* 激活的下钻筛选提示 */}
      {hasActiveFilters && (
        <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/20 px-3.5 py-2 text-xs">
          <span className="text-muted-foreground">{t("usage.activeFilter")}:</span>
          {clientFilter && (
            <Badge variant="secondary" className="gap-1 rounded-none font-mono text-xs font-normal">
              {t("usage.nounClient")}: {clientFilter}
              <X
                className="h-3 w-3 cursor-pointer opacity-70 hover:opacity-100"
                onClick={() => setClientFilter("")}
              />
            </Badge>
          )}
          {routeFilter && (
            <Badge variant="secondary" className="gap-1 rounded-none font-mono text-xs font-normal">
              {t("usage.nounRoute")}: {routeFilter}
              <X
                className="h-3 w-3 cursor-pointer opacity-70 hover:opacity-100"
                onClick={() => setRouteFilter("")}
              />
            </Badge>
          )}
          {modelFilter && (
            <Badge variant="secondary" className="gap-1 rounded-none font-mono text-xs font-normal">
              {t("usage.nounModel")}: {modelFilter}
              <X
                className="h-3 w-3 cursor-pointer opacity-70 hover:opacity-100"
                onClick={() => setModelFilter("")}
              />
            </Badge>
          )}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              setClientFilter("")
              setRouteFilter("")
              setModelFilter("")
            }}
            className="ml-auto rounded-none text-muted-foreground hover:text-foreground"
          >
            {t("usage.clearFilter")}
          </Button>
        </div>
      )}

      {/* 费用明细表：首屏主体 */}
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div
          className={cn(
            "grid items-center gap-3 border-b border-border px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground",
            tableCols,
          )}
        >
          <span>{groupNoun}</span>
          <span className="flex justify-end">{sortableHeader("cost", t("usage.costCol"))}</span>
          <span className="text-right">{t("usage.shareCol")}</span>
          <span className="flex justify-end">{sortableHeader("requests", t("usage.reqCount"))}</span>
          <span className="flex justify-end">{sortableHeader("tokens", t("usage.tokenCol"))}</span>
          <span className="flex justify-end">{sortableHeader("cacheRate", t("usage.cacheRate"))}</span>
        </div>
        {rows.length > 0 ? (
          rows.map((r) => {
            const isFiltered = isCurrentItemFiltered(r.key)
            const isTop = r.share >= 50
            return (
              <div
                key={r.key}
                onClick={() => handleFilterByItem(r.key)}
                className={cn(
                  "grid cursor-pointer items-center gap-3 border-b border-border/50 px-4 py-3 text-[13px] transition-colors last:border-b-0 hover:bg-muted/40",
                  tableCols,
                  isFiltered && "bg-accent/40 hover:bg-accent/40",
                )}
              >
                <span className="flex min-w-0 items-center gap-2 font-semibold">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-primary" />
                  <span className="truncate">{r.name}</span>
                  {isFiltered && (
                    <span className="shrink-0 text-[10px] font-medium text-primary">{t("usage.filtered")}</span>
                  )}
                </span>
                <span className="flex items-center justify-end gap-2.5">
                  <span
                    className={cn(
                      "min-w-[64px] text-right font-mono text-sm font-bold",
                      r.cost > 0 ? "text-foreground" : "font-medium text-muted-foreground",
                    )}
                  >
                    {formatCost(r.cost)}
                  </span>
                  <span className="h-2 w-[100px] shrink-0 overflow-hidden rounded-full bg-muted">
                    <span
                      className={cn("block h-full rounded-full", isTop ? "bg-primary" : "bg-primary/60")}
                      style={{ width: `${r.costBar}%` }}
                    />
                  </span>
                </span>
                <span
                  className={cn(
                    "text-right font-mono",
                    isTop ? "font-semibold text-foreground" : "text-muted-foreground",
                  )}
                >
                  {formatShare(r.share)}
                </span>
                <span className="text-right font-mono text-xs text-muted-foreground">{formatCount(r.requests)}</span>
                <span className="text-right font-mono text-xs text-muted-foreground">{compact(r.tokens)}</span>
                <span className="text-right font-mono text-xs text-muted-foreground">{r.cacheRate.toFixed(0)}%</span>
              </div>
            )
          })
        ) : (
          <div className="py-8 text-center text-xs text-muted-foreground">{t("common.noData")}</div>
        )}
      </div>

      {/* 趋势下沉到表格之后 */}
      <UsageTrendChart points={timeseries} scopeLabel={scopeLabel} />
    </div>
  )
}
