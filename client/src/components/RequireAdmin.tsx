import { Navigate, Outlet, useLocation } from 'react-router'
import { authClient } from '@/lib/auth-client.ts'

/**
 * Route guard for admin-only pages: signed-out users go to /login, agents go to /.
 * This only hides pages in the UI. Admin-only API routes must check the role on the server too.
 */
export default function RequireAdmin() {
  const { data: session, isPending } = authClient.useSession()
  const location = useLocation()

  if (isPending) return null
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (session.user.role !== 'ADMIN') return <Navigate to="/" replace />
  return <Outlet />
}
