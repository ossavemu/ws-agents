import { clerkMiddleware } from '@clerk/astro/server'

const PROTECTED = [/^\/(app|admin|franquicia|invitacion)(\/|$)/, /^\/api\/(whatsapp|assistant|catalogo)(\/|$)/]

export const onRequest = clerkMiddleware((auth, context, next) => {
  const { pathname } = context.url
  if (PROTECTED.some((pattern) => pattern.test(pathname))) {
    const { userId } = auth()
    if (!userId) {
      if (pathname.startsWith('/api/')) {
        return new Response(JSON.stringify({ error: 'unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }
      // A plain redirect: Clerk's redirectToSignIn() crashes in keyless dev mode
      // (@clerk/astro 4.1.44 reads the missing secret key to decide dev vs prod).
      const back = encodeURIComponent(context.url.pathname + context.url.search)
      return context.redirect(`/sign-in?redirect_url=${back}`)
    }
  }
  return next()
})
