function scalar(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value) || typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function cell(value: unknown): string {
  const text = scalar(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function toCsv(rows: Array<Record<string, unknown>>, columns?: string[]): string {
  const header = columns ?? Array.from(new Set(rows.flatMap(row => Object.keys(row))))
  const lines = [header.map(cell).join(',')]
  for (const row of rows) lines.push(header.map(key => cell(row[key])).join(','))
  return `${lines.join('\n')}\n`
}
