import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // `vite --mode test` (npm run dev:test) reads CLIENT_PORT and API_URL from server/.env.test,
  // so the test client talks to the test server. Normal dev uses 5173 → 3000.
  const testEnv = mode === 'test' ? loadEnv('test', path.resolve(import.meta.dirname, '../server'), '') : {}

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, './src'),
      },
    },
    server: {
      port: Number(testEnv.CLIENT_PORT ?? 5173),
      strictPort: mode === 'test', // fail rather than silently pick another port
      // Forward API calls to the Express server.
      proxy: {
        '/api': testEnv.API_URL ?? 'http://localhost:3000',
      },
    },
  }
})
