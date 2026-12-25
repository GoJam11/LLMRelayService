import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"

import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import type { ConsoleUsageTimeSeriesPoint } from "@/features/dashboard/types"
import { formatCost, formatCount } from "@/features/dashboard/utils"
import { useCurrency } from "@/lib/currency"
import { cn } from "@/lib/utils"

type Metric = "cost" | "requests"

export function UsageTrendChart({
  points,
  scopeLabel,
}: {
  points: ConsoleUsageTimeSeriesPoint[]
  scopeLabel?: string
}) {
  const { t } = useTranslation()
  useCurrency()
  const [metric, setMetric] = useState<Metric>("cost")

  const chartData = points.map((point) => ({
    ...point,
    total_cost_label: formatCost(point.total_cost),
    total_tokens_label: formatCount(point.total_tokens),
  }))

  const costConfig = {
    total_cost: {
      label: t("usage.trendCost"),
      color: "var(--color-chart-2)",
    },
  } as const

  const requestConfig = {
    requests: {
      label: t("usage.trendRequests"),
      color: "var(--color-chart-3)",
    },
  } as const

  return (
    <div className="rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center gap-2.5 px-4 pt-3">
        <span className="text-[13px] font-bold text-foreground">{t("usage.spendTrend")}</span>
        <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
          {(["cost", "requests"] as Metric[]).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={metric === m}
              onClick={() => setMetric(m)}
              className={cn(
                "rounded-md px-2.5 py-0.5 text-[11px] transition-colors",
                metric === m
                  ? "bg-card font-semibold text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {m === "cost" ? t("usage.trendCost") : t("usage.trendRequests")}
            </button>
          ))}
        </div>
        {scopeLabel && <span className="ml-auto text-xs text-muted-foreground">{scopeLabel}</span>}
      </div>

      {chartData.length ? (
        <ChartContainer
          config={metric === "cost" ? costConfig : requestConfig}
          className="h-[190px] w-full"
        >
          <BarChart data={chartData} margin={{ top: 16, right: 12, bottom: 6, left: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="bucket_label" tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={metric === "cost" ? 72 : 56}
              tickFormatter={(value: string | number) =>
                metric === "cost" ? formatCost(Number(value)) : formatCount(Number(value))
              }
            />
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent
                  formatter={(value) => {
                    const n = Number(value)
                    return metric === "cost"
                      ? [formatCost(n), costConfig.total_cost.label]
                      : [formatCount(n), requestConfig.requests.label]
                  }}
                />
              }
            />
            {metric === "cost" ? (
              <Bar
                dataKey="total_cost"
                fill="var(--color-total_cost)"
                maxBarSize={32}
                radius={[0, 0, 0, 0]}
                isAnimationActive={false}
              />
            ) : (
              <Bar
                dataKey="requests"
                fill="var(--color-requests)"
                maxBarSize={28}
                radius={[0, 0, 0, 0]}
                isAnimationActive={false}
              />
            )}
          </BarChart>
        </ChartContainer>
      ) : (
        <div className="flex h-[190px] items-center justify-center text-xs text-muted-foreground">
          {t("chart.emptyTimeseries")}
        </div>
      )}
    </div>
  )
}
