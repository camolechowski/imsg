#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { getBool, getInt, getString, parseArgs, parseSince } from '../parse'
import { jsonOut } from '../format'
import { toCsv } from './csv'
import { WhatsAppDb, WhatsAppSchemaError } from './db'
import { discoverWhatsAppContainers, resolveWhatsAppDbPath } from './discovery'
import type { CapabilityErrorShape, WhatsAppAttachment, WhatsAppMessage } from './types'

const HELP = `wamsg — read-only WhatsApp CLI for macOS

Usage:
  wamsg <command> [args] [flags]

Commands:
  containers             Discover local WhatsApp containers and databases
  chats                  List conversations
  read <chat-id|jid>      Read one conversation
  search <query>         Search local message text
  attachments <chat>     List attachment metadata for one conversation
  export <chat>           Export one conversation as JSON or CSV
  transcribe <media-id>  Transcribe a downloaded attachment with whisper.cpp
  doctor                 Check local read-only capabilities
  send                   Disabled (always returns CAPABILITY_DISABLED)
  help                   This screen

Flags:
      --db PATH          Override ChatStorage.sqlite (or WHATSAPP_DB_PATH)
  -n, --limit N          Result limit
  -s, --since DUR        Time window (e.g. 2h, 7d, 30d, or ISO date)
  -u, --until DUR        End of time window
  -f, --from JID         Filter by sender JID
      --groups           Only group chats
      --dms              Only direct chats
      --search STR       Filter chats by name, JID, or last text
      --format json|csv  Export format (default json)
      --output PATH      Write export to a new local file (default stdout)
      --force            Permit replacing an existing export file
      --model PATH       whisper.cpp model for transcribe
      --engine PATH      whisper-cli executable (default: whisper-cli)
  -j, --json             Stable JSON output
      --no-color         Disable ANSI color
  -h, --help             Show help

Safety:
  This binary never sends messages, writes to WhatsApp databases, drives the
  WhatsApp UI, reads credentials, or calls a provider. Export writes only to
  an explicit --output path; transcription uses a local whisper.cpp process.
`

const DISABLED = new Set(['send', 'delete', 'edit', 'mark-read', 'archive', 'mute'])

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const command = argv[0]
  if (!command || command === 'help' || command === '-h' || command === '--help') {
    process.stdout.write(HELP)
    return
  }

  const parsed = parseArgs(argv.slice(1))
  const json = getBool(parsed.flags, 'json')
  if (getBool(parsed.flags, 'help')) {
    process.stdout.write(HELP)
    return
  }

  if (DISABLED.has(command)) {
    emitCapabilityDisabled(command, json)
    process.exit(2)
  }

  if (process.platform !== 'darwin') {
    fail('wamsg only works with the local WhatsApp database on macOS', json)
  }

  const dbPath = getString(parsed.flags, 'db') ?? process.env.WHATSAPP_DB_PATH
  try {
    switch (command) {
      case 'containers': {
        const containers = discoverWhatsAppContainers(dbPath)
        emit(json, { containers })
        return
      }
      case 'doctor':
        handleDoctor(dbPath, json)
        return
      case 'chats':
      case 'ls':
        handleChats(parsed.flags, dbPath, json)
        return
      case 'read':
      case 'r':
        handleRead(parsed.positional, parsed.flags, dbPath, json)
        return
      case 'search':
      case 'grep':
        handleSearch(parsed.positional, parsed.flags, dbPath, json)
        return
      case 'attachments':
        handleAttachments(parsed.positional, parsed.flags, dbPath, json)
        return
      case 'export':
        handleExport(parsed.positional, parsed.flags, dbPath, json)
        return
      case 'transcribe':
        handleTranscribe(parsed.positional, parsed.flags, dbPath, json)
        return
      default:
        fail(`unknown command: ${command}`, json, 2)
    }
  } catch (error) {
    if (error instanceof WhatsAppSchemaError) {
      const body: CapabilityErrorShape = {
        error: error.message,
        code: 'SCHEMA_UNSUPPORTED',
        capability: 'local-database-read',
        blocked: true,
      }
      emit(json, body)
      process.exit(1)
    }
    fail(error instanceof Error ? error.message : String(error), json)
  }
}

function openDb(path?: string): WhatsAppDb {
  return new WhatsAppDb(path)
}

