import {
  Activity,
  BarChart3,
  BookOpen,
  Code2,
  GitFork,
  KeyRound,
  LogOut,
  Moon,
  PanelLeft,
  ScrollText,
  Server,
  Settings,
  Sparkles,
  Sun,
  X,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { useTheme } from "@/components/theme-provider"
import { setCostMode, useCostMode, type CostViewMode } from "@/lib/cost-mode"
import { setCurrency, useCurrency, type Currency } from "@/lib/currency"
import { cn } from "@/lib/utils"

export type ConsolePage =
  | "monitor"
  | "usage"
  | "providers"
  | "models"
  | "routes"
  | "keys"
  | "logs"
  | "playground"
  | "settings"
  | "api"
  | "design"

const PAGE_SUBTITLE: Record<ConsolePage, string> = {
  monitor: "实时流量概览",
  usage: "用量",
  logs: "请求日志",
  playground: "Playground",
  providers: "渠道管理",
  models: "模型",
  keys: "密钥管理",
  routes: "路由",
  settings: "配置",
  api: "Agent 与 API",
  design: "设计规范展厅",
}

type NavItemDef = {
  page: ConsolePage
  labelKey: string
  icon: React.ComponentType<{ className?: string }>
}

type NavGroupDef = {
  titleKey: string
  items: NavItemDef[]
}

const NAV_GROUPS: NavGroupDef[] = [
  {
    titleKey: "nav.groupOverview",
    items: [
      { page: "monitor", labelKey: "nav.monitor", icon: Activity },
      { page: "usage", labelKey: "nav.usage", icon: BarChart3 },
    ],
  },
  {
    titleKey: "nav.groupObserve",
    items: [
      { page: "playground", labelKey: "nav.playground", icon: Sparkles },
      { page: "logs", labelKey: "nav.logs", icon: ScrollText },
    ],
  },
  {
    titleKey: "nav.groupResources",
    items: [
      { page: "providers", labelKey: "nav.providers", icon: Server },
      { page: "models", labelKey: "nav.models", icon: BookOpen },
      { page: "routes", labelKey: "nav.routes", icon: GitFork },
      { page: "keys", labelKey: "nav.keys", icon: KeyRound },
    ],
  },
  {
    titleKey: "nav.groupSystem",
    items: [
      { page: "settings", labelKey: "nav.settings", icon: Settings },
      { page: "api", labelKey: "nav.api", icon: Code2 },
    ],
  },
]

function SidebarBody({
  activePage,
  collapsed,
  onNavigate,
  logoutPending,
  onLogout,
  onCloseMobile,
}: {
  activePage: ConsolePage
  collapsed: boolean
  onNavigate: (page: ConsolePage) => void
  logoutPending: boolean
  onLogout: () => void
  onCloseMobile?: () => void
}) {
  const { t } = useTranslation()
  const { theme, setTheme } = useTheme()

  const isDark =
    theme === "dark" ||
    (theme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches)

  const toggleTheme = () => {
    setTheme(isDark ? "light" : "dark")
  }

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      {/* Brand */}
      <div
        className={cn(
          "flex h-12 shrink-0 items-center border-b border-sidebar-border",
          collapsed ? "justify-center px-2" : "justify-between px-4",
        )}
      >
        <button
          type="button"
          onClick={() => onNavigate("monitor")}
          className="flex min-w-0 items-center gap-2.5 text-left"
          title="LLM Relay Service"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-[13px] font-extrabold text-sidebar-primary-foreground">
            L
          </span>
          {!collapsed ? (
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[13.5px] font-bold tracking-[-0.01em] text-foreground">
                LLM Relay
              </div>
              <div className="truncate text-[10.5px] text-muted-foreground">
                Gateway Console
              </div>
            </div>
          ) : null}
        </button>

        {onCloseMobile ? (
          <button
            type="button"
            onClick={onCloseMobile}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground md:hidden"
            aria-label={t("common.close")}
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      {/* Grouped Navigation */}
      <nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-2.5 py-4">
        {NAV_GROUPS.map((group) => (
          <div key={group.titleKey} className="flex flex-col gap-0.5">
            {!collapsed ? (
              <div className="px-2.5 pb-1 text-[11px] font-semibold text-muted-foreground">
                {t(group.titleKey)}
              </div>
            ) : (
              <div className="mx-2 my-1 h-px bg-sidebar-border" />
            )}

            {group.items.map(({ page, labelKey, icon: Icon }) => {
              const active = activePage === page
              const label = t(labelKey)
              return (
                <button
                  key={page}
                  type="button"
                  onClick={() => onNavigate(page)}
                  title={collapsed ? label : undefined}
                  className={cn(
                    "flex w-full items-center rounded-lg text-[13px] transition-colors",
                    collapsed ? "h-9 justify-center px-0" : "h-9 gap-2.5 px-2.5",
                    active
                      ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
                      : "text-sidebar-foreground/85 hover:bg-sidebar-accent/70 hover:text-foreground",
                  )}
                >
                  <Icon
                    className={cn(
                      "h-4 w-4 shrink-0",
                      active ? "text-lrs-success" : "text-muted-foreground",
                    )}
                  />
                  {!collapsed ? <span className="truncate">{label}</span> : null}
                </button>
              )
            })}
          </div>
        ))}
      </nav>

      {/* Footer controls */}
      <div className="flex shrink-0 flex-col gap-1 border-t border-sidebar-border p-2.5">
        {!collapsed ? (
          <div className="mb-1 flex items-center justify-between rounded-lg border border-sidebar-border bg-card px-2.5 py-2 text-[11.5px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <span className="lrs-pulse h-[7px] w-[7px] rounded-full bg-lrs-success" />
              {t("nav.live")}
            </span>
            <span className="font-mono text-[10.5px] text-muted-foreground">LRS</span>
          </div>
        ) : null}

        <button
          type="button"
          onClick={toggleTheme}
          title={isDark ? t("nav.themeLight") : t("nav.themeDark")}
          className={cn(
            "flex h-8 w-full items-center rounded-lg text-[12.5px] text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground",
            collapsed ? "justify-center px-0" : "gap-2.5 px-2.5",
          )}
        >
          {isDark ? <Sun className="h-4 w-4 shrink-0" /> : <Moon className="h-4 w-4 shrink-0" />}
          {!collapsed ? (
            <span>{isDark ? t("nav.themeLight") : t("nav.themeDark")}</span>
          ) : null}
        </button>

        <button
          type="button"
          disabled={logoutPending}
          onClick={onLogout}
          title={t("nav.logout")}
          className={cn(
            "flex h-8 w-full items-center rounded-lg text-[12.5px] text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50",
            collapsed ? "justify-center px-0" : "gap-2.5 px-2.5",
          )}
        >
          <LogOut className="h-4 w-4 shrink-0" />
          {!collapsed ? <span>{t("nav.logout")}</span> : null}
        </button>
      </div>
    </div>
  )
}

export function SidebarNav({
  activePage,
  collapsed,
  mobileOpen,
  onCloseMobile,
  onNavigate,
  logoutPending,
  onLogout,
}: {
  activePage: ConsolePage
  collapsed: boolean
  mobileOpen: boolean
  onCloseMobile: () => void
  onNavigate: (page: ConsolePage) => void
  logoutPending: boolean
  onLogout: () => void
}) {
  return (
    <>
      {/* Desktop sidebar */}
      <aside
        className={cn(
          "hidden shrink-0 border-r border-sidebar-border transition-[width] duration-150 md:block",
          collapsed ? "w-[64px]" : "w-[228px]",
        )}
      >
        <SidebarBody
          activePage={activePage}
          collapsed={collapsed}
          onNavigate={onNavigate}
          logoutPending={logoutPending}
          onLogout={onLogout}
        />
      </aside>

      {/* Mobile drawer */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <button
            type="button"
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
            aria-label="Close navigation"
            onClick={onCloseMobile}
          />
          <aside className="relative z-10 h-full w-[248px] max-w-[82vw] border-r border-sidebar-border shadow-xl">
            <SidebarBody
              activePage={activePage}
              collapsed={false}
              onNavigate={onNavigate}
              logoutPending={logoutPending}
              onLogout={onLogout}
              onCloseMobile={onCloseMobile}
            />
          </aside>
        </div>
      ) : null}
    </>
  )
}

export function TopHeader({
  activePage,
  collapsed,
  onToggleSidebar,
  onOpenMobile,
}: {
  activePage: ConsolePage
  collapsed: boolean
  onToggleSidebar: () => void
  onOpenMobile: () => void
}) {
  const { t } = useTranslation()
  const { currency, usdToCnyRate } = useCurrency()
  const costMode = useCostMode()
  const currencyOptions: Currency[] = ["USD", "CNY"]
  const costModeOptions: Array<{ value: CostViewMode; label: string }> = [
    { value: "configured", label: t("nav.costModeConfigured") },
    { value: "list", label: t("nav.costModeList") },
    { value: "actual", label: t("nav.costModeActual") },
  ]

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4 lg:px-6">
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={collapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar")}
          className="hidden h-7 w-7 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:flex"
        >
          <PanelLeft className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onOpenMobile}
          title={t("nav.expandSidebar")}
          className="flex h-7 w-7 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden"
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <div className="flex min-w-0 items-center gap-2 text-[13px]">
          <span className="hidden text-muted-foreground sm:inline">LRS</span>
          <span className="hidden text-muted-foreground/60 sm:inline">/</span>
          <span className="truncate font-semibold text-foreground">
            {PAGE_SUBTITLE[activePage]}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        <div
          role="group"
          aria-label={t("nav.costModeLabel")}
          title={t("nav.costModeHint")}
          className="hidden h-7 items-center rounded-md border border-border bg-secondary p-0.5 text-[11px] font-semibold sm:flex"
        >
          {costModeOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={costMode === option.value}
              onClick={() => setCostMode(option.value)}
              className={cn(
                "h-full rounded-[4px] px-2 transition-colors",
                costMode === option.value
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div
          role="group"
          aria-label={t("nav.currencyLabel")}
          title={`${t("nav.currencyLabel")} · ${t("nav.currencyRateHint", { rate: usdToCnyRate.toFixed(2) })}`}
          className="flex h-7 items-center rounded-md border border-border bg-secondary p-0.5 text-[11px] font-semibold"
        >
          {currencyOptions.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={currency === option}
              onClick={() => setCurrency(option)}
              className={cn(
                "h-full rounded-[4px] px-2 transition-colors",
                currency === option
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option}
            </button>
          ))}
        </div>

        <span className="hidden items-center gap-1.5 rounded-md bg-lrs-success-bg px-2 py-1 text-[11.5px] font-medium text-lrs-success sm:inline-flex">
          <span className="lrs-pulse h-[6px] w-[6px] rounded-full bg-lrs-success" />
          {t("nav.live")}
        </span>
      </div>
    </header>
  )
}
