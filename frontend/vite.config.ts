import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: Number(process.env.KLYRO_WEB_PORT ?? 5180),
    proxy: { '/api': { target: process.env.KLYRO_API_TARGET ?? 'http://127.0.0.1:8787', rewrite: (p) => p.replace(/^\/api/, '') } },
  },
})