function handleDoctor(path: string | undefined, json: boolean): void {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = []
  const containers = discoverWhatsAppContainers(path)
  const discovered = containers.some(c => c.exists)
  checks.push({
    name: 'database discovery',
    ok: discovered,
    detail: discovered ? 'ChatStorage.sqlite found' : 'no ChatStorage.sqlite found',
  })
  try {
    const resolved = resolveWhatsAppDbPath(path)
    const db = openDb(resolved)
    const schema = db.schemaInfo()
    db.close()
    checks.push({ name: 'read-only access', ok: true, detail: `readable: ${resolved}` })
    checks.push({
      name: 'schema',
      ok: schema.compatible,
      detail: schema.compatible ? 'supported Core Data tables and columns present' : schema.missing.join(', '),
    })
  } catch (error) {
    checks.push({
      name: 'read-only access',
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    })
    checks.push({ name: 'schema', ok: false, detail: 'not checked' })
  }
  const appPresent = existsSync('/Applications/WhatsApp.app') ||
    existsSync('/System/Applications/WhatsApp.app')
  checks.push({ name: 'WhatsApp.app', ok: appPresent, detail: appPresent ? 'present' : 'not found' })
  checks.push({
    name: 'mutation safety',
    ok: true,
    detail: 'send, database writes, UI automation, credentials, and provider writes are disabled',
  })
  const ok = checks.every(check => check.ok)
  emit(json, { ok, checks })
  if (!ok) process.exit(1)
}

function handleChats(
  flags: Record<string, string | boolean>,
  path: string | undefined,
  json: boolean,
): void {
  const limit = getInt(flags, 'limit', 25) ?? 25
  const onlyGroups = getBool(flags, 'groups')
  const onlyDms = getBool(flags, 'dms')
  const search = getString(flags, 'search')?.toLowerCase()
  const db = openDb(path)
  try {
    let chats = db.listChats(search ? 10_000 : Math.min(limit * 5, 10_000))
    if (onlyGroups) chats = chats.filter(chat => chat.kind === 'group')
    if (onlyDms) chats = chats.filter(chat => chat.kind === 'dm')
    if (search) {
      chats = chats.filter(chat =>
        chat.jid?.toLowerCase().includes(search) ||
        chat.displayName?.toLowerCase().includes(search) ||
        chat.lastText?.toLowerCase().includes(search),
      )
    }
    chats = chats.slice(0, limit)
    if (json) emit(true, chats)
    else for (const chat of chats) console.log(`${chat.id}\t${chat.kind}\t${chat.displayName ?? chat.jid ?? '(unnamed)'}`)
  } finally {
    db.close()
  }
}

function handleRead(
  positional: string[],
  flags: Record<string, string | boolean>,
  path: string | undefined,
  json: boolean,
): void {
  const target = positional[0]
  if (!target) fail('usage: wamsg read <chat-id|jid> [--since 7d] [--limit N]', json, 2)
  const db = openDb(path)
  try {
    const chat = db.findChat(target!)
    if (!chat) fail(`chat not found: ${target}`, json)
    const messages = db.messages(chat!.id, getInt(flags, 'limit', 50) ?? 50, messageFilter(flags))
    if (json) emit(true, { chat, messages })
    else for (const message of messages) printMessage(message)
  } finally {
    db.close()
  }
}

function handleSearch(
  positional: string[],
  flags: Record<string, string | boolean>,
  path: string | undefined,
  json: boolean,
): void {
  const query = positional[0]
  if (!query) fail('usage: wamsg search <query> [--since 30d] [--limit N]', json, 2)
  const db = openDb(path)
  try {
    const messages = db.search(query!, messageFilter(flags, 50))
    if (json) emit(true, messages)
    else for (const message of messages) printMessage(message)
  } finally {
    db.close()
  }
}

function handleAttachments(
  positional: string[],
  flags: Record<string, string | boolean>,
  path: string | undefined,
  json: boolean,
): void {
  const target = positional[0]
  if (!target) fail('usage: wamsg attachments <chat-id|jid> [--since 30d]', json, 2)
  const db = openDb(path)
  try {
    const chat = db.findChat(target!)
    if (!chat) fail(`chat not found: ${target}`, json)
    const messages = db.messages(chat!.id, getInt(flags, 'limit', 500) ?? 500, messageFilter(flags))
    const attachments = messages.flatMap(message => message.attachments.map(attachment => ({
      ...attachment,
      chatId: message.chatId,
      messageDate: message.date,
    })))
    if (json) emit(true, { chat, attachments })
    else for (const attachment of attachments) console.log(`${attachment.id}\t${attachment.exists ? 'local' : 'missing'}\t${attachment.resolvedPath ?? ''}`)
  } finally {
    db.close()
  }
}

function handleExport(
  positional: string[],
  flags: Record<string, string | boolean>,
  path: string | undefined,
  jsonFlag: boolean,
): void {
  const target = positional[0]
  if (!target) fail('usage: wamsg export <chat-id|jid> [--format json|csv] [--output PATH]', jsonFlag, 2)
  const format = (getString(flags, 'format') ?? 'json').toLowerCase()
  if (format !== 'json' && format !== 'csv') fail(`unsupported export format: ${format}`, jsonFlag, 2)
  const db = openDb(path)
  try {
    const chat = db.findChat(target!)
    if (!chat) fail(`chat not found: ${target}`, jsonFlag)
    const messages = db.messages(chat!.id, getInt(flags, 'limit', 10_000) ?? 10_000, messageFilter(flags))
    const body = format === 'json'
      ? `${jsonOut({ chat, messages })}\n`
      : messageCsv(messages)
    const output = getString(flags, 'output')
    if (!output || output === '-') {
      process.stdout.write(body)
      return
    }
    const outputPath = resolve(output)
    const force = getBool(flags, 'force')
    let fd: number
    try {
      fd = openSync(
        outputPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW |
          (force ? constants.O_TRUNC : constants.O_EXCL),
        0o600,
      )
    } catch (error) {
      if (!force && (error as NodeJS.ErrnoException).code === 'EEXIST') {
        fail(`refusing to overwrite existing export: ${outputPath}; pass --force`, jsonFlag, 2)
      }
      throw error
    }
    try {
      writeFileSync(fd, body, { encoding: 'utf8' })
      fchmodSync(fd, 0o600)
    } finally {
      closeSync(fd)
    }
    emit(jsonFlag, { ok: true, outputPath, format, messageCount: messages.length })
  } finally {
    db.close()
  }
}

