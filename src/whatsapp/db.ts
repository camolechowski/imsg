import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { openReadOnly, type SqlDatabase, type SqlStatement } from '../sqlite'
import { resolveWhatsAppDbPath } from './discovery'
import type {
  WhatsAppAttachment,
  WhatsAppChat,
  WhatsAppChatKind,
  WhatsAppMessage,
  WhatsAppMessageFilter,
  WhatsAppSchemaInfo,
} from './types'

const APPLE_EPOCH_MS = 978_307_200_000
const MIN_REASONABLE_MS = Date.UTC(2000, 0, 1)
const MAX_REASONABLE_MS = Date.UTC(2200, 0, 1)

const REQUIRED: Record<string, string[]> = {
  ZWACHATSESSION: [
    'Z_PK', 'ZCONTACTJID', 'ZPARTNERNAME', 'ZSESSIONTYPE', 'ZGROUPINFO',
    'ZLASTMESSAGEDATE', 'ZLASTMESSAGETEXT', 'ZMESSAGECOUNTER', 'ZUNREADCOUNT',
    'ZARCHIVED', 'ZHIDDEN', 'ZREMOVED',
  ],
  ZWAMESSAGE: [
    'Z_PK', 'ZSTANZAID', 'ZTEXT', 'ZMESSAGEDATE', 'ZSENTDATE', 'ZISFROMME',
    'ZFROMJID', 'ZTOJID', 'ZPUSHNAME', 'ZMESSAGETYPE', 'ZMESSAGESTATUS',
    'ZCHATSESSION', 'ZMEDIAITEM', 'ZSORT',
  ],
}

interface ChatRow {
  id: number
  jid: string | null
  display_name: string | null
  session_type: number | null
  group_info: number | null
  last_date: number | null
  last_text: string | null
  message_count: number | null
  unread_count: number | null
  archived: number | null
  hidden: number | null
  removed: number | null
}

interface MessageRow {
  id: number
  external_id: string | null
  text: string | null
  message_date: number | null
  sent_date: number | null
  is_from_me: number | null
  from_jid: string | null
  to_jid: string | null
  push_name: string | null
  message_type: number | null
  status: number | null
  chat_id: number
  media_item_id: number | null
  chat_jid: string | null
  chat_name: string | null
}

interface AttachmentRow {
  id: number
  message_id: number | null
  local_path: string | null
  file_size: number | null
  title: string | null
  author_name: string | null
  duration: number | null
  media_url: string | null
}

export class WhatsAppSchemaError extends Error {
  readonly missing: string[]

  constructor(missing: string[]) {
    super(`unsupported WhatsApp database schema; missing: ${missing.join(', ')}`)
    this.name = 'WhatsAppSchemaError'
    this.missing = missing
  }
}

export function coreDataDate(raw: number | null | undefined): Date | null {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return null
  const ms = raw * 1000 + APPLE_EPOCH_MS
  if (ms < MIN_REASONABLE_MS || ms > MAX_REASONABLE_MS) return null
  return new Date(ms)
}

export class WhatsAppDb {
  readonly path: string
  readonly containerPath: string
  private db: SqlDatabase
  private hasMedia: boolean
  private hasGroupMembers: boolean
  private qChats!: SqlStatement
  private qChatById!: SqlStatement
  private qChatByJid!: SqlStatement
  private qParticipants?: SqlStatement
  private qMessages!: SqlStatement
  private qSearch!: SqlStatement
  private qAttachments?: SqlStatement
  private qAttachmentById?: SqlStatement

  constructor(path?: string) {
    this.path = resolveWhatsAppDbPath(path)
    this.containerPath = dirname(this.path)
    try {
      this.db = openReadOnly(this.path)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `cannot read ${this.path}: ${detail}\n` +
        'Grant Full Disk Access to the terminal in System Settings > Privacy & Security.',
      )
    }

