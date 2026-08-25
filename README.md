# imsg + wamsg

[![npm](https://img.shields.io/npm/v/imsg-cli)](https://www.npmjs.com/package/imsg-cli)
[![CI](https://github.com/camolechowski/imsg/actions/workflows/ci.yml/badge.svg)](https://github.com/camolechowski/imsg/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/imsg-cli)](LICENSE)

Read, search, send, poll, watch, and stream iMessages from the terminal. Zero
runtime dependencies. Runs on node >= 22.13 or bun. macOS only — installs
anywhere, but every command (except `help`) prints a warning and exits 1 on
other platforms.

The package also includes `wamsg`, a separate, strictly read-only WhatsApp
companion for local macOS data. It discovers WhatsApp containers, lists and
reads chats, searches messages, locates downloaded attachments, exports JSON or
CSV, and can pass a local attachment to whisper.cpp. `wamsg` cannot send,
modify WhatsApp databases, drive the WhatsApp UI, read credentials, or call a
provider.

## Install

```sh
npm i -g imsg-cli
# or
bun add -g imsg-cli
```

Or try it without installing:

```sh
npx -y imsg-cli doctor    # bunx imsg-cli doctor is faster
```

Or from a checkout:

```sh
git clone https://github.com/camolechowski/imsg.git && cd imsg
bun install && bun run build
npm i -g .   # or: bun link
```

## Setup: Full Disk Access (required)

Reading `~/Library/Messages/chat.db` requires granting Full Disk Access to your
terminal app:

1. System Settings > Privacy & Security > Full Disk Access
2. Add your terminal (Terminal, iTerm, Ghostty, ...)
3. Restart the terminal

Sending additionally triggers a one-time Automation permission prompt for
Messages.app on your first real send.

Verify everything:

```sh
imsg doctor
```

## Usage

```sh
imsg chats -n 10                              # recent conversations
imsg read +14085551234 --since 7d             # one conversation, last week
imsg search "dinner" --since 30d              # full-text search
imsg send +14085551234 "running late"         # send a text
imsg send +14085551234 --file ~/Desktop/pic.jpg   # send a file
imsg watch                                    # tail all new messages live
imsg watch +14085551234 --timeout 300         # block up to 5m for a reply
imsg poll --since-rowid 48291 --json          # non-blocking: new since cursor
imsg stream --from +14085551234 --timeout 600 # NDJSON event stream for agent monitors
imsg stream --chat-id 12 --from +17739974600 --lookback 2m # replay 2m, then monitor live
imsg doctor                                   # check permissions & environment
```

Every command takes `--json` for machine-readable output.

## WhatsApp: read-only local access

```sh
wamsg doctor --json
wamsg containers --json
wamsg chats --search "project" --json
wamsg read 42 --since 7d --json
wamsg search "meeting" --since 30d --json
wamsg attachments 42 --json
wamsg export 42 --format json --output ./chat-export.json --json
wamsg export 42 --format csv > ./chat-export.csv
wamsg transcribe 731 --model /absolute/path/ggml-base.en.bin --json
```

`wamsg` reads the consumer database at
`~/Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite`
by default and also discovers the WhatsApp Business and family group
containers. Set `WHATSAPP_DB_PATH` or pass `--db` for an alternate local
database. Full Disk Access may be required.

WhatsApp's local Core Data schema is private and unsupported. `wamsg` checks
required tables and columns before querying and fails with
`SCHEMA_UNSUPPORTED` when it cannot safely interpret them. Timestamps retain a
`dateRaw` field; implausible values become `date: null` instead of being
guessed.

Exports default to stdout (so shell redirection follows normal shell rules).
When `--output` is used, `wamsg` writes only to that explicit path, uses mode
`0600`, and refuses to overwrite unless `--force` is present. Attachments are
never copied by list, read, search, or export. Local transcription requires an
explicit whisper.cpp model and uses a temporary transcript file that is removed
before exit.

Outbound and mutating commands are hard-disabled:

```sh
wamsg send somebody@example.test "hello" --json
# {"error":"send is disabled: wamsg is a read-only local-data tool",...
#  "code":"CAPABILITY_DISABLED","blocked":true}
```

See [skills/wamsg/references/commands.md](skills/wamsg/references/commands.md)
for command contracts, output fields, and limitations.

## Safety config (opt-in)

No config file = current unrestricted behavior. Create
`~/.config/imsg/config.json` to enable rails:

```json
{
  "allowlist": ["+14085551234", "partner@example.com"],
  "confirmSend": true
}
```

- `allowlist` restricts send recipients and poll/watch targets. Blocked
  operations exit 2 and emit no message data. An empty allowlist blocks
  everything; omit the key to disable the gate.
- `confirmSend: true` requires `--yes` on every send.

## Exit codes

| Code | Meaning |
|-|-|
| 0 | success / new messages |
| 1 | error |
| 2 | usage error or blocked by safety policy |
| 3 | poll: no new messages |
| 124 | watch/stream: timeout |

## Agent usage

AI agents should install the bundled skill (this repo's layout supports
`npx skills add camolechowski/imsg`) and follow
[skills/imsg/SKILL.md](skills/imsg/SKILL.md) — it covers the poll/cursor
wait-for-reply pattern, the JSON contracts, and the send safety rules. The full
command reference lives at
[skills/imsg/references/commands.md](skills/imsg/references/commands.md), and
copy-paste use-case recipes at
[skills/imsg/references/recipes.md](skills/imsg/references/recipes.md).

## Development

```sh
bun install
bun run typecheck
bun run test        # synthetic fixture db; never touches real messages
bun run build       # bundles to dist/cli.js (node shebang)
```

## License

MIT
