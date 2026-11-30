import { createAuthClient } from 'better-auth/react'

// No baseURL: the client and API share an origin (Vite proxies /api to the server),
// so requests go to /api/auth/* and the session cookie stays first-party.
export const authClient = createAuthClient()
