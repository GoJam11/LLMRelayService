import { useSyncExternalStore } from "react"

export type CostViewMode = "configured" | "list" | "actual"

const COST_MODE_STORAGE_KEY = "lrs.costMode"

function isCostViewMode(value: string | null): value is CostViewMode {
  return value === "configured" || value === "list" || value === "actual"
}

function readStorage(key: string): string | null {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Ignore storage failures (private mode / quota).
  }
}

let currentCostMode: CostViewMode = (() => {
  const stored = readStorage(COST_MODE_STORAGE_KEY)
  return isCostViewMode(stored) ? stored : "configured"
})()

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribeCostMode(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getCostMode(): CostViewMode {
  return currentCostMode
}

export function setCostMode(mode: CostViewMode): void {
  if (!isCostViewMode(mode) || mode === currentCostMode) return
  writeStorage(COST_MODE_STORAGE_KEY, mode)
  currentCostMode = mode
  emit()
}

export function useCostMode(): CostViewMode {
  return useSyncExternalStore(subscribeCostMode, getCostMode, () => "configured")
}
