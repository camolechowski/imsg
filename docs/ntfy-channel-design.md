# ntfy.sh channel for Claude Code — research & design

Status: proposal (research complete, no implementation yet).

## What ntfy.sh is

[ntfy](https://github.com/binwiederhier/ntfy) ([docs](https://docs.ntfy.sh)) is an
open-source HTTP pub/sub push-notification service. Topics are created on the
fly; the topic name is effectively the password. Free public server at
ntfy.sh, fully self-hostable (single Go binary, Docker, SQLite/Postgres cache),
with Android/iOS/web/desktop apps and an official CLI (`ntfy pub` / `ntfy sub`).

Publish — any HTTP client:

```sh
curl -d "build done" ntfy.sh/my-secret-topic
```

Rich publish features (all via headers or a JSON body):

- `Title`, `Priority` (1–5, controls sound/vibration), `Tags` (emoji shortcodes)
- `Markdown` formatting, `Icon`, `Click` (tap-through URL)
- Attachments (PUT a file, or `Attach:` a URL; 15 MB cap on the public server)
- **Action buttons** (up to 3): `view` (open URL), `http` (fire a POST/GET/PUT
  at an arbitrary endpoint), `broadcast` (Android intent), `copy`
- Scheduled delivery (`At:` / `In:`), email forwarding, Go-template message
  transforms for webhook payloads
- Auth: username/password or access tokens; self-hosted servers get per-topic
  ACLs

Subscribe — programmatically, not just via the apps:

- `GET /<topic>/json` — long-lived NDJSON stream (one JSON object per line)
- `GET /<topic>/sse` — Server-Sent Events
- `GET /<topic>/ws` — WebSocket
- `?poll=1&since=<duration|timestamp|message-id|all>` — non-blocking catch-up
  with a cursor, i.e. exactly the poll/lookback model imsg already uses

Message JSON carries `id`, `time`, `event` (`message`/`open`/`keepalive`),
`message`, `title`, `priority`, `tags`, `click`, `attachment`.

Crucially, the phone apps can **publish** to a topic as well as receive, so a
pair of topics gives you a two-way channel with a human's phone using zero
custom client software.

## What the Claude Code Channels protocol is

Channels ([docs](https://code.claude.com/docs/en/channels),
[reference](https://code.claude.com/docs/en/channels-reference)) launched
March 2026 as a research preview. A channel is an **MCP server** that Claude
Code spawns as a subprocess over stdio:

1. Declare `capabilities.experimental['claude/channel'] = {}` — Claude Code
   registers a notification listener.
2. Push inbound events with `mcp.notification({ method:
   'notifications/claude/channel', params: { content, meta } })`. They land in
   Claude's context as `<channel source="..." ...meta>content</channel>`.
3. Two-way channels additionally expose a normal MCP **reply tool**
   (`capabilities.tools = {}` + `ListTools`/`CallTool` handlers).
4. Optional **permission relay**: declare
   `experimental['claude/channel/permission'] = {}` and Claude Code forwards
   every tool-approval prompt (`notifications/claude/channel/permission_request`
   with `request_id`, `tool_name`, `description`, `input_preview`). The channel
   answers with `notifications/claude/channel/permission`
   (`{ request_id, behavior: 'allow' | 'deny' }`). First answer (terminal or
   remote) wins.
5. Inbound must be **sender-gated** — an ungated channel is a prompt-injection
   vector.

Reference implementations (Telegram, Discord, iMessage, fakechat) live in
[anthropics/claude-plugins-official `external_plugins/`](https://github.com/anthropics/claude-plugins-official/tree/main/external_plugins)
— Bun + TypeScript, packaged as plugins (`.claude-plugin`, `.mcp.json`,
`skills/`, `server.ts`), config under `~/.claude/channels/<name>/`. During the
preview, custom channels run with
`claude --dangerously-load-development-channels plugin:...|server:...`.

## What already exists for ntfy × Claude Code

All existing integrations are **hook-based notifiers**, not Channels-protocol
channels:

- [coa00/claude-push](https://github.com/coa00/claude-push) — permission
  prompts as ntfy notifications with Allow/Deny buttons
- [jason-hchsieh/claude-ntfy](https://github.com/jason-hchsieh/claude-ntfy) —
  pure-bash plugin firing on Stop / PermissionRequest / Notification hooks
- [nickknissen/claude-ntfy-hook](https://github.com/nickknissen/claude-ntfy-hook)
  — interactive Allow/Deny over Tailscale
- [joshsymonds/claude-code-ntfy](https://github.com/joshsymonds/claude-code-ntfy)
  — Go wrapper that intercepts the `claude` command

None of them let you *talk to the session* — send follow-up instructions, get
conversational replies, or steer Claude mid-task. **A real ntfy channel plugin
does not exist yet.** That's the gap.

## Proposal: `claude-code-ntfy-channel`

A two-way channel plugin mirroring the official external_plugins layout, with
the same ethos as imsg: single small TypeScript server, zero runtime deps
beyond the MCP SDK (ntfy needs only `fetch` — no client library).

### Topology

Two secret topics on any ntfy server (public ntfy.sh or self-hosted):

- **outbound topic** — Claude → phone. The reply tool publishes here with
  `Title`, `Priority`, `Tags`, `Markdown`, optional `Click` and attachments.
- **inbound topic** — phone → Claude. The server holds a `/json` stream open
  and forwards each `message` event as a channel notification. On startup it
  replays missed messages with `?poll=1&since=<last-seen-id>` — the same
  cursor/lookback pattern as `imsg stream --lookback`, using ntfy's message id
  as the cursor.

Split topics (rather than one shared topic) keep Claude's own output from
echoing back into its context and let the two topics carry different ACLs.

### Permission relay is the killer feature

On `permission_request`, publish to the outbound topic with **`http` action
buttons**:

```json
{
  "topic": "…-out",
  "title": "Claude wants to run Bash",
  "message": "<description + input_preview>",
  "priority": 4,
  "actions": [
    { "action": "http", "label": "Allow", "method": "POST",
      "url": "https://ntfy.example/…-in", "body": "yes abcde" },
    { "action": "http", "label": "Deny",  "method": "POST",
      "url": "https://ntfy.example/…-in", "body": "no abcde" }
  ]
}
```

The inbound handler recognizes `^(y|yes|n|no) [a-km-z]{5}$` and emits the
verdict notification. Result: native push notification with one-tap
Allow/Deny from a lock screen — better UX than the official Telegram channel,
which requires typing the reply. This out-does every hook-based notifier above
because the same channel also carries full conversation.

### Sender gating (the hard part)

ntfy has no per-sender identity: anyone who knows the inbound topic name can
publish. Mitigations, layered:

1. Long random topic names (ntfy's own model: topic = password), generated by
   the configure skill, never printed to the transcript.
2. **Access-token auth** — require `NTFY_TOKEN`; on self-hosted servers give
   the token exclusive read/write ACLs on both topics via `ntfy access`.
3. Optional shared-secret prefix: inbound messages must start with `<secret> `,
   stripped before forwarding; everything else is dropped silently.
4. Only declare the permission capability when auth (2) or (3) is configured —
   mirrors the docs' rule that relay requires an authenticated sender path.

Docs must be explicit that on the public ntfy.sh server without a token, the
topic name is the entire security boundary.

### Plugin layout

```
ntfy-channel/
├── .claude-plugin/          # plugin manifest
├── .mcp.json                # { "ntfy": { "command": "bun", "args": ["server.ts"] } }
├── server.ts                # MCP server: stream subscriber, reply tool, relay
├── skills/
│   └── ntfy/                # /ntfy:configure, /ntfy:doctor, usage skill
├── tests/                   # against a local `ntfy serve` (single binary) — real
│                            #   integration tests, no mocks needed
└── README.md
```

Config in `~/.claude/channels/ntfy/.env`: `NTFY_SERVER` (default
`https://ntfy.sh`), `NTFY_TOKEN`, `NTFY_TOPIC_IN`, `NTFY_TOPIC_OUT`,
`NTFY_SECRET` (optional), plus a cursor file for the since-id.

Reply tool schema (`notify`): `text` (required), `title`, `priority` (1–5),
`tags`, `markdown` (bool), `click`, `attach_path`. Instructions string tells
Claude: conversational replies → plain `notify`; task-complete / blocked →
priority 4 with tags so the phone actually buzzes.

### What imsg contributes

Direct reuse of patterns already proven here: the poll/cursor wait-for-reply
contract from `skills/imsg/SKILL.md`, stream lookback semantics
(`docs/implementation-notes/stream-lookback.md`), the `doctor` command shape,
the opt-in safety config (`allowlist`/`confirmSend` → here: token required /
secret required), NDJSON handling, and the exit-code discipline. The ntfy
server code is arguably *simpler* than imsg because there's no OS database or
AppleScript involved — just HTTP — and unlike imsg it's cross-platform.

### Extending ntfy itself (secondary options)

- Contribute a Claude Code **message template** upstream (ntfy ships
  templates for GitHub/Grafana/Alertmanager) so raw hook payloads render
  nicely — small, easy upstream PR.
- A `ntfy` agent skill wrapping the official CLI (`ntfy pub`/`ntfy sub`) with
  an imsg-style SKILL.md contract — cheap to ship, useful even without the
  channels preview flag.
- Not worth building: another hook-based notifier (four already exist).

### Sequencing

1. MVP server: inbound `/json` stream → notification, `notify` reply tool,
   env config. Test with `--dangerously-load-development-channels server:ntfy`.
2. Permission relay with one-tap `http` action buttons.
3. `since=` cursor replay, doctor/configure skills, attachment support.
4. Package as plugin, publish to a marketplace; longer term, submit toward
   the community/official marketplace so it can run without the dev flag.

Ship it as its own repo (it's a different tool, different platform support —
ntfy is cross-platform, imsg is macOS-only), with imsg listed as the sibling
channel for the Apple-native path.
