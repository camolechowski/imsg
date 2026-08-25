import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runWhatsAppCli, whatsappFixtureDb } from './helpers'

test('containers --json reports the explicit fixture without reading chat content', () => {
  const result = runWhatsAppCli(['containers', '--json'])
  expect(result.code).toBe(0)
  const body = JSON.parse(result.stdout)
  expect(body.containers).toHaveLength(1)
  expect(body.containers[0].databasePath).toBe(whatsappFixtureDb)
  expect(body.containers[0].readable).toBe(true)
})

test('chats and read expose stable JSON shapes', () => {
  const chatsResult = runWhatsAppCli(['chats', '--groups', '--json'])
  expect(chatsResult.code).toBe(0)
  const chats = JSON.parse(chatsResult.stdout)
  expect(chats).toHaveLength(1)
  expect(chats[0].kind).toBe('group')

  const readResult = runWhatsAppCli(['read', '1', '--json'])
  expect(readResult.code).toBe(0)
  const body = JSON.parse(readResult.stdout)
  expect(body.chat.id).toBe(1)
  expect(body.messages.map((message: { id: number }) => message.id)).toEqual([1, 2, 3, 4])
  expect(typeof body.messages[0].date).toBe('string')
})

test('search and attachments are scoped read-only queries', () => {
  const search = runWhatsAppCli(['search', 'group update', '--json'])
  expect(search.code).toBe(0)
  expect(JSON.parse(search.stdout).map((message: { id: number }) => message.id)).toEqual([5])

  const attachments = runWhatsAppCli(['attachments', '1', '--json'])
  expect(attachments.code).toBe(0)
  const body = JSON.parse(attachments.stdout)
  expect(body.attachments).toHaveLength(1)
  expect(body.attachments[0].id).toBe(10)
  expect(body.attachments[0].exists).toBe(false)
})

test('export emits deterministic JSON and quoted CSV', () => {
  const json = runWhatsAppCli(['export', '1', '--format', 'json'])
  expect(json.code).toBe(0)
  expect(JSON.parse(json.stdout).messages).toHaveLength(4)

  const csv = runWhatsAppCli(['export', '1', '--format', 'csv'])
  expect(csv.code).toBe(0)
  const lines = csv.stdout.trimEnd().split('\n')
  expect(lines).toHaveLength(5)
  expect(lines[0]).toContain('attachments')
  expect(csv.stdout).toContain('"reply, with comma"')
})

test('export creates private files and refuses overwrite without --force', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wamsg-export-test-'))
  const path = join(dir, 'conversation.json')
  try {
    const first = runWhatsAppCli(['export', '1', '--output', path, '--json'])
    expect(first.code).toBe(0)
    expect(existsSync(path)).toBe(true)
    expect(JSON.parse(readFileSync(path, 'utf8')).messages).toHaveLength(4)

    writeFileSync(path, 'sentinel')
    const blocked = runWhatsAppCli(['export', '1', '--output', path, '--json'])
    expect(blocked.code).toBe(2)
    expect(readFileSync(path, 'utf8')).toBe('sentinel')

    const forced = runWhatsAppCli(['export', '1', '--output', path, '--force', '--json'])
    expect(forced.code).toBe(0)
    expect(JSON.parse(readFileSync(path, 'utf8')).messages).toHaveLength(4)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('export refuses to follow a symlink even with --force', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wamsg-symlink-test-'))
  const target = join(dir, 'target.txt')
  const link = join(dir, 'conversation.json')
  try {
    writeFileSync(target, 'sentinel')
    symlinkSync(target, link)
    const result = runWhatsAppCli(['export', '1', '--output', link, '--force', '--json'])
    expect(result.code).toBe(1)
    expect(readFileSync(target, 'utf8')).toBe('sentinel')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('send is a hard capability error before database access', () => {
  const result = runWhatsAppCli(['send', '10000000001@s.whatsapp.net', 'hello', '--json'], {
    WHATSAPP_DB_PATH: '/does/not/exist.sqlite',
  })
  expect(result.code).toBe(2)
  expect(JSON.parse(result.stdout)).toEqual({
    error: 'send is disabled: wamsg is a read-only local-data tool',
    code: 'CAPABILITY_DISABLED',
    capability: 'send',
    blocked: true,
  })
})

test('transcribe requires an explicit local model before engine invocation', () => {
  const result = runWhatsAppCli(['transcribe', '10', '--json'])
  expect(result.code).toBe(2)
  expect(JSON.parse(result.stdout).error).toContain('--model')
})
