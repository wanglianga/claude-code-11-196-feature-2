import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// 纯静态站点：base 用相对路径，dist/ 交由受控配图网关（server/gateway.mjs）托管。
// 多页入口：
//  - index.html        馆员发布台（含受控配图申报、审定、发布、撤回）
//  - viewer/index.html 访客公开窗口（独立 bundle，不含任何馆内素材信息与馆员令牌）
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'esnext',
    sourcemap: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        viewer: resolve(__dirname, 'viewer/index.html'),
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 本地开发：前端跑 5173，/api 代理到网关（npm start，默认 8080）
    proxy: {
      '/api': {
        target: process.env.GATEWAY_ORIGIN || 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
});
