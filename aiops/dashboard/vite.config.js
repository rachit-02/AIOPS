import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: Number(process.env.DASHBOARD_PORT) || 5173,
    // Everything under /api goes to Kira's server. The browser therefore talks
    // to one origin and never needs CORS - and, more importantly, never holds
    // a kubeconfig credential.
    proxy: {
      '/api': {
        // KIRA_API_URL overrides it (e.g. a second Kira server for testing).
        target: process.env.KIRA_API_URL || 'http://127.0.0.1:7777',
        changeOrigin: true,
        // SSE must not be buffered or the streamed tool calls arrive in one
        // burst at the end, which is exactly what the design is built to avoid.
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            if (String(proxyRes.headers['content-type']).includes('text/event-stream')) {
              proxyRes.headers['cache-control'] = 'no-cache, no-transform';
            }
          });
        },
      },
    },
  },
});