    const schema = this.schemaInfo()
    if (!schema.compatible) {
      this.db.close()
      throw new WhatsAppSchemaError(schema.missing)
    }
    const tables = new Set(schema.tables)
    this.hasMedia = tables.has('ZWAMEDIAITEM') &&
      ['Z_PK', 'ZMESSAGE', 'ZMEDIALOCALPATH'].every(c => this.columns('ZWAMEDIAITEM').has(c))
    this.hasGroupMembers = tables.has('ZWAGROUPMEMBER') &&
      ['ZCHATSESSION', 'ZMEMBERJID'].every(c => this.columns('ZWAGROUPMEMBER').has(c))
    this.prepare()
  }

  schemaInfo(): WhatsAppSchemaInfo {
    const tables = (this.db.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
    ).all() as Array<{ name: string }>).map(row => row.name)
    const tableSet = new Set(tables)
    const missing: string[] = []
    for (const [table, requiredColumns] of Object.entries(REQUIRED)) {
      if (!tableSet.has(table)) {
        missing.push(table)
        continue
      }
      const columns = this.columns(table)
      for (const column of requiredColumns) {
        if (!columns.has(column)) missing.push(`${table}.${column}`)
      }
    }
    return { compatible: missing.length === 0, missing, tables }
  }

  private columns(table: string): Set<string> {
    return new Set((this.db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>)
      .map(row => row.name))
  }

  private prepare(): void {
    const chatCols = `cs.Z_PK AS id, cs.ZCONTACTJID AS jid, cs.ZPARTNERNAME AS display_name,
      cs.ZSESSIONTYPE AS session_type, cs.ZGROUPINFO AS group_info,
      cs.ZLASTMESSAGEDATE AS last_date, cs.ZLASTMESSAGETEXT AS last_text,
      cs.ZMESSAGECOUNTER AS message_count, cs.ZUNREADCOUNT AS unread_count,
      cs.ZARCHIVED AS archived, cs.ZHIDDEN AS hidden, cs.ZREMOVED AS removed`
    this.qChats = this.db.prepare(
      `SELECT ${chatCols} FROM ZWACHATSESSION cs
       ORDER BY cs.ZLASTMESSAGEDATE DESC, cs.Z_PK DESC LIMIT ?`,
    )
    this.qChatById = this.db.prepare(
      `SELECT ${chatCols} FROM ZWACHATSESSION cs WHERE cs.Z_PK = ? LIMIT 1`,
    )
    this.qChatByJid = this.db.prepare(
      `SELECT ${chatCols} FROM ZWACHATSESSION cs
       WHERE LOWER(cs.ZCONTACTJID) = LOWER(?) LIMIT 1`,
    )
    if (this.hasGroupMembers) {
      this.qParticipants = this.db.prepare(
        `SELECT DISTINCT ZMEMBERJID AS jid FROM ZWAGROUPMEMBER
         WHERE ZCHATSESSION = ? AND ZMEMBERJID IS NOT NULL ORDER BY ZMEMBERJID`,
      )
    }

    const messageCols = `m.Z_PK AS id, m.ZSTANZAID AS external_id, m.ZTEXT AS text,
      m.ZMESSAGEDATE AS message_date, m.ZSENTDATE AS sent_date,
      m.ZISFROMME AS is_from_me, m.ZFROMJID AS from_jid, m.ZTOJID AS to_jid,
      m.ZPUSHNAME AS push_name, m.ZMESSAGETYPE AS message_type,
      m.ZMESSAGESTATUS AS status, m.ZCHATSESSION AS chat_id,
      m.ZMEDIAITEM AS media_item_id, cs.ZCONTACTJID AS chat_jid,
      cs.ZPARTNERNAME AS chat_name`
    this.qMessages = this.db.prepare(
      `SELECT ${messageCols} FROM ZWAMESSAGE m
       JOIN ZWACHATSESSION cs ON cs.Z_PK = m.ZCHATSESSION
       WHERE m.ZCHATSESSION = ?
         AND (? = 0 OR m.ZMESSAGEDATE >= ?)
         AND (? = 0 OR m.ZMESSAGEDATE <= ?)
         AND (? = '' OR LOWER(COALESCE(m.ZFROMJID, '')) = LOWER(?))
       ORDER BY m.ZSORT DESC, m.Z_PK DESC LIMIT ?`,
    )
    this.qSearch = this.db.prepare(
      `SELECT ${messageCols} FROM ZWAMESSAGE m
       JOIN ZWACHATSESSION cs ON cs.Z_PK = m.ZCHATSESSION
       WHERE LOWER(COALESCE(m.ZTEXT, '')) LIKE LOWER(?) ESCAPE '\\'
         AND (? = 0 OR m.ZMESSAGEDATE >= ?)
         AND (? = 0 OR m.ZMESSAGEDATE <= ?)
         AND (? = '' OR LOWER(COALESCE(m.ZFROMJID, '')) = LOWER(?))
       ORDER BY m.ZMESSAGEDATE DESC, m.ZSORT DESC, m.Z_PK DESC LIMIT ?`,
    )

    if (this.hasMedia) {
      const mediaColumns = this.columns('ZWAMEDIAITEM')
      const optional = (name: string, alias: string): string =>
        mediaColumns.has(name) ? `mi.${name} AS ${alias}` : `NULL AS ${alias}`
      const attachmentCols = `mi.Z_PK AS id, mi.ZMESSAGE AS message_id,
        mi.ZMEDIALOCALPATH AS local_path, ${optional('ZFILESIZE', 'file_size')},
        ${optional('ZTITLE', 'title')}, ${optional('ZAUTHORNAME', 'author_name')},
        ${optional('ZMOVIEDURATION', 'duration')}, ${optional('ZMEDIAURL', 'media_url')}`
      this.qAttachments = this.db.prepare(
        `SELECT ${attachmentCols} FROM ZWAMEDIAITEM mi
         WHERE mi.ZMESSAGE = ? OR mi.Z_PK = ? ORDER BY mi.Z_PK`,
      )
      this.qAttachmentById = this.db.prepare(
        `SELECT ${attachmentCols} FROM ZWAMEDIAITEM mi WHERE mi.Z_PK = ? LIMIT 1`,
      )
    }
  }

  listChats(limit = 25): WhatsAppChat[] {
    return (this.qChats.all(clampLimit(limit, 10_000)) as ChatRow[]).map(row => this.toChat(row))
  }

  findChat(target: string): WhatsAppChat | null {
    const numeric = /^\d+$/.test(target) ? Number(target) : null
    const row = (numeric === null ? this.qChatByJid.get(target) : this.qChatById.get(numeric)) as
      | ChatRow
      | null
    return row ? this.toChat(row) : null
  }

  messages(chatId: number, limit = 50, filter: WhatsAppMessageFilter = {}): WhatsAppMessage[] {
    const since = filter.since ? dateToCoreData(filter.since) : 0
    const until = filter.until ? dateToCoreData(filter.until) : 0
    const from = filter.fromJid ?? ''
    const rows = this.qMessages.all(
      chatId,
      since, since,
      until, until,
      from, from,
      clampLimit(limit, 20_000),
    ) as MessageRow[]
    return rows.map(row => this.toMessage(row)).reverse()
  }

  search(query: string, filter: WhatsAppMessageFilter = {}): WhatsAppMessage[] {
    const limit = clampLimit(filter.limit ?? 50, 10_000)
    const since = filter.since ? dateToCoreData(filter.since) : 0
    const until = filter.until ? dateToCoreData(filter.until) : 0
    const from = filter.fromJid ?? ''
    const pattern = `%${escapeLike(query)}%`
    return (this.qSearch.all(
      pattern,
      since, since,
      until, until,
      from, from,
      limit,
    ) as MessageRow[]).map(row => this.toMessage(row))
  }

  attachment(id: number): WhatsAppAttachment | null {
    if (!this.qAttachmentById) return null
    const row = this.qAttachmentById.get(id) as AttachmentRow | null
    return row ? this.toAttachment(row) : null
  }

  attachmentsForMessage(messageId: number, mediaItemId?: number | null): WhatsAppAttachment[] {
    if (!this.qAttachments) return []
    return (this.qAttachments.all(messageId, mediaItemId ?? -1) as AttachmentRow[])
      .map(row => this.toAttachment(row))
  }

  close(): void {
    this.db.close()
  }

  private toChat(row: ChatRow): WhatsAppChat {
    const kind = chatKind(row)
    const participants = kind === 'group' && this.qParticipants
      ? (this.qParticipants.all(row.id) as Array<{ jid: string }>).map(p => p.jid)
      : row.jid ? [row.jid] : []
    return {
      id: row.id,
      jid: row.jid,
      displayName: row.display_name,
      kind,
      participants,
      lastMessageAt: coreDataDate(row.last_date),
      lastMessageAtRaw: row.last_date,
      lastText: row.last_text,
      messageCount: row.message_count ?? 0,
      unreadCount: row.unread_count ?? 0,
      archived: row.archived === 1,
      hidden: row.hidden === 1,
      removed: row.removed === 1,
    }
  }

  private toMessage(row: MessageRow): WhatsAppMessage {
    return {
      id: row.id,
      externalId: row.external_id,
      chatId: row.chat_id,
      chatJid: row.chat_jid,
      chatName: row.chat_name,
      text: row.text ?? '',
      date: coreDataDate(row.message_date),
      dateRaw: row.message_date,
      sentDate: coreDataDate(row.sent_date),
      isFromMe: row.is_from_me === 1,
      fromJid: row.from_jid,
      toJid: row.to_jid,
      pushName: row.push_name,
      messageType: row.message_type ?? 0,
      status: row.status ?? 0,
      attachments: this.attachmentsForMessage(row.id, row.media_item_id),
    }
  }

  private toAttachment(row: AttachmentRow): WhatsAppAttachment {
    const resolvedPath = resolveMediaPath(row.local_path, this.containerPath)
    return {
      id: row.id,
      messageId: row.message_id,
      localPath: row.local_path,
      resolvedPath,
      exists: resolvedPath !== null && existsSync(resolvedPath),
      fileSize: row.file_size,
      title: row.title,
      authorName: row.author_name,
      durationSeconds: row.duration,
      mediaUrlPresent: Boolean(row.media_url),
    }
  }
}

function dateToCoreData(date: Date): number {
  return (date.getTime() - APPLE_EPOCH_MS) / 1000
}

function escapeLike(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')
}

function clampLimit(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(Math.trunc(value), max))
}

function chatKind(row: ChatRow): WhatsAppChatKind {
  if (row.group_info !== null) return 'group'
  if (row.jid?.endsWith('@broadcast')) return 'broadcast'
  if (row.session_type === 0) return 'dm'
  return 'unknown'
}

function resolveMediaPath(path: string | null, containerPath: string): string | null {
  if (!path) return null
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  if (isAbsolute(path)) return path
  return join(containerPath, path)
}
