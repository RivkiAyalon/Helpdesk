import { Navigate, Outlet } from 'react-router'
import { authClient } from '@/lib/auth-client.ts'

/**
 * Route guard for admin-only pages: agents go to /. Nest it inside RequireAuth,
 * which handles signed-out users.
 * This only hides pages in the UI. Admin-only API routes use requireAdmin on the server.
 */
export default function RequireAdmin() {
  const { data: session, isPending } = authClient.useSession()

  if (isPending) return null
  if (session?.user.role !== 'ADMIN') return <Navigate to="/" replace />
  return <Outlet />
}
