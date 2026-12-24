/*
  Author: Runor Ewhro
  description: configures Vite development routes, worker builds and the test environment.
*/

import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { configDefaults, defineConfig } from 'vitest/config'
import { loadEnv, type Plugin as VitePlugin } from 'vite'
import type { Root } from 'postcss'
import react from '@vitejs/plugin-react'
import svgr from 'vite-plugin-svgr'
import responsivePolicy from './src/shared/responsive/policy.json'
import { changelogNoticePlugin } from './tools/content/buildChangelogNotice'
import {
  exchangeCode,
  fieldsOf,
  refreshToken,
  type DriveClient,
  type DriveReply,
} from './services/app/src/platform/features/google/drive.ts'

const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  // allow cross-origin images without CORP headers while preserving isolation for SharedArrayBuffer
  'Cross-Origin-Embedder-Policy': 'credentialless',
}

function buildGoogleClient(mode: string): DriveClient {
  // dev and preview serve drive sync's token routes, with the unprefixed server environment keys
  const env = loadEnv(mode, process.cwd(), '')
  return {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: env.GOOGLE_REDIRECT_URI ?? '',
  }
}

function sendJson(res: ServerResponse, { body, status }: DriveReply): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  return await new Promise((resolve, reject) => {
    let body = ''

    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      resolve(body)
    })
    req.on('error', reject)
  })
}

const DRIVE_ROUTES: Record<string, typeof exchangeCode> = {
  '/api/exchange-code': exchangeCode,
  '/api/refresh-token': refreshToken,
}

function createGoogleAuthMiddleware(client: DriveClient) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    // local /api auth matches the deployed routes (services/app google/routes.ts), and vite serves every other request
    const answer = DRIVE_ROUTES[(req.url ?? '').split('?')[0]]
    if (!answer) {
      next()
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, { body: { error: 'Method not allowed' }, status: 405 })
      return
    }

    try {
      sendJson(res, await answer(client, fieldsOf(await readRequestBody(req))))
    } catch (error) {
      console.error('failed to handle local google auth request', error)
      sendJson(res, {
        body: { error: 'Token exchange failed' },
        status: 500,
      })
    }
  }
}

function googleAuthDevPlugin(client: DriveClient): VitePlugin {
  return {
    name: 'google-auth-dev-api',
    configureServer(server) {
      server.middlewares.use(createGoogleAuthMiddleware(client))
    },
    configurePreviewServer(server) {
      server.middlewares.use(createGoogleAuthMiddleware(client))
    },
  }
}

function responsivePolicyPostcssPlugin() {
  const substitutions: Record<string, string> = {
    __APP_LAYOUT_MIN_WIDTH_PX__: String(responsivePolicy.layoutMinWidthPx),
    __APP_DENSE_LAYOUT_MAX_PX__: String(responsivePolicy.breakpointsPx.denseLayoutMax),
    __APP_STACK_LAYOUT_MAX_PX__: String(responsivePolicy.breakpointsPx.stackLayoutMax),
    __APP_WIDE_RAIL_MIN_PX__: String(responsivePolicy.breakpointsPx.wideRailMin),
  }

  return {
    postcssPlugin: 'responsive-policy',
    Once(root: Root) {
      const replace = (source: string) => {
        let transformed = source
        for (const [placeholder, value] of Object.entries(substitutions)) {
          transformed = transformed.replaceAll(placeholder, value)
        }
        return transformed
      }

      root.walkDecls((declaration) => {
        declaration.value = replace(declaration.value)
      })
      root.walkAtRules((rule) => {
        rule.params = replace(rule.params)
      })

      const transformed = root.toString()
      if (transformed.includes('__APP_')) {
        throw new Error('Unknown responsive policy placeholder in compiled CSS')
      }
    },
  }
}

