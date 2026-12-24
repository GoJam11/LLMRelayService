import { useEffect, useSyncExternalStore } from "react"

export type Currency = "USD" | "CNY"

export type CurrencyState = {
  currency: Currency
  /** CNY per 1 USD. */
  usdToCnyRate: number
}

const CURRENCY_STORAGE_KEY = "lrs.currency"
const RATE_CACHE_STORAGE_KEY = "lrs.usdCnyRate"
const RATE_CACHE_TTL_MS = 12 * 60 * 60 * 1000
const RATE_FETCH_TIMEOUT_MS = 8000
const RATE_ENDPOINT = "https://open.er-api.com/v6/latest/USD"

export const FALLBACK_USD_TO_CNY_RATE = 7.2

type RateCache = {
  rate: number
  fetchedAt: number
}

function isCurrency(value: string | null): value is Currency {
  return value === "USD" || value === "CNY"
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
    // Ignore storage failures (private mode / quota); the in-memory value still applies.
  }
}

function readStoredCurrency(): Currency {
  const stored = readStorage(CURRENCY_STORAGE_KEY)
  return isCurrency(stored) ? stored : "USD"
}

function readCachedRate(): RateCache | null {
  const raw = readStorage(RATE_CACHE_STORAGE_KEY)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    const rate = Number((parsed as RateCache | null)?.rate)
    const fetchedAt = Number((parsed as RateCache | null)?.fetchedAt)
    if (Number.isFinite(rate) && rate > 0 && Number.isFinite(fetchedAt)) {
      return { rate, fetchedAt }
    }
  } catch {
    // Ignore malformed cache entries.
  }
  return null
}

let state: CurrencyState = {
  currency: readStoredCurrency(),
  usdToCnyRate: readCachedRate()?.rate ?? FALLBACK_USD_TO_CNY_RATE,
}

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribeCurrency(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getCurrencyState(): CurrencyState {
  return state
}

export function setCurrency(currency: Currency): void {
  if (!isCurrency(currency) || currency === state.currency) return
  writeStorage(CURRENCY_STORAGE_KEY, currency)
  state = { ...state, currency }
  emit()
}

let pendingRateRequest: Promise<void> | null = null

function hasFreshRateCache(): boolean {
  const cached = readCachedRate()
  return cached != null && Date.now() - cached.fetchedAt < RATE_CACHE_TTL_MS
}

/** Fetch the USD→CNY rate at most once per TTL; failures keep the cached/fallback rate. */
export function refreshExchangeRate(force = false): Promise<void> {
  if (!force && hasFreshRateCache()) return Promise.resolve()
  if (pendingRateRequest) return pendingRateRequest

  pendingRateRequest = (async () => {
    const controller = new AbortController()
    const timeout = globalThis.setTimeout(() => controller.abort(), RATE_FETCH_TIMEOUT_MS)
    try {
      const response = await fetch(RATE_ENDPOINT, { signal: controller.signal })
      if (!response.ok) return
      const payload: unknown = await response.json()
      const rate = Number((payload as { rates?: { CNY?: unknown } } | null)?.rates?.CNY)
      if (!Number.isFinite(rate) || rate <= 0) return
      const cache: RateCache = { rate, fetchedAt: Date.now() }
      writeStorage(RATE_CACHE_STORAGE_KEY, JSON.stringify(cache))
      state = { ...state, usdToCnyRate: rate }
      emit()
    } catch {
      // Public rate API unreachable: keep using the cached or fallback rate.
    } finally {
      globalThis.clearTimeout(timeout)
      pendingRateRequest = null
    }
  })()

  return pendingRateRequest
}

export function getCurrencySymbol(currency: Currency = state.currency): string {
  return currency === "CNY" ? "¥" : "$"
}

export function convertUsdToDisplayAmount(
  usd: number,
  currencyState: CurrencyState = state,
): number {
  return currencyState.currency === "CNY" ? usd * currencyState.usdToCnyRate : usd
}

export function convertDisplayAmountToUsd(
  amount: number,
  currencyState: CurrencyState = state,
): number {
  return currencyState.currency === "CNY" ? amount / currencyState.usdToCnyRate : amount
}

export function useCurrency(): CurrencyState {
  const value = useSyncExternalStore(subscribeCurrency, getCurrencyState, getCurrencyState)

  useEffect(() => {
    if (value.currency === "CNY") {
      void refreshExchangeRate()
    }
  }, [value.currency])

  return value
}
