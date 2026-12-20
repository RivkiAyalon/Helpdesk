import { Navigate, Outlet, useLocation } from 'react-router'
import { authClient } from '@/lib/auth-client.ts'

/**
 * Route guard for pages that need a signed-in user: signed-out users go to /login,
 * which sends them back here after they sign in.
 * The API enforces this too (requireAuth), so the guard is for the UI, not for security.
 */
export default function RequireAuth() {
  const { data: session, isPending } = authClient.useSession()
  const location = useLocation()

  if (isPending) return null
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  return <Outlet />
}
