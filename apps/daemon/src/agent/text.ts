import type { proto } from 'baileys'

export type Inbound =
  | { kind: 'text'; text: string }
  | { kind: 'media'; media: 'audio' | 'image' | 'video' | 'document' | 'sticker'; caption: string }
  | { kind: 'ignored' }

/** Unwrap ephemeral, view-once and edited envelopes. */
function unwrap(message: proto.IMessage | null | undefined): proto.IMessage | undefined {
  let current = message ?? undefined
  for (let depth = 0; current && depth < 5; depth += 1) {
    const inner =
      current.ephemeralMessage?.message ??
      current.viewOnceMessage?.message ??
      current.viewOnceMessageV2?.message ??
      current.documentWithCaptionMessage?.message ??
      current.editedMessage?.message
    if (!inner) {
      return current
    }
    current = inner
  }
  return current
}

export function readInbound(message: proto.IMessage | null | undefined): Inbound {
  const content = unwrap(message)
  if (!content) {
    return { kind: 'ignored' }
  }
  const text = content.conversation ?? content.extendedTextMessage?.text
  if (text?.trim()) {
    return { kind: 'text', text: text.trim() }
  }
  if (content.audioMessage) {
    return { kind: 'media', media: 'audio', caption: '' }
  }
  if (content.imageMessage) {
    return { kind: 'media', media: 'image', caption: content.imageMessage.caption?.trim() ?? '' }
  }
  if (content.videoMessage) {
    return { kind: 'media', media: 'video', caption: content.videoMessage.caption?.trim() ?? '' }
  }
  if (content.documentMessage) {
    return { kind: 'media', media: 'document', caption: content.documentMessage.caption?.trim() ?? '' }
  }
  if (content.stickerMessage) {
    return { kind: 'media', media: 'sticker', caption: '' }
  }
  return { kind: 'ignored' }
}

/** Turn common Markdown from models into WhatsApp formatting. */
export function toWhatsApp(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '_$1_')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label: string, url: string) =>
      label === url ? url : `${label}: ${url}`,
    )
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
