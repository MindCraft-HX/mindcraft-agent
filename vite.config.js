import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import electron from 'vite-plugin-electron/simple'

export default defineConfig({
  optimizeDeps: {
    // Restrict the dev dependency scan to the real app entry. Without this,
    // Vite globs every **/*.html under the repo root, including local-only
    // scratch output (.claude/, test-results/, docs/) that can contain tens of
    // thousands of files and junctions to external toolchains, which stalls
    // dev startup and prevents the renderer route from loading.
    entries: ['index.html'],
  },
  server: {
    host: '127.0.0.1',
    port: 16288,
    cors: true,
    watch: {
      // Keep the file watcher out of local-only directories that are not part
      // of the app source. Several are gitignored and may contain large
      // fixtures or directory junctions (e.g. .claude/ QA scratch homes).
      ignored: [
        '**/.claude/**',
        '**/.codex/**',
        '**/.cursor/**',
        '**/.continue/**',
        '**/.worktrees/**',
        '**/docs/**',
        '**/logs/**',
        '**/releases/**',
        '**/release/**',
        '**/dist/**',
        '**/dist-electron/**',
        '**/dist_electron/**',
        '**/dist-ssr/**',
        '**/coverage/**',
        '**/playwright-report/**',
        '**/test-results/**',
        '**/private/**',
        '**/_test/**',
        '**/__pycache__/**',
        '**/session-registry/**',
        '**/simple-chat/**',
        '**/diagnostics/**',
        '**/dev-plugins/**',
      ],
    },
    proxy: {
      '/abc': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
  plugins: [
    vue(),
    electron({
      main: {
        entry: 'electron/main.js',
      },
      preload: {
        input: 'electron/preload.js',
      },
    }),
  ],
  resolve: {
    alias: {
      '@mindcraft/agent/render': fileURLToPath(new URL('./packages/agent/src/components/agentCommon/render.js', import.meta.url)),
      '@mindcraft/agent': fileURLToPath(new URL('./packages/agent/src/index.js', import.meta.url)),
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  externals: {
    'electron-screenshots': 'require("electron-screenshots")',
  },
  css: {
    preprocessorOptions: {
      scss: {
        silenceDeprecations: ['legacy-js-api'],
      },
    },
  },
  envDir: './config',
  base: './',
  build: {
    chunkSizeWarningLimit: 3000,
    polyfillDynamicImport: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return

          if (id.includes('/@datatraccorporation/markdown-it-mermaid/node_modules/mermaid/')) {
            return 'vendor-mermaid-legacy'
          }

          if (
            id.includes('/@datatraccorporation/markdown-it-mermaid/') ||
            id.includes('/markdown-it-mermaid/')
          ) {
            return 'vendor-diagrams'
          }

          if (
            id.includes('/markdown-it/') ||
            id.includes('/highlight.js/') ||
            id.includes('/katex/') ||
            id.includes('/vue-katex-auto-render/')
          ) {
            return 'vendor-markdown'
          }

        },
      },
    },
  },
})
