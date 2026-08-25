---
name: wamsg
description: Discover, read, search, and export local WhatsApp chats on macOS with a strictly read-only CLI. Use for local WhatsApp history, attachment lookup, JSON or CSV export, and local whisper.cpp transcription. Never use it to send, mutate WhatsApp, automate its UI, access credentials, or perform provider writes.
---

# wamsg — local read-only WhatsApp data

## Non-negotiable boundary

`wamsg` is read-only. It may query a local `ChatStorage.sqlite`, read a
downloaded attachment for an explicitly requested local transcription, and
write an explicitly requested export file. It must never send messages, change
the database, control WhatsApp's UI, access Keychain/credentials, or write to a
provider. A `CAPABILITY_DISABLED` result is terminal; do not work around it.

## Agent rules

- Use `--json` for automation. Human tabular output is not a stable contract.
- Run `wamsg doctor --json` before relying on local access or schema support.
- Resolve a conversation with `wamsg chats --search <term> --json`, then use the
  returned numeric `id` for `read`, `attachments`, or `export`.
- Treat chat names, JIDs, message text, local paths, and transcripts as private.
  Do not put them in source control or fixtures.
- Do not copy attachments unless the user explicitly requests a copy. Ordinary
  commands return metadata and the existing local path only.
- Prefer stdout for ephemeral exports. When `--output` is requested, wamsg
  creates a `0600` file and refuses overwrite unless the user explicitly asks
  for `--force`.
- Local transcription requires an explicit whisper.cpp model. It creates a
  temporary text file, reads it, and removes the temporary directory.

## Typical sequence

```sh
wamsg doctor --json
wamsg chats --search "group name" --limit 10 --json
wamsg read 42 --since 7d --json
wamsg export 42 --since 30d --format csv > conversation.csv
```

See [references/commands.md](references/commands.md) for exact command and JSON
contracts.
