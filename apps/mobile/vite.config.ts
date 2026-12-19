import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  css: {
    modules: {
      generateScopedName: '[local]',
      localsConvention: 'camelCase',
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        // Do not serve SPA fallback for API/auth routes.
        navigateFallbackDenylist: [
          /^\/oauth\/mcp-dummy\/(authorize|token)(\?|$)/,
          /^\/mcp(\?|$)/,
          /^\/\.well-known\/(oauth-authorization-server|oauth-protected-resource(\/mcp)?)(\?|$)/,
          /^\/(auth|sync|bootstrap|entries|entry-categories|payment-methods|recurring-rules|monthly-balance|monthly-balances|reports|audit-logs|health)(\/|$)/,
        ],
      },
      includeAssets: [
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/maskable-512.png',
        'icons/apple-touch-icon.png',
        'icons/google-g.svg',
      ],
      manifest: {
        name: 'Kakeibo',
        short_name: 'Kakeibo',
        description: 'Cloudflare内で完結する家族向けの家計簿アプリ',
        lang: 'ja',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#21666f',
        background_color: '#f3f2ef',
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: '/icons/maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
    }),
  ],
})
