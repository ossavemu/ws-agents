import type { APIRoute } from 'astro'
import type { SessionState } from '@ws-agents/core/daemon-api'
import { daemonRoutes } from '@ws-agents/core/daemon-api'
import QRCode from 'qrcode'
import { withBusiness } from '../../../lib/api.ts'
import { daemon } from '../../../lib/daemon.ts'

/** Relay the daemon's session events to the browser, with the QR already drawn as SVG. */
export const GET: APIRoute = (ctx) =>
  withBusiness(ctx, async (business) => {
    const upstream = await daemon(daemonRoutes.events(business.id), { signal: ctx.request.signal })
    if (!upstream.ok || !upstream.body) {
      return new Response('event: error\ndata: {}\n\n', {
        status: 502,
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    const reader = upstream.body.getReader()
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { value, done } = await reader.read()
        if (done) {
          controller.close()
          return
        }
        buffer += decoder.decode(value, { stream: true })
        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          const chunk = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          controller.enqueue(encoder.encode(`${await rewrite(chunk)}\n\n`))
          boundary = buffer.indexOf('\n\n')
        }
      },
      cancel() {
        void reader.cancel()
      },
    })
    let buffer = ''
    return new Response(stream, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' },
    })
  })

async function rewrite(chunk: string): Promise<string> {
  const data = chunk
    .split('\n')
    .find((line) => line.startsWith('data:'))
    ?.slice(5)
    .trim()
  if (!chunk.includes('event: state') || !data) {
    return chunk
  }
  const state = JSON.parse(data) as SessionState & { qrSvg?: string }
  if (state.qr) {
    state.qrSvg = await QRCode.toString(state.qr, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' })
  }
  delete (state as { qr?: string | null }).qr
  return `event: state\ndata: ${JSON.stringify(state)}`
}
