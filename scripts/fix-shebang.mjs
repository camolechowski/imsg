// Ensure bundled CLIs start with a node shebang and are executable.
import { chmodSync, readFileSync, writeFileSync } from 'fs'

const SHEBANG = '#!/usr/bin/env node'

for (const filename of ['cli.js', 'wamsg.js']) {
  const path = new URL(`../dist/${filename}`, import.meta.url)
  let src = readFileSync(path, 'utf8')
  const lines = src.split('\n')
  if (lines[0]?.startsWith('#!')) {
    if (lines[0] !== SHEBANG) {
      lines[0] = SHEBANG
      src = lines.join('\n')
      writeFileSync(path, src)
    }
  } else {
    writeFileSync(path, `${SHEBANG}\n${src}`)
  }
  chmodSync(path, 0o755)
}
