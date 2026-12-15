import { DisconnectReason } from 'baileys'
import { describe, expect, it } from 'vitest'
import { closeOutcome } from '../src/sessions/session.ts'

describe('closeOutcome', () => {
  it('treats the restart right after a QR scan as linking, not an expired QR', () => {
    // What Baileys reports at that moment: the socket is closed and the QR still on screen.
    expect(
      closeOutcome({ code: DisconnectReason.restartRequired, socket: 'closed', showingQr: true, paired: true }),
    ).toBe('connecting')
  })

  it('keeps an automatic reconnect as connecting', () => {
    expect(closeOutcome({ code: 408, socket: 'reconnecting', showingQr: false, paired: true })).toBe('connecting')
  })

  it('reports an expired QR when nobody scanned it', () => {
    expect(closeOutcome({ code: DisconnectReason.timedOut, socket: 'closed', showingQr: true, paired: false })).toBe(
      'qr_expired',
    )
  })

  it('ends the session when WhatsApp logs it out or it is opened elsewhere', () => {
    expect(closeOutcome({ code: DisconnectReason.loggedOut, socket: 'closed', showingQr: false, paired: true })).toBe(
      'logged_out',
    )
    expect(
      closeOutcome({ code: DisconnectReason.connectionReplaced, socket: 'closed', showingQr: false, paired: true }),
    ).toBe('replaced')
    expect(closeOutcome({ code: 500, socket: 'closed', showingQr: false, paired: true })).toBe('error')
  })
})