function lucideMotionTreeShakingPlugin(): VitePlugin {
  return {
    name: 'lucide-motion-tree-shaking',
    transform(source, id) {
      if (!id.replaceAll('\\', '/').endsWith('/node_modules/lucide-react-motion/dist/index.js')) return null
      // move lucide-react-motion 0.5.1 displayName writes into pure constructors to allow removal of unused icons
      const code = source
        .replaceAll('= compose(', '= /* @__PURE__ */ compose(')
        .replace(
          /function (\w+)\(props\) \{([\s\S]*?)\n\}\n\1\.displayName = ("[^"]+");/g,
          'var $1 = /* @__PURE__ */ Object.assign(function $1(props) {$2\n}, { displayName: $3 });',
        )
      return code === source ? null : { code, map: null }
    },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [changelogNoticePlugin(), lucideMotionTreeShakingPlugin(), react(), svgr(), googleAuthDevPlugin(buildGoogleClient(mode))],
  css: {
    postcss: {
      plugins: [responsivePolicyPostcssPlugin()],
    },
  },
  // exclude brotli-wasm from prebundling because it resolves its WASM asset through import.meta.url
  optimizeDeps: {
    // exclude packages that resolve their .wasm through new URL(..., import.meta.url)
    exclude: ['brotli-wasm', 'wasm-webp'],
  },
  test: {
    globalSetup: ['vitest.globalSetup.ts'],
    setupFiles: ['vitest.setup.ts'],
    // the server's Durable Objects run in-process under test
    // (services/app/tests/durableObjects.ts)
    alias: { 'cloudflare:workers': path.resolve(__dirname, 'services/app/tests/cloudflareWorkers.ts') },
    // limit memory use across workers that load the calculation registries
    maxWorkers: 4,
    // exclude local archives from test discovery
    exclude: [...configDefaults.exclude, 'legacy/**', 'scripts/**', '**/.wrangler/**'],
  },
  worker: {
    format: 'es',
  },
  build: {
    rollupOptions: {
      // reader.html is the leaderboard's card reader page (services/app)
      input: {
        main: path.resolve(__dirname, 'index.html'),
        reader: path.resolve(__dirname, 'reader.html'),
      },
      output: {
        manualChunks(id) {
          if (id.endsWith('/src/shared/lib/displayAssets.generated.json')) {
            return 'display-assets'
          }
          if (id.includes('node_modules')) {
            if (id.includes('/lucide-react-motion/')) {
              return 'motion-icons-vendor'
            }
            if (['/motion/', '/framer-motion/', '/motion-dom/', '/motion-utils/'].some((name) => id.includes(name))) {
              return 'motion-vendor'
            }
            // stable vendor groups, so a change in simulation code leaves framework and icon chunks cached
            if (
              id.includes('/react/') ||
              id.includes('/react-dom/') ||
              id.includes('/react-router-dom/') ||
              id.includes('/zustand/')
            ) {
              return 'react-core'
            }

            if (id.includes('/react-icons/')) {
              return 'icons-vendor'
            }

            if (id.includes('/zod/')) {
              return 'schema-vendor'
            }

            if (
              id.includes('/@radix-ui/') ||
              id.includes('/lucide-react/') ||
              id.includes('/react-resizable-panels/')
            ) {
              return 'ui-vendor'
            }
          }

          if (
            id.includes('/src/data/gameData/') ||
            id.includes('/src/domain/gameData/')
          ) {
            return 'simulation-effects'
          }
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5174,
    headers: crossOriginIsolationHeaders,
    // proxy to the app worker on port 8787 unless LB_DEV_ORIGIN specifies another origin
    proxy: {
      // route Drive sign-in through the site worker
      '^/api/(?!exchange-code|refresh-token)': { target: process.env.LB_DEV_ORIGIN ?? 'http://localhost:8787', changeOrigin: true },
    },
    watch: {
      // exclude service caches and Wrangler state from the file watcher
      ignored: [
        '**/.git/**', '**/node_modules/**', '**/dist/**', '**/.idea/**',
        '**/.wrangler/**', '**/.cache/**',
        '**/services/**', '**/scripts/**', '**/ingest/**', '**/rotation-exports/**', '**/legacy/**',
      ],
    },
  },
  preview: {
    headers: crossOriginIsolationHeaders,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // match the site imports allowed by services/app/tsconfig.json
      '@app/property': path.resolve(__dirname, 'src/app/property.ts'),
      '@app/contract': path.resolve(__dirname, 'src/domain/app'),
      '@lb/contract': path.resolve(__dirname, 'src/domain/leaderboard'),
      '@lb/scoring': path.resolve(__dirname, 'src/engine/leaderboard/index.ts'),
      '@lb/parser-version': path.resolve(__dirname, 'src/engine/echoParser/version.ts'),
    },
  },
}))
