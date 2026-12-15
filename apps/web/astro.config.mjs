// @ts-check
import clerk from '@clerk/astro'
import vercel from '@astrojs/vercel'
import { esES } from '@clerk/localizations'
import { defineConfig } from 'astro/config'

const building = process.argv.includes('build')

export default defineConfig({
  devToolbar: { enabled: false },
  output: 'server',
  adapter: vercel(),
  integrations: [
    clerk({
      localization: esES,
      signInUrl: '/sign-in',
      signUpUrl: '/sign-up',
      signInFallbackRedirectUrl: '/app',
      signUpFallbackRedirectUrl: '/app',
    }),
  ],
  vite: {
    // Development reads the monorepo's root .env, like the daemon.
    envDir: '../..',
    // The deployed build talks to Turso over HTTP: the web client needs no native module,
    // which Vercel's functions do not ship (Cannot find module '@libsql/linux-x64-gnu').
    // `astro dev` keeps the native client for the local file database.
    resolve: building
      ? {
          alias: [
            { find: /^@libsql\/client$/, replacement: '@libsql/client/web' },
            { find: /^drizzle-orm\/libsql$/, replacement: 'drizzle-orm/libsql/web' },
          ],
        }
      : {},
  },
  security: { checkOrigin: true },
})
