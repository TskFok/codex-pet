import { defineConfig } from 'vitest/config';

export default defineConfig({
  clearScreen: false,
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  assetsInclude: ['**/*.vrm', '**/*.vrma', '**/*.glb'],
  // 部分用例会加载真实 VRM 模型，机器繁忙时可能超过默认的 5 秒而误报失败。
  test: { testTimeout: 30_000 },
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
