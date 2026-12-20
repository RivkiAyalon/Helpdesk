import { useEffect, useState } from 'react'

/** An HTTP error from our API, with the server's message when it sent one. */
export class ApiError extends Error {
  readonly status: number
  /** Optional machine-readable code from the server, e.g. "STALE_VERSION". */
  readonly code: string | undefined

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** GET a JSON endpoint on our API (same origin; the session cookie is sent automatically). */
export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { signal, headers: { Accept: 'application/json' } })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null
    throw new ApiError(res.status, body?.error ?? res.statusText, body?.code)
  }
  return (await res.json()) as T
}

/** Sends JSON with POST/PATCH/etc. The browser adds our Origin header, which the server checks. */
export async function apiSend<T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string; code?: string } | null
    throw new ApiError(res.status, data?.error ?? res.statusText, data?.code)
  }
  return (await res.json()) as T
}

export type ApiState<T> = { kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; data: T }

/**
 * Loads `path` and reloads whenever it changes. Stale responses are dropped (the request
 * is aborted), and `reload()` fetches again, e.g. from a "try again" button.
 */
export function useApi<T>(path: string): { state: ApiState<T>; reload: () => void; setData: (data: T) => void } {
  const [reloadCount, setReloadCount] = useState(0)
  const key = `${reloadCount}:${path}`
  const [result, setResult] = useState<{ key: string; state: ApiState<T> } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    apiGet<T>(path, controller.signal).then(
      (data) => setResult({ key, state: { kind: 'ready', data } }),
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ key, state: { kind: 'error', error } })
      },
    )
    return () => controller.abort()
  }, [path, key])

  // Until the response for the current key arrives, we are loading.
  const state: ApiState<T> = result?.key === key ? result.state : { kind: 'loading' }
  return {
    state,
    reload: () => setReloadCount((n) => n + 1),
    // Replace the data without refetching, e.g. with the ticket a PATCH returned.
    setData: (data: T) => setResult({ key, state: { kind: 'ready', data } }),
  }
}
