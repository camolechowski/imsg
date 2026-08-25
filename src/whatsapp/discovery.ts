import { accessSync, constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { WhatsAppContainer } from './types'

const DEFAULTS = [
  ['consumer', 'group.net.whatsapp.WhatsApp.shared'],
  ['business', 'group.net.whatsapp.WhatsAppSMB.shared'],
  ['family', 'group.net.whatsapp.family'],
] as const

function readable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK)
    return true
  } catch {
    return false
  }
}

export function discoverWhatsAppContainers(customDbPath?: string): WhatsAppContainer[] {
  if (customDbPath) {
    const databasePath = resolve(customDbPath)
    return [{
      kind: 'custom',
      containerPath: dirname(databasePath),
      databasePath,
      exists: existsSync(databasePath),
      readable: readable(databasePath),
    }]
  }

  const base = join(homedir(), 'Library', 'Group Containers')
  return DEFAULTS.map(([kind, name]) => {
    const containerPath = join(base, name)
    const databasePath = join(containerPath, 'ChatStorage.sqlite')
    return {
      kind,
      containerPath,
      databasePath,
      exists: existsSync(databasePath),
      readable: readable(databasePath),
    }
  })
}

export function resolveWhatsAppDbPath(explicit?: string): string {
  const override = explicit ?? process.env.WHATSAPP_DB_PATH
  if (override) return resolve(override)
  const match = discoverWhatsAppContainers().find(c => c.exists && c.readable)
  if (!match) {
    throw new Error(
      'no readable WhatsApp ChatStorage.sqlite found; grant Full Disk Access or set WHATSAPP_DB_PATH',
    )
  }
  return match.databasePath
}
