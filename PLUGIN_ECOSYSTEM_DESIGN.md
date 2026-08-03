# BrainPilot Plugin Ecosystem Design

Last updated: 2026-07-28

This document consolidates the product and protocol decisions made during the
plugin-marketplace discussion. It distinguishes shipped behavior from agreed
direction and unimplemented proposals.

## 1. Product boundary

BrainPilot's marketplace is an extension catalogue, not only a Skill store. It
must eventually cover four families:

1. **Downloaded extensions** — Skills, file previewers, UI panels and other
   functional bundles installed into a BrainPilot deployment.
2. **Service connections** — independently deployed knowledge services and
   subscription-based literature providers. Their content and indexes are not
   stored in the BrainPilot repository or downloaded as ordinary bundles.
3. **Agent extensions** — instructions, replaceable role personas and external
   agent harnesses.
4. **Workflows** — executable task graphs that can be represented and observed
   through Graph of Trace (GoT).

Official extensions may live in the BrainPilot repository during the bootstrap
phase. Distribution, catalogue updates and third-party maintenance must later
move to a separate marketplace service without changing the bundle lifecycle.

## 2. User-facing ownership

- The **Marketplace** owns discovery, categories, search, details, download,
  update, rollback and an enable/disable shortcut.
- **Settings** lists only locally downloaded extensions and owns their ongoing
  enable/disable configuration.
- Every marketplace item has a detail view before installation.
- Protocol demonstrations are visibly marked as test plugins.
- Knowledge and literature entries will use `Connect` or `Subscribe`, not
  `Download`, when their service protocols are implemented.

Enablement is currently global to one BrainPilot data root. Project- and
session-scoped policies are future extensions.

## 3. Current implementation

The repository currently provides:

- a curated local catalogue and an installed-plugin registry;
- bundle download/local loading, hash verification, atomic installation,
  enable/disable, uninstall, compatible update and one-version rollback;
- a first-class marketplace page and installed-only Settings page;
- complete-directory Skill projection into the global router, including
  automatic migration from the old single-file layout;
- Preview RPC and enabled-only preview/application hosts;
- official/test examples for Skills, previews, panels, knowledge, literature
  and workflows;
- one lockstep BrainPilot product version and per-plugin compatibility ranges.
- protocol/environment/dependency/conflict checks and target-version preflight;
- built-in, local and independently configured HTTPS catalogue sources;
- bounded preview ranges with opaque handles and stem-sibling datasets;
- persistent knowledge/literature connections and subscription lifecycle;
- append-only targeted Agent Instructions loaded at Agent creation.

The panel and workflow examples remain protocol/UI fixtures. Knowledge and
literature now have connection/subscription protocol hosts, while their static
examples remain fixtures. Append-only Agent Instructions are implemented;
replacement Personas and harness contributions have not yet been added.

## 4. Distribution and npm package policy

Plugins are BrainPilot bundles with their own SemVer; they are not required to
be npm packages. At present only one npm package was added specifically for the
ecosystem: `@brainpilot/plugin-sdk`.

Do not add a separate `@brainpilot/plugin-test` package. Public authoring and
conformance utilities should be exported from the existing SDK:

```text
@brainpilot/plugin-sdk
@brainpilot/plugin-sdk/node
@brainpilot/plugin-sdk/testing
```

The SDK testing entry should contain manifest/bundle validation, simulated
hosts, contribution contract suites, fixtures and compatibility-report helpers.
BrainPilot's private host integration tests remain next to their implementations
in `backend-core`, `web` and `runtime`.

## 5. Version and compatibility model

All BrainPilot monorepo packages share one lockstep product version. Plugins
have independent versions and declare one host range:

```json
{
  "version": "1.2.0",
  "apiVersion": "1",
  "engines": { "brainpilot": ">=0.1.1 <0.2.0" }
}
```

Compatibility is not one Boolean. It has four layers:

1. **Install compatibility** — product range, Plugin API, contribution protocol
   and deployment environment.
2. **Runtime compatibility** — the enabled contribution can load and complete
   its minimum protocol exchange.
3. **Composition compatibility** — multiple plugins do not produce unresolved
   identifier, priority, Persona or provider conflicts.
4. **Upgrade compatibility** — host/plugin upgrades preserve state or provide a
   migration and rollback path.

