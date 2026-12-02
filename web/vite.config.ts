import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * Multi-page static build. Each HTML entry becomes its own page in dist/,
 * which Vercel serves from the CDN. No framework.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@arena/shared': resolve(__dirname, '../packages/shared/src/index.ts'),
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'index.html'),
        lobby: resolve(__dirname, 'lobby.html'),
        game: resolve(__dirname, 'game.html'),
        controller: resolve(__dirname, 'controller.html'),
        practice: resolve(__dirname, 'practice.html'),
      },
    },
  },
  server: { host: true, port: 5173 }, // host:true exposes LAN IP for phone testing
});
