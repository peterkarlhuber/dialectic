import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Built assets are served by Fastify (same origin, CSP default-src 'self'). No CDN, no remote fonts.
export default defineConfig({
  root: new URL('.', import.meta.url).pathname,
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true, sourcemap: false, assetsInlineLimit: 0, chunkSizeWarningLimit: 1200 },
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
});
