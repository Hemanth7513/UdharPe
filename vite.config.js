import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'logo.png', 'logo.svg'],
      manifest: {
        id: '/',
        name: 'UdharPe Ledger',
        short_name: 'UdharPe',
        description: 'Business Credit & Digital Ledger Platform',
        start_url: '/dashboard',
        scope: '/',
        orientation: 'portrait-primary',
        categories: ['business', 'finance'],
        theme_color: '#18181b',
        background_color: '#f4f4f5',
        display: 'standalone',
        icons: [
          {
            src: '/logo.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/logo.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          },
          {
            src: '/logo.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any'
          }
        ]
      },
      workbox: {
        navigateFallback: '/index.html',
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        globIgnores: ['**/jspdf*', '**/html2canvas*', '**/AreaChart*']
      }
    })
  ],
})
