import { defineConfig } from 'vite'

export default defineConfig({
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  server: { host: '127.0.0.1', proxy: { '/api': 'http://127.0.0.1:8000' } },
})
