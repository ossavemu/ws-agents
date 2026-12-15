import type { proto } from 'baileys'

export type MediaKind = 'audio' | 'image' | 'video' | 'document' | 'sticker'

export type Inbound =
  | { kind: 'text'; text: string }
  | { kind: 'media'; media: MediaKind; caption: string; mimetype: string; fileName: string; bytes: number }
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

/** A media message with what the reader needs to fetch and read it. */
function media(
  kind: MediaKind,
  part: { caption?: string | null; mimetype?: string | null; fileLength?: unknown; fileName?: string | null },
): Inbound {
  return {
    kind: 'media',
    media: kind,
    caption: part.caption?.trim() ?? '',
    mimetype: part.mimetype ?? '',
    fileName: part.fileName ?? '',
    bytes: Number(part.fileLength ?? 0) || 0,
  }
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
    return media('audio', { ...content.audioMessage, caption: '' })
  }
  if (content.imageMessage) {
    return media('image', content.imageMessage)
  }
  if (content.videoMessage) {
    return media('video', content.videoMessage)
  }
  if (content.documentMessage) {
    return media('document', content.documentMessage)
  }
  if (content.stickerMessage) {
    return media('sticker', { mimetype: content.stickerMessage.mimetype })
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
