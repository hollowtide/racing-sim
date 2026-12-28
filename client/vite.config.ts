import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 5173,
    open: false,
    // The multiplayer server (npm run dev starts both).
    proxy: { '/ws': { target: 'ws://localhost:8787', ws: true } },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    // Rapier ships its WASM inlined as base64, so the bundle is large by design (~1.8 MB gzip).
    chunkSizeWarningLimit: 6000,
  },
});
