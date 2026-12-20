import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { moexAgent } from './proxy/moexTls.ts'

export default defineConfig({
  plugins: [react()],
  // Development twin of proxy/worker.ts: the sources a browser can't call directly, same-origin.
  server: {
    proxy: {
      // MOEX's certificate is of the Russian Trusted Root CA: the agent trusts it, for MOEX only.
      '/api/moex': {
        target: 'https://iss.moex.com',
        changeOrigin: true,
        agent: moexAgent(),
        rewrite: (path) => path.replace(/^\/api\/moex/, '/iss'),
      },
      '/api/cboe': {
        target: 'https://cdn.cboe.com',
        changeOrigin: true,
        followRedirects: true, // the CDN 307-redirects to cdn-api.cboe.com
        rewrite: (path) => path.replace(/^\/api\/cboe/, '/api/global/delayed_quotes'),
      },
      '/api/treasury': {
        target: 'https://www.treasurydirect.gov',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/treasury/, '/TA_WS'),
      },
      '/api/firds': {
        target: 'https://registers.esma.europa.eu',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/firds/, '/solr'),
      },
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'proxy/**/*.test.ts'],
    setupFiles: ['src/test/setup.ts'],
  },
})