function handleTranscribe(
  positional: string[],
  flags: Record<string, string | boolean>,
  path: string | undefined,
  json: boolean,
): void {
  const id = Number(positional[0])
  if (!Number.isInteger(id) || id <= 0) fail('usage: wamsg transcribe <media-id> --model PATH', json, 2)
  const model = getString(flags, 'model')
  if (!model) fail('transcribe requires --model PATH for a local whisper.cpp model', json, 2)
  const modelPath = resolve(model!)
  if (!existsSync(modelPath)) fail(`model not found: ${modelPath}`, json)

  const db = openDb(path)
  let attachment: WhatsAppAttachment | null
  try {
    attachment = db.attachment(id)
  } finally {
    db.close()
  }
  if (!attachment) fail(`attachment not found: ${id}`, json)
  if (!attachment!.resolvedPath || !attachment!.exists) fail(`attachment is not downloaded locally: ${id}`, json)

  const engine = getString(flags, 'engine') ?? 'whisper-cli'
  const temp = mkdtempSync(join(tmpdir(), 'wamsg-transcribe-'))
  const prefix = join(temp, 'transcript')
  try {
    const result = spawnSync(engine, [
      '-m', modelPath,
      '-f', attachment!.resolvedPath!,
      '-otxt',
      '-of', prefix,
    ], { encoding: 'utf8' })
    if (result.error) {
      throw new Error(`could not run ${basename(engine)}: ${result.error.message}`)
    }
    if (result.status !== 0) {
      throw new Error(result.stderr?.trim() || `${basename(engine)} exited ${result.status}`)
    }
    const transcriptPath = `${prefix}.txt`
    if (!existsSync(transcriptPath)) {
      throw new Error(`${basename(engine)} did not produce the expected transcript file`)
    }
    const transcript = readFileSync(transcriptPath, 'utf8').trim()
    emit(json, { attachmentId: id, engine: basename(engine), transcript })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function messageFilter(flags: Record<string, string | boolean>, fallbackLimit?: number) {
  return {
    since: parseSince(getString(flags, 'since')),
    until: parseUntil(getString(flags, 'until')),
    fromJid: getString(flags, 'from'),
    limit: getInt(flags, 'limit', fallbackLimit),
  }
}

function parseUntil(value: string | undefined): Date | undefined {
  if (!value) return undefined
  if (/^\d+\s*(s|m|h|d|w|mo|y)?$/i.test(value)) return parseSince(value)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error(`could not parse duration/date: ${value}`)
  return date
}

function messageCsv(messages: WhatsAppMessage[]): string {
  return toCsv(messages.map(message => ({
    id: message.id,
    externalId: message.externalId,
    chatId: message.chatId,
    chatJid: message.chatJid,
    chatName: message.chatName,
    date: message.date,
    dateRaw: message.dateRaw,
    sentDate: message.sentDate,
    isFromMe: message.isFromMe,
    fromJid: message.fromJid,
    toJid: message.toJid,
    pushName: message.pushName,
    messageType: message.messageType,
    status: message.status,
    text: message.text,
    attachments: message.attachments,
  })))
}

function printMessage(message: WhatsAppMessage): void {
  const when = message.date?.toISOString() ?? `raw:${message.dateRaw ?? ''}`
  const from = message.isFromMe ? 'me' : message.fromJid ?? '?'
  const attachment = message.attachments.length ? ` [${message.attachments.length} attachment]` : ''
  console.log(`${when}\t${from}\t${message.text}${attachment}`)
}

function emit(json: boolean, value: unknown): void {
  if (json) console.log(jsonOut(value))
  else if (typeof value === 'string') console.log(value)
  else console.log(jsonOut(value))
}

function emitCapabilityDisabled(capability: string, json: boolean): void {
  const body: CapabilityErrorShape = {
    error: `${capability} is disabled: wamsg is a read-only local-data tool`,
    code: 'CAPABILITY_DISABLED',
    capability,
    blocked: true,
  }
  if (json) console.log(JSON.stringify(body))
  else console.error(`wamsg: ${body.error}`)
}

function fail(message: string, json: boolean, code = 1): never {
  if (json) console.log(JSON.stringify({ error: message }))
  else console.error(`wamsg: ${message}`)
  process.exit(code)
}

main()
