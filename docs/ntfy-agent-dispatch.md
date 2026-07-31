# Pub/sub dispatch to remote Claude agents — research & design

Status: proposal. Companion to [ntfy-channel-design.md](./ntfy-channel-design.md),
which covers the human↔session channel; this doc covers the machine↔machine
angle: using a pub/sub bus (ntfy.sh or similar) to emit work requests to
Claude agents running on dedicated machines.

## Prior art, so we build the right thing

- **Anthropic's hosted stack already does a version of this.** Claude Code on
  the web / remote sessions can be woken by scheduled triggers and poked into
  existing sessions; Dispatch (Q1 2026) relays requests to your own desktop;
  Remote Control runs Claude Code on a server driven by API/webhooks. The DIY
  pub/sub fleet described here is the *self-hosted, own-hardware* analog —
  worth building when you want your own machines, your own transport, and no
  dependency on Anthropic's relay.
- **Headless execution is a solved primitive.** `claude -p "<prompt>"
  --output-format stream-json` runs one non-interactive turn and emits
  machine-readable events; `--resume` continues a session; the Agent SDK gives
  the same programmatically. The missing piece is only *transport*: how a
  request reaches the machine and how results come back.
- **Fleet orchestrators exist** (amux, Claude Fleet, tmux farms) but they are
  dashboard-first and pull in a control server. The pub/sub approach is the
  minimal alternative: no inbound ports on any worker, no central app — just a
  topic namespace.

## Is ntfy a job queue? Mostly no — and that's fine

