/*
  Author: Runor Ewhro
  description: vite config for the app: local google auth routes, the test setup, worker output and chunk boundaries.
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
  onExchangeCode,
  onRefreshToken,
  type GglAuthEnv,
  type GoogleAuthResult,
} from './src/infra/googleDrive/server/googleOAuthServer'

const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  // `credentialless` allows cross-origin images (e.g. imgbb uploads) without corp headers while the page stays
  // cross-origin isolated (SharedArrayBuffer); `require-corp` blocks them
  'Cross-Origin-Embedder-Policy': 'credentialless',
}

function buildGoogleAuthEnv(mode: string): GglAuthEnv {
  // dev and preview use the server route handler, which reads unprefixed server environment keys
  const env = loadEnv(mode, process.cwd(), '')
  return {
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI: env.GOOGLE_REDIRECT_URI,
  }
}

function sendJson(res: ServerResponse, { body, status }: GoogleAuthResult): void {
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

function createGoogleAuthMiddleware(env: GglAuthEnv) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const requestUrl = req.url ?? ''
    const pathname = requestUrl.split('?')[0]
    if (pathname !== '/api/exchange-code' && pathname !== '/api/refresh-token') {
      next()
      return
    }

    try {
      // local /api auth matches the deployed handlers, and vite serves every other request
      const body = await readRequestBody(req)
      const handler = pathname === '/api/exchange-code'
        ? onExchangeCode
        : onRefreshToken

      sendJson(
        res,
        await handler({
          body,
          env,
          method: req.method,
        }),
      )
    } catch (error) {
      console.error('failed to handle local google auth request', error)
      sendJson(res, {
        body: { error: 'Token exchange failed' },
        status: 500,
      })
    }
  }
}

function googleAuthDevPlugin(env: GglAuthEnv): VitePlugin {
  return {
    name: 'google-auth-dev-api',
    configureServer(server) {
      server.middlewares.use(createGoogleAuthMiddleware(env))
    },
    configurePreviewServer(server) {
      server.middlewares.use(createGoogleAuthMiddleware(env))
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
      // lucide-react-motion 0.5.1 retains unused signatures and components through their displayName writes; move those
      // writes into pure constructors, which keeps used icons' names and animation definitions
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
  plugins: [changelogNoticePlugin(), lucideMotionTreeShakingPlugin(), react(), svgr(), googleAuthDevPlugin(buildGoogleAuthEnv(mode))],
  css: {
    postcss: {
      plugins: [responsivePolicyPostcssPlugin()],
    },
  },
  // exclude brotli-wasm from dep pre-bundling, because it resolves its .wasm asset through import.meta.url
  optimizeDeps: {
    // exclude packages that resolve their .wasm through new URL(..., import.meta.url)
    exclude: ['brotli-wasm', 'wasm-webp'],
  },
  test: {
    globalSetup: ['vitest.globalSetup.ts'],
    setupFiles: ['vitest.setup.ts'],
    // the leaderboard service's Durable Objects run in-process under test
    // (services/leaderboard/tests/durableObjects.ts)
    alias: { 'cloudflare:workers': path.resolve(__dirname, 'services/leaderboard/tests/cloudflareWorkers.ts') },
    // limit concurrent workers, because calculation suites hydrate large registries and the full suite otherwise exhausts
    // memory next to lint and builds
    maxWorkers: 4,
    // local-only archives are excluded from the test surface
    exclude: [...configDefaults.exclude, 'legacy/**', 'scripts/**', '**/.wrangler/**'],
  },
  worker: {
    format: 'es',
  },
  build: {
    rollupOptions: {
      // reader.html is the leaderboard's card reader page (services/leaderboard)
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
    // the leaderboard service runs on its own worker, locally as `wrangler dev` in services/leaderboard (port 8787 unless
    // LB_DEV_ORIGIN is set)
    proxy: {
      '/api/lb': { target: process.env.LB_DEV_ORIGIN ?? 'http://localhost:8787', changeOrigin: true },
      '/api/shares': { target: process.env.LB_DEV_ORIGIN ?? 'http://localhost:8787', changeOrigin: true },
    },
    watch: {
      // limit the watch set to files the app serves; services/ has 100k+ constantly changing cache and wrangler state
      // files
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
      // the leaderboard service's only imports of the app (services/leaderboard/tsconfig.json maps the same three)
      '@lb/contract': path.resolve(__dirname, 'src/domain/leaderboard'),
      '@lb/scoring': path.resolve(__dirname, 'src/engine/leaderboard/index.ts'),
      '@lb/parser-version': path.resolve(__dirname, 'src/engine/echoParser/version.ts'),
    },
  },
}))
