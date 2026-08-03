# @brainpilot/runtime

The orchestration runtime for **BrainPilot** — the open-source, single-user
multi-agent platform built on TypeScript + the [Pi SDK](https://pi.dev). This
package owns the agent lifecycle and is the **state authority**: a Principal
agent coordinating specialist agents through a durable flat task ledger, exposed as a
Hono + SSE server.

It is consumed by `@brainpilot/backend-core` (which proxies to it as a stateless
byte-passthrough) and, in hosted deployments, by the platform layer.

## What lives here

- `SessionManager` — session lifecycle, agent registry, **state authority**
  (`status = idle | running | error | stopped`), `metrics()`.
- `MasAgent` — per-agent wrapper over a Pi `AgentSession`; emits AG-UI events.
- `SubagentManager` — isolated, bounded leaf sessions created by persistent experts.
- System tools + access control, the external-MCP bridge, Graph-of-Trace.
- The Hono server (`./server`) with the SSE event stream.

All wire types come from `@brainpilot/protocol` (the zod SSOT).

## Isolated subagents

Librarian, Engineer, Experimentalist, Writer, and Auditor can use
`spawn_subagent` with their allowed built-in profiles. A batch contains 1–4
leaf workers. The compatible default waits for all structured `submit_result`
payloads; `wait: false` returns child ids immediately. Experts can continue
working, inspect them with `get_subagent`, join them with `wait_subagent`, or
stop owned children with `cancel_subagent`. `list_subagent_profiles` returns the
built-in and deployment-defined profiles authorized for the calling expert.
Child histories and scratch files live under
`.bp/<sessionId>/subagents/<childId>/`; declared artifacts are published to
`workspaces/<sessionId>/subagent-results/<childId>/`.

Official profiles are `literature-scout`, `evidence-extractor`, `code-runner`,
`method-reviewer`, `repo-scout`, `api-librarian`, and `code-reviewer`.
Deployment overrides and complete custom profiles live at
`bp_template/subagents/<profile>/prompt.md` and `profile.json`. Custom profiles
use kebab-case names and strict version-1 configs; parent roles and tools remain
allowlisted. Bounds are configurable with `BP_SUBAGENT_MAX_CONCURRENCY`
(default 4), `BP_SUBAGENT_TIMEOUT_MS` (default 600000), and
`BP_SUBAGENT_COPY_MAX_BYTES` (default 256 MiB). Reference inputs are read-only
by tool policy; this v1 behavior isolation is not an OS sandbox for hostile bash.

## Persistent storage contract

The runtime is single-user: reusable cross-session files live directly under
`<BP_DATA_DIR>/data/`, while session workspaces live under
`<BP_DATA_DIR>/workspaces/<sessionId>/`. `/data/...` is the stable logical API
prefix. A hosted multi-user deployment must isolate users with separate data
roots/volumes; `BP_USER_ID` no longer selects a nested storage root.

On upgrade from the former `data/<userId>/` layout, startup migrates only the
known legacy directory (`BP_USER_ID`, or `local` when unset) and records the v2
layout outside the user-visible `data/` tree. Ambiguous mixed layouts fail
readiness without moving files so an operator can resolve them safely.

## Liveness contract (R-3)

The runtime imposes **no fixed wall-clock cap on a single agent turn.** A
multi-hour research run is never killed by a timer. Liveness is
**activity-based, not duration-based.**

**Guarantees:**

1. **No hard timeout for persistent expert turns.** There is no `120s`-style
   cap on Principal or specialist turns. Isolated leaf subagents are the one
   deliberate exception: they use the bounded timeout documented above.
2. **A turn ends only on a real terminal condition** — the agent finishes the
   run, the run errors, or it is **explicitly aborted** via
   `SessionManager.interrupt(sessionId, agentName?)` (user stop) or
   `SessionManager.evictSession(sessionId)` (idle reclaim / shutdown). The
   runtime never aborts a turn on a timer of its own.
3. **No inactivity timeout either.** Silence is not treated as death.

**Liveness signal** — `SessionManager.metrics()` (served at `GET /metrics`) is
the authority a hosting layer should use:

| field | meaning |
|-------|---------|
| `runningAgents` | count of agents currently in `status === "running"` |
| `lastActivityAt` | ISO timestamp, advanced on **every** emitted event / state change (prompt accepted, status transition, run finished, …) |

**"Still alive" = `runningAgents > 0`, or a recently-advanced `lastActivityAt`.**
An idle reaper must key off these — never off elapsed wall-clock since the
prompt started. As long as a long-running agent keeps `runningAgents > 0` (or
keeps advancing `lastActivityAt`), it must not be reaped.

**Bash / tool calls** run inside the Pi SDK. The runtime adds no bash tool of
its own and configures no Pi turn/tool timeout. A separately configurable
per-tool timeout (e.g. a ~30min bash default) would belong at the Pi-SDK tool
layer and would not change the turn-liveness contract above.

**Validate end-to-end:** start a session, issue a prompt that runs longer than
any historical timeout, and poll `GET /metrics` — the run stays alive
(`runningAgents > 0`, `lastActivityAt` advancing) until the agent itself
completes, with no runtime-initiated abort.
