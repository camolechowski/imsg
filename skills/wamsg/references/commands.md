# wamsg command reference

Binary: `wamsg` from npm package `imsg-cli`. macOS only; node >= 22.13 or bun.

## Safety model

SQLite is opened with its read-only API. The CLI contains no WhatsApp UI,
Keychain, credential, network-provider, or send integration. `send`, `delete`,
`edit`, `mark-read`, `archive`, and `mute` always exit 2. JSON mode returns:

```json
{"error":"send is disabled: wamsg is a read-only local-data tool","code":"CAPABILITY_DISABLED","capability":"send","blocked":true}
```

## Environment

| Variable | Meaning |
|-|-|
| `WHATSAPP_DB_PATH` | Alternate local `ChatStorage.sqlite` path |

`--db PATH` has the same effect for one invocation.

## Exit codes

| Code | Meaning |
|-|-|
| 0 | success |
| 1 | access, schema, lookup, engine, or other runtime error |
| 2 | usage error, overwrite refusal, or disabled capability |

## Commands

### `wamsg containers --json`

Returns `{ "containers": WhatsAppContainer[] }`. Each item has `kind`,
`containerPath`, `databasePath`, `exists`, and `readable`. Discovery checks
only the known consumer, Business, and family group-container locations.

### `wamsg doctor --json`

Checks discovery, read-only database access, required schema columns,
WhatsApp.app presence, and the mutation-safety boundary. It reads schema
metadata, not message content.

### `wamsg chats --json`

Flags: `--limit`, `--groups`, `--dms`, `--search`.

Each chat includes numeric `id`, `jid`, `displayName`, `kind`, `participants`,
`lastMessageAt`, `lastMessageAtRaw`, `lastText`, counts, and archived/hidden/
removed flags. `kind` is `dm`, `group`, `broadcast`, or `unknown`.

### `wamsg read <chat-id|jid> --json`

Flags: `--limit` (default 50), `--since`, `--until`, `--from`.

Returns `{ "chat": WhatsAppChat, "messages": WhatsAppMessage[] }`. Messages
are oldest-first and include IDs, chat fields, text, normalized and raw dates,
direction, sender/recipient JIDs, WhatsApp's numeric type/status fields, and
attachment metadata.

### `wamsg search <query> --json`

Case-insensitive local text search. Flags: `--limit` (default 50), `--since`,
`--until`, `--from`. Results are newest-first.

### `wamsg attachments <chat-id|jid> --json`

Scoped to one conversation. Returns `{ chat, attachments }`; attachment rows
include media ID, related message ID, stored and resolved paths, local existence,
file size when present, title/author/duration metadata, and only a boolean for
remote-media-URL presence. It does not fetch or copy files.

### `wamsg export <chat-id|jid>`

Flags: `--format json|csv`, `--output PATH`, `--force`, `--limit`, `--since`,
`--until`, `--from`. Default output is stdout. Explicit output files use mode
`0600`; existing paths are protected unless `--force` is supplied. CSV uses a
fixed message column order and JSON-encodes the nested attachments cell.

### `wamsg transcribe <media-id> --model PATH --json`

Runs local whisper.cpp `whisper-cli` against an already-downloaded attachment.
Use `--engine PATH` for another whisper.cpp binary with the same CLI contract.
The command never downloads a model or media, and removes its temporary output.

## Storage compatibility

The adapter recognizes WhatsApp's local Core Data tables `ZWACHATSESSION`,
`ZWAMESSAGE`, and optional media/group-member tables. This is a private schema,
not a supported WhatsApp API. Missing required columns produce a fail-closed
`SCHEMA_UNSUPPORTED` capability error. Attachment MIME type is intentionally not
guessed because the observed media schema does not consistently store one.
