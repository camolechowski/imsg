import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { coreDataDate, WhatsAppDb } from '../src/whatsapp/db'
import { whatsappFixtureDb } from './helpers'

test('WhatsAppDb validates the synthetic schema and lists DM/group chats', () => {
  const db = new WhatsAppDb(whatsappFixtureDb)
  expect(db.schemaInfo().compatible).toBe(true)
  const chats = db.listChats()
  db.close()
  expect(chats).toHaveLength(2)
  expect(chats.find(chat => chat.id === 1)?.kind).toBe('dm')
  const group = chats.find(chat => chat.id === 2)
  expect(group?.kind).toBe('group')
  expect(group?.participants).toEqual([
    '10000000001@s.whatsapp.net',
    '10000000002@s.whatsapp.net',
  ])
})

test('WhatsAppDb reads messages oldest-first and resolves attachment metadata', () => {
  const db = new WhatsAppDb(whatsappFixtureDb)
  const messages = db.messages(1, 50)
  db.close()
  expect(messages.map(message => message.id)).toEqual([1, 2, 3, 4])
  const audio = messages.find(message => message.id === 3)
  expect(audio?.attachments).toHaveLength(1)
  expect(audio?.attachments[0]?.id).toBe(10)
  expect(audio?.attachments[0]?.resolvedPath).toEndWith('Media/fixture-audio.wav')
  expect(audio?.attachments[0]?.exists).toBe(false)
})

test('WhatsAppDb search is case-insensitive and supports sender filtering', () => {
  const db = new WhatsAppDb(whatsappFixtureDb)
  const all = db.search('FIXTURE', { limit: 20 })
  const from = db.search('fixture', {
    limit: 20,
    fromJid: '10000000001@s.whatsapp.net',
  })
  db.close()
  expect(all.some(message => message.text === 'hello from the fixture')).toBe(true)
  expect(from.map(message => message.id)).toEqual([1])
})

test('WhatsAppDb treats SQL wildcard characters as literal search text', () => {
  const db = new WhatsAppDb(whatsappFixtureDb)
  expect(db.search('%', { limit: 20 })).toEqual([])
  expect(db.search('_', { limit: 20 })).toEqual([])
  db.close()
})

test('WhatsAppDb applies message sender filters before the result limit', () => {
  const db = new WhatsAppDb(whatsappFixtureDb)
  const messages = db.messages(1, 1, { fromJid: '10000000001@s.whatsapp.net' })
  db.close()
  expect(messages.map(message => message.id)).toEqual([3])
})

test('coreDataDate rejects implausible values instead of inventing timestamps', () => {
  expect(coreDataDate(800_000_000)?.getUTCFullYear()).toBeGreaterThanOrEqual(2025)
  expect(coreDataDate(221_705_378_271)).toBeNull()
})

test('read operations do not change the database bytes', () => {
  const before = readFileSync(whatsappFixtureDb)
  const db = new WhatsAppDb(whatsappFixtureDb)
  db.listChats()
  db.messages(1)
  db.search('fixture')
  db.close()
  const after = readFileSync(whatsappFixtureDb)
  expect(after.equals(before)).toBe(true)
})