Facts that shape the design ([config docs](https://docs.ntfy.sh/config/)):

| Property | ntfy reality |
|-|-|
| Message size | ~4 KB practical max (FCM/APNS ceiling; >4K "largely untested") |
| Delivery semantics | Fan-out pub/sub. Every subscriber gets every message. No acks, no consumer groups, no exclusive delivery |
| Offline durability | Cache only: 12 h in-memory by default; survives restarts only with `cache-file` (SQLite) or Postgres on a self-hosted server |
| Replay | `since=<message-id>` cursor against the cache; total per-topic ordering by server-assigned id |
| Backpressure / retries | None. Idempotency is the consumer's job |

So ntfy is not a work queue in the RabbitMQ sense. It is, however, an
excellent **signaling bus**: tiny, HTTP-native, no client libraries, no open
inbound ports on workers (they dial out), free phone visibility of every
event, and a good-enough replay cursor when self-hosted with a cache file.

Design rule that falls out: **messages carry intent and pointers, never
payloads.** A job message is a <4 KB JSON envelope; anything big (long
prompts, diffs, results) lives in git, S3, or an ntfy attachment, referenced
by URL. Results come back as branches/PRs plus a small completion event.

## Architecture

```
                    ┌─────────────────────────────┐
   you / CI / cron  │   ntfy server (self-hosted, │   phone app subscribes to
  ──publish──────▶  │   cache-file, token ACLs)   │ ◀── fleet-events for free
                    └──────┬──────────────┬───────┘
             workers dial out (no inbound ports)
                    ┌──────▼─────┐  ┌─────▼──────┐
                    │ worker d.  │  │ worker d.  │   each: subscribe /json,
                    │ machine A  │  │ machine B  │   spawn `claude -p` or SDK,
                    └────────────┘  └────────────┘   publish lifecycle events
```

### Topic namespace

- `fleet-<ns>-jobs` — broadcast job requests (shared pool), or
- `fleet-<ns>-<host>-jobs` — per-machine targeting (simplest, start here)
- `fleet-<ns>-events` — all lifecycle events, one topic so a single phone
  subscription watches the whole fleet
- `job-<id>` — optional per-job topic for interactive follow-ups and
  permission relay on long tasks

`<ns>` is a long random string; topics are capability URLs.

### Job envelope (≤4 KB)

```json
{
  "v": 1,
  "id": "job-8f3ka",
  "repo": "github.com/camolechowski/imsg",
  "ref": "main",
  "prompt": "run the test suite and fix any flaky tests",
  "prompt_url": null,
  "mode": "acceptEdits",
  "deliver": "pr",
  "reply_to": "fleet-x-events",
  "ts": 1769800000,
  "nonce": "…",
  "sig": "hmac-sha256(secret, canonical-json)"
}
```

`prompt_url` replaces `prompt` when the instruction is large. `sig` is
mandatory — see security.

### Worker daemon (~200 lines, same zero-dep ethos as imsg)

Loop: hold `GET /<jobs-topic>/json` open; on reconnect, replay with
`since=<last-id>` from a cursor file; for each message → verify HMAC +
timestamp window + unseen nonce → clone/fetch repo at `ref` in a scratch
worktree → spawn `claude -p --output-format stream-json --permission-mode
<mode>` → translate the stream into small events published to `reply_to`:

- `accepted` / `started` (worker id, job id)
- `progress` (throttled: current tool, turn count)
- `needs_permission` → publish to `job-<id>` with one-tap `http`
  Allow/Deny action buttons (identical mechanism to the channel doc)
- `done` (result: PR/branch URL, cost, duration) / `failed` (error, log URL)

Each event is also a native push notification on your phone — observability
for free, no dashboard.

### Shared-pool claiming (only if broadcast topics are used)

ntfy fans out to all workers, so a shared pool needs a claim step: on
receiving a job, a worker publishes `{"claim": "<job-id>", "worker": "A"}` to
the job topic, then polls the topic with `since=` and takes the job only if
its claim has the **lowest message id** for that job (server-assigned ids give
total order per topic). Losers drop it. This is a workable lease, but it's a
protocol built on sand — if a pool with contention is the real workload,
that's the signal to move to a real broker (below), or simply avoid it with
per-machine topics + a dumb round-robin publisher.

## Security: a job bus is an RCE bus

Anyone who can publish a job message executes prompts on your machines with
repo access. Layers, all of them:

1. **Self-hosted ntfy** with `cache-file`, auth on, and token ACLs: publisher
   token = write-only on jobs topics; worker tokens = read on jobs, write on
   events. Public ntfy.sh is fine for the phone-notification topic, never for
   the jobs topic.
2. **Signed envelopes**: HMAC over canonical JSON with a fleet secret, plus
   `ts` freshness window and nonce dedupe. The transport is then untrusted —
   even a leaked topic name doesn't grant execution.
3. **Worker-side policy**: allowlist of repos and refs; pin
   `--permission-mode` ceilings per repo; run in a sandbox/container with a
   scoped deploy key; cap wall-clock and spend per job.
4. **Prompt provenance**: the prompt is untrusted input to the agent — same
   posture as the channel doc's sender gating. High-privilege modes
   (`bypassPermissions`) only for repos/tasks explicitly marked safe, ideally
   never.

## When to use a real broker instead

Graduate from ntfy when you need any of: payloads >4 KB in-band, exactly-once
or acked delivery, consumer groups / work-stealing without the claim hack,
backpressure, or >~1 msg/sec sustained. The natural steps up, in order of
weight: **Redis Streams** (consumer groups, tiny ops), **NATS JetStream**
(proper work queues, K8s-native), **MQTT 5 shared subscriptions** (if already
running Mosquitto/EMQX), RabbitMQ/SQS beyond that.

The hybrid worth naming: **real broker for the job data-plane, ntfy for the
human plane** — notifications, one-tap permission approvals, and job kickoff
from a phone (publish a job envelope from the ntfy app's compose box). The
two docs in this folder then compose: broker → worker → headless session,
with the ntfy channel plugin attached to that session for human oversight.

## Minimal viable slice

1. Per-machine topics, no pooling, no claiming.
2. `fleetd` worker daemon (TS/Bun, MCP-free — this one isn't a channel, it's
   a standalone subscriber): subscribe → verify → `claude -p` → publish
   events. Cursor file for `since=` replay.
3. `fleet` publisher CLI: `fleet run --host A --repo imsg "fix the flaky
   stream test"` → signs and publishes the envelope.
4. Phone: subscribe to the events topic; needs_permission events carry
   Allow/Deny buttons.
5. Later: per-job topics for mid-task follow-ups (which is exactly the ntfy
   *channel* from the companion doc, attached to a resumed session).
