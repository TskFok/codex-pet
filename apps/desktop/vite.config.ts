import { defineConfig } from 'vite';

export default defineConfig({
  clearScreen: false,
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  assetsInclude: ['**/*.vrm', '**/*.vrma', '**/*.glb'],
  build: {
    target: ['es2022', 'chrome105', 'safari16'],
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          vrm: ['@pixiv/three-vrm', '@pixiv/three-vrm-animation'],
        },
      },
    },
  },
});
