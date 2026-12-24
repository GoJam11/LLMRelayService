import { useMemo, useState } from "react"
import { ArrowDown, ArrowUp, BarChart3, Download, Filter, MoveRight, X } from "lucide-react"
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
import { convertUsdToDisplayAmount, useCurrency } from "@/lib/currency"

const DONUT_PALETTE = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
]

type Group = "clients" | "routes" | "models"
type SortKey = "cost" | "requests" | "tokens" | "cacheRate"
type SortDir = "asc" | "desc"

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
  const [group, setGroup] = useState<Group>(initialClientFilter ? "clients" : "clients")
  const [sortKey, setSortKey] = useState<SortKey>("cost")
  const [sortDir, setSortDir] = useState<SortDir>("desc")

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"))
    } else {
      setSortKey(key)
      setSortDir(key === "cacheRate" ? "desc" : "desc")
    }
  }

  const groupTabs: { key: Group; label: string }[] = [
    { key: "clients", label: t("usage.byClient") },
    { key: "routes", label: t("usage.byRoute") },
    { key: "models", label: t("usage.byModel") },
  ]
  const groupNoun =
    group === "clients" ? t("usage.nounClient") : group === "routes" ? t("usage.nounRoute") : t("usage.nounModel")

  const total = overview?.total ?? 0

  const rows = useMemo(() => {
    const source: ConsoleStatsBucket[] =
      group === "clients" ? stats.clients : group === "routes" ? stats.routes : stats.models
    const list = source ?? []
    const totalCost = list.reduce((s, r) => s + (r.total_cost ?? 0), 0)
    const maxCost = Math.max(...list.map((r) => r.total_cost ?? 0), 0)

    // 颜色按费用排名固定分配，切换排序时环形图和表格仍能对得上
    const costRank = new Map(
      [...list]
        .sort((a, b) => (b.total_cost ?? 0) - (a.total_cost ?? 0))
        .map((r, i) => [r.key, i]),
    )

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
        color: DONUT_PALETTE[(costRank.get(r.key) ?? 0) % DONUT_PALETTE.length],
        requests: r.requests,
        input: r.total_input_tokens ?? 0,
        output: r.total_output_tokens ?? 0,
        tokens: r.total_tokens ?? (r.total_input_tokens ?? 0) + (r.total_output_tokens ?? 0),
        cacheRate: cacheRateOf(r),
        cost,
        share,
        costBar: maxCost > 0 ? Math.round((cost / maxCost) * 100) : 0,
      }
    })
  }, [group, stats, sortKey, sortDir])

  const donutGradient = useMemo(() => {
    const top = [...rows].sort((a, b) => b.cost - a.cost).slice(0, 5)
    const covered = top.reduce((s, r) => s + r.share, 0)
    if (!top.length || covered <= 0) return "var(--muted)"
    let acc = 0
    const segs = top.map((s) => {
      const start = acc
      acc += s.share
      return `${s.color} ${start}% ${Math.min(acc, 100)}%`
    })
    if (acc < 100) segs.push(`var(--muted) ${acc}% 100%`)
    return `conic-gradient(${segs.join(", ")})`
  }, [rows])

  const handleExportCsv = () => {
    const header = ["name", "requests", "input", "output", "cache_rate", "cost", "cost_share"]
    const lines = rows.map((r) =>
      [
        r.name,
        r.requests,
        r.input,
        r.output,
        `${r.cacheRate.toFixed(1)}%`,
        Number(convertUsdToDisplayAmount(r.cost).toFixed(6)),
        `${r.share.toFixed(2)}%`,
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

  const sortIcon = (key: SortKey) => {
    if (sortKey !== key) return null
    return sortDir === "desc" ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />
  }

  const sortableHeader = (key: SortKey, label: string) => (
    <button
      type="button"
      onClick={() => toggleSort(key)}
      className={cn(
        "inline-flex items-center gap-1 text-left uppercase tracking-wide transition-colors hover:text-foreground",
        sortKey === key && "text-foreground",
      )}
    >
      {label}
      {sortIcon(key)}
    </button>
  )

  return (
    <div className="flex flex-col gap-6">
      {/* 规范 PageHeader */}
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

      {/* Summary stat strip：费用放第一位 */}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-none border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: t("usage.summaryCost"), value: formatCost(overview?.total_cost), primary: true },
          { label: t("usage.summaryReqs"), value: formatCount(total) },
          { label: t("usage.summaryTokens"), value: compact(overview?.total_tokens) },
          { label: t("usage.summaryCache"), value: formatPercent(overview?.hit_rate), accent: true },
        ].map((s) => (
          <div key={s.label} className={cn("bg-card px-5 py-4", s.primary && "bg-primary/[0.04]")}>
            <div className="text-xs text-muted-foreground">{s.label}</div>
            <div
              className={cn(
                "mt-2 font-mono font-medium tracking-[-0.02em]",
                s.primary ? "text-[30px]" : "text-[24px]",
              )}
              style={s.primary || s.accent ? { color: "var(--primary)" } : undefined}
            >
              {s.value}
            </div>
          </div>
        ))}
      </div>

      {/* Group tabs */}
      <div className="flex border-b border-border">
        {groupTabs.map((g) => (
          <button
            key={g.key}
            type="button"
            onClick={() => setGroup(g.key)}
            className={cn(
              "mr-6 border-b-2 py-2.5 text-[13px] transition-colors rounded-none",
              group === g.key
                ? "border-primary font-semibold text-foreground"
                : "border-transparent font-medium text-muted-foreground hover:text-foreground",
            )}
          >
            {g.label}
          </button>
        ))}
      </div>

      {/* Chart + donut */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.5fr_1fr]">
        <div className="xl:border-r xl:border-border xl:pr-6">
          <div className="mb-4 text-sm font-bold">{t("usage.trendStackTitle")}</div>
          <UsageTrendChart points={timeseries} />
        </div>
        <div>
          <div className="mb-4 text-sm font-bold">
            {groupNoun}
            {t("usage.shareTitle")}
          </div>
          <div className="flex flex-col items-center gap-5">
            <div className="relative h-32 w-32 rounded-full" style={{ background: donutGradient }}>
              <div className="absolute inset-7 flex flex-col items-center justify-center rounded-full bg-card">
                <div className="font-mono text-xl font-medium">{rows.length}</div>
                <div className="text-[10px] text-muted-foreground">
                  {t("usage.groupCountUnit", { noun: groupNoun })}
                </div>
              </div>
            </div>
            <div className="flex w-full flex-col gap-2.5 text-[12.5px]">
              {[...rows]
                .sort((a, b) => b.cost - a.cost)
                .slice(0, 5)
                .map((r) => (
                  <div key={r.key} className="flex items-center gap-2.5">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: r.color }} />
                    <span className="truncate">{r.name}</span>
                    <span className="ml-auto shrink-0 font-mono text-muted-foreground">
                      {formatShare(r.share)}
                    </span>
                  </div>
                ))}
              {rows.length === 0 ? (
                <div className="py-2 text-center text-xs text-muted-foreground">{t("common.noData")}</div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Breakdown table */}
      <div className="border-t border-border">
        <div className="grid grid-cols-[1.4fr_80px_75px_75px_70px_150px_70px_84px] items-center gap-2 border-b border-border py-3 text-[10.5px] font-semibold text-muted-foreground">
          <span className="uppercase tracking-wide">{groupNoun}</span>
          <span>{sortableHeader("requests", t("usage.reqCount"))}</span>
          <span>{t("usage.inputCol")}</span>
          <span>{t("usage.outputCol")}</span>
          <span>{sortableHeader("cacheRate", t("usage.cacheRate"))}</span>
          <span>{sortableHeader("cost", t("usage.costCol"))}</span>
          <span className="uppercase tracking-wide">{t("usage.shareCol")}</span>
          <span className="text-right">操作</span>
        </div>
        {rows.length > 0 ? (
          rows.map((r) => {
            const isFiltered = isCurrentItemFiltered(r.key)
            return (
              <div
                key={r.key}
                onClick={() => handleFilterByItem(r.key)}
                className={cn(
                  "grid cursor-pointer grid-cols-[1.4fr_80px_75px_75px_70px_150px_70px_84px] items-center gap-2 border-b border-border/60 py-2.5 text-[12.5px] transition-colors hover:bg-muted/40",
                  isFiltered && "bg-accent/40 hover:bg-accent/40",
                )}
              >
                <span className="flex items-center gap-2 font-semibold min-w-0">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: r.color }} />
                  <span className="truncate">{r.name}</span>
                </span>
                <span className="font-mono text-muted-foreground">{formatCount(r.requests)}</span>
                <span className="font-mono text-muted-foreground">{compact(r.input)}</span>
                <span className="font-mono text-muted-foreground">{compact(r.output)}</span>
                <span className="font-mono text-muted-foreground">{r.cacheRate.toFixed(0)}%</span>
                <span className="relative flex items-center">
                  <span
                    aria-hidden
                    className="absolute left-0 top-1/2 h-4 -translate-y-1/2 bg-primary/15"
                    style={{ width: `${r.costBar}%` }}
                  />
                  <span className="relative font-mono font-semibold text-foreground">{formatCost(r.cost)}</span>
                </span>
                <span className="font-mono font-semibold text-primary">{formatShare(r.share)}</span>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant={isFiltered ? "secondary" : "ghost"}
                    size="xs"
                    onClick={(event) => {
                      event.stopPropagation()
                      handleFilterByItem(r.key)
                    }}
                    className="h-6 rounded-none text-xs px-1.5"
                  >
                    <Filter data-icon="inline-start" className="h-3 w-3" />
                    {isFiltered ? "已筛选" : t("usage.filterByItem")}
                  </Button>
                </div>
              </div>
            )
          })
        ) : (
          <div className="py-8 text-center text-xs text-muted-foreground">{t("common.noData")}</div>
        )}
      </div>
    </div>
  )
}
