export type WhatsAppChatKind = 'dm' | 'group' | 'broadcast' | 'unknown'

export interface WhatsAppContainer {
  kind: 'consumer' | 'business' | 'family' | 'custom'
  containerPath: string
  databasePath: string
  exists: boolean
  readable: boolean
}

export interface WhatsAppChat {
  id: number
  jid: string | null
  displayName: string | null
  kind: WhatsAppChatKind
  participants: string[]
  lastMessageAt: Date | null
  lastMessageAtRaw: number | null
  lastText: string | null
  messageCount: number
  unreadCount: number
  archived: boolean
  hidden: boolean
  removed: boolean
}

export interface WhatsAppAttachment {
  id: number
  messageId: number | null
  localPath: string | null
  resolvedPath: string | null
  exists: boolean
  fileSize: number | null
  title: string | null
  authorName: string | null
  durationSeconds: number | null
  mediaUrlPresent: boolean
}

export interface WhatsAppMessage {
  id: number
  externalId: string | null
  chatId: number
  chatJid: string | null
  chatName: string | null
  text: string
  date: Date | null
  dateRaw: number | null
  sentDate: Date | null
  isFromMe: boolean
  fromJid: string | null
  toJid: string | null
  pushName: string | null
  messageType: number
  status: number
  attachments: WhatsAppAttachment[]
}

export interface WhatsAppMessageFilter {
  since?: Date
  until?: Date
  fromJid?: string
  limit?: number
}

export interface WhatsAppSchemaInfo {
  compatible: boolean
  missing: string[]
  tables: string[]
}

export interface CapabilityErrorShape {
  error: string
  code: 'CAPABILITY_DISABLED' | 'SCHEMA_UNSUPPORTED'
  capability: string
  blocked: true
}
