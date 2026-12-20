import { useEffect, useState } from 'react'

/** An HTTP error from our API, with the server's message when it sent one. */
export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** GET a JSON endpoint on our API (same origin; the session cookie is sent automatically). */
export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { signal, headers: { Accept: 'application/json' } })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    throw new ApiError(res.status, body?.error ?? res.statusText)
  }
  return (await res.json()) as T
}

export type ApiState<T> = { kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; data: T }

/**
 * Loads `path` and reloads whenever it changes. Stale responses are dropped (the request
 * is aborted), and `reload()` fetches again, e.g. from a "try again" button.
 */
export function useApi<T>(path: string): { state: ApiState<T>; reload: () => void } {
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
  return { state, reload: () => setReloadCount((n) => n + 1) }
}
