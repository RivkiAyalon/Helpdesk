import { useState } from 'react'
import { Link, Outlet, useNavigate } from 'react-router'
import { authClient } from '../lib/auth-client.ts'

export default function Layout() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <NavBar />
      <Outlet />
    </div>
  )
}

function NavBar() {
  const { data: session, isPending } = authClient.useSession()
  const navigate = useNavigate()
  const [signingOut, setSigningOut] = useState(false)

  async function handleSignOut() {
    setSigningOut(true)
    await authClient.signOut()
    setSigningOut(false)
    // The cached session may not be cleared yet; the flag stops LoginPage
    // from treating it as "already signed in" and bouncing back to /.
    navigate('/login', { replace: true, state: { signedOut: true } })
  }

  return (
    <header className="border-b border-slate-200 bg-white">
      <nav className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
        <Link to="/" className="text-lg font-semibold">
          מוקד התמיכה
        </Link>

        {isPending ? null : session ? (
          <div className="flex min-w-0 items-center gap-3">
            <Link to="/tickets" className="text-sm font-medium text-slate-700 hover:underline">
              פניות
            </Link>
            {session.user.role === 'ADMIN' && (
              <Link to="/users" className="text-sm font-medium text-slate-700 hover:underline">
                משתמשים
              </Link>
            )}
            {session.user.role === 'ADMIN' && (
              <Link to="/outbox" className="text-sm font-medium text-slate-700 hover:underline">
                תור שליחה
              </Link>
            )}
            <span className="truncate text-sm text-slate-700">{session.user.name}</span>
            <button
              type="button"
              onClick={handleSignOut}
              disabled={signingOut}
              className="shrink-0 rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-100 disabled:opacity-50"
            >
              {signingOut ? 'מתנתקים…' : 'התנתקות'}
            </button>
          </div>
        ) : (
          <Link to="/login" className="text-sm font-medium text-blue-700 hover:underline">
            התחברות
          </Link>
        )}
      </nav>
    </header>
  )
}