Future manifests should be able to declare contribution protocol versions,
deployment environments, plugin dependencies and explicit conflicts. Breaking
host contracts require a protocol/API version change even while BrainPilot is
pre-1.0; patch releases must not silently break an existing Plugin API.

An incompatible installed plugin remains on disk but cannot be enabled and is
excluded from every contribution host. BrainPilot upgrades should preflight all
installed plugins and present compatible, unverified and incompatible results.

## 6. Compatibility testing

`@brainpilot/plugin-sdk/testing` now provides conformance reports and host
matrix entry points. It is the base for five levels of tests:

1. static manifest, paths, entries, version ranges and bundle validation;
2. contribution-specific contract tests against a simulated host;
3. install/enable/disable/update/rollback/uninstall lifecycle tests;
4. coexistence tests for collisions and deterministic selection;
5. a host matrix covering the minimum declared version, current stable version
   and next/main on both local and cloud deployment shapes.

Contribution suites must cover their actual contracts:

- Skills: discovery, full-directory references/assets and disable visibility;
- previewers: matching, RPC lifecycle, compound files and errors;
- service connectors: capability negotiation, query results, citations,
  timeout and reconnect;
- workflows: graph validation, run, pause, resume, cancel and artifacts;
- Agent profiles: target selection, composition order and retained host
  invariants;
- harnesses: prompt, streaming events, steering, abort, artifacts and reconnect;
- panels: host messages, theme, resize and declared placement.

Official releases must pass the full matrix. Third-party catalogue entries can
be labelled `verified`, `author-declared`, `warning` or `incompatible` according
to centrally recorded results.

## 7. Agent prompt extensions

Skills influence an Agent only after discovery/loading; they do not replace its
system Persona. Append-only `agentInstructions` are implemented instead of
letting a plugin overwrite `bp_template/agents/*/prompt.md`. The example also
shows the planned `agentProfiles` shape:

```json
{
  "contributes": {
    "agentInstructions": [{
      "id": "academic-writing",
      "targets": ["principal", "writer"],
      "entry": "prompts/academic-writing.md",
      "mode": "append",
      "priority": 100
    }],
    "agentProfiles": [{
      "id": "academic-writer",
      "targets": ["writer"],
      "entry": "prompts/writer.md",
      "mode": "replace-persona"
    }]
  }
}
```

`agentProfiles` / `replace-persona` remains planned. It will replace the BrainPilot role Persona, not the underlying
provider/harness tool contract. Mandatory host instructions such as tool use,
managed paths and runtime coordination remain under BrainPilot ownership.

Composition rules:

- one selected replacement Persona per Agent;
- multiple append/prepend fragments are allowed;
- fragments use deterministic `priority`, then plugin-ID ordering;
- prompt/profile changes apply when an Agent session is created or explicitly
  recreated, rather than mutating an in-flight model context.

## 8. Harness extensions (planned)

A harness plugin provides an external Agent runtime through a versioned adapter,
not an arbitrary import into BrainPilot internals. The minimum session contract
is `prompt`, streaming subscription, `steer`, `abort` and `dispose`, with
normalized events and artifacts.

Implement the delegated form first:

```text
BrainPilot Agent
  -> delegate_to_harness tool
  -> plugin harness/service
  -> normalized events, result and artifacts
  -> GoT node(s)
```

BrainPilot continues to own the session, workspace, GoT and orchestration. A
later adapter may let a selected Agent slot be fully backed by a plugin harness.
Complete replacement of the principal BrainPilot runtime is not an initial
ecosystem goal.

## 9. Skill lifecycle decision

Enabling a Skill copies its complete directory into a plugin-owned global router
category. Disabling removes that runtime projection so Agents can no longer
discover it, while retaining the immutable installed bundle for re-enable,
update or uninstall. No proactive Agent notification is required. An Agent that
already loaded the Skill may retain its text in conversation context.

## 10. Agreed implementation order

1. Expand the implemented SDK conformance runner with contribution-specific simulated hosts.
2. Add replacement Agent Profile schemas and Settings selection.
3. Add contract tests for Persona conflicts.
4. Define delegated Harness Protocol v1 and its GoT event mapping.
5. Move real knowledge/literature catalogue entries to independently maintained services.
6. Promote Workflow/GoT from a static fixture to an executable protocol.
