// @ts-check
import clerk from '@clerk/astro'
import vercel from '@astrojs/vercel'
import { esES } from '@clerk/localizations'
import { defineConfig } from 'astro/config'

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
  // Development reads the monorepo's root .env, like the daemon.
  vite: { envDir: '../..' },
  security: { checkOrigin: true },
})
