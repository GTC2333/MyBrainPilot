# BrainPilot Plugin Development

BrainPilot Preview Plugin SDK v1 lets a plugin contribute one or more read-only file previewers without importing BrainPilot internals.

For the broader marketplace boundary, compatibility model, planned Agent
Persona/Harness extensions, and testing policy, see
[`PLUGIN_ECOSYSTEM_DESIGN.md`](PLUGIN_ECOSYSTEM_DESIGN.md).

## Quick start

```bash
brainpilot plugin create my-viewer --id org.example.my-viewer
brainpilot plugin validate my-viewer
brainpilot plugin test my-viewer --environment local
brainpilot plugin pack my-viewer
```

The pack command prints the bundle path and SHA-256 value required by a marketplace entry.

## Manifest

```json
{
  "id": "org.example.my-viewer",
  "version": "0.1.0",
  "apiVersion": "1",
  "displayName": "My Viewer",
  "description": "Preview example research files.",
  "categories": ["visualization"],
  "engines": { "brainpilot": ">=0.1.1 <0.2.0" },
  "permissions": ["read:workspace"],
  "contributes": {
    "previewers": [{
      "id": "main",
      "match": { "extensions": [".example"] },
      "entry": "ui/index.html",
      "priority": 100,
      "mode": "readonly"
    }]
  }
}
```

`kind` and `previewers[].extensions` remain accepted for compatibility with the marketplace MVP, but new plugins should use `categories` and `match.extensions`.

`engines.brainpilot` is required for validation and packaging. BrainPilot uses one lockstep product version for Web, Backend, Runtime, CLI, Protocol, and Plugin SDK; plugins therefore declare one BrainPilot compatibility range rather than ranges for internal packages. Legacy installed plugins without a range remain readable, but new marketplace releases are rejected without one.

Plugins may additionally declare `protocols`, `environments`, `dependencies`,
and `conflicts`. BrainPilot checks these again at enable time and exposes a
target-version preflight through `/api/plugins/compatibility`. Public
conformance helpers live at `@brainpilot/plugin-sdk/testing`; no separate test
npm package is required.

## Preview RPC v1

The entry document reads its token from `location.hash`, announces readiness, and accepts an `ArrayBuffer` for the file selected by the user:

```js
const token = decodeURIComponent(location.hash.slice(1));

addEventListener("message", (event) => {
  const message = event.data;
  if (event.source !== parent || message?.token !== token) return;
  if (message.type === "preview/open" && message.rpcVersion === "1") {
    render(message.file, message.buffer);
    parent.postMessage({
      type: "preview/rendered",
      rpcVersion: "1",
      token,
      requestId: message.requestId
    }, "*");
  }
});

parent.postMessage({ type: "preview/ready", rpcVersion: "1", token }, "*");
```

Use the types exported by `@brainpilot/plugin-sdk` instead of duplicating message shapes. A plugin can also send `preview/error` and `preview/resize`.

## Assets and compatibility

Bundle files may include HTML, JavaScript, CSS, JSON, images, WebAssembly, and workers. Relative URLs are served from:

```text
/api/plugins/<plugin-id>/<version>/assets/<path>
```

The host loads the exact `entry` declared by the selected previewer. Multiple previewers may use different entry documents. Installation rejects unsupported Plugin API versions and incompatible `engines.brainpilot` ranges.

Preview RPC v1 supports complete-file transfer, host-selected companion files,
and bounded range delivery. Directory datasets, commands, and general compute
providers require future host implementations; the non-preview contribution
types below currently use deliberately small hosts.

Previewers can declare `delivery: "range"`. The host gives the iframe an
opaque, selection-scoped handle; the plugin requests bounded byte ranges with
`preview/read-range` and receives `preview/range-result`. No workspace path is
exposed to the plugin. `match.dataset.kind: "stem-siblings"` provides the first
general companion-file rule; directory datasets remain future work.

## Agent Instructions Protocol v1

An enabled plugin can append deterministic instructions to selected Agents:

```json
{
  "protocols": { "agentInstructions": "1" },
  "contributes": {
    "agentInstructions": [{
      "id": "academic-writing",
      "title": "Academic writing",
      "entry": "prompts/instructions.md",
      "targets": ["principal", "writer"],
      "mode": "append",
      "priority": 100
    }]
  }
}
```

Instructions are projected atomically on enable and read when an Agent is
created. They do not replace an in-flight context or BrainPilot's mandatory
tool/runtime instructions. Replacement Personas remain a later protocol.

## Catalogue sources and services

The built-in catalogue, legacy local `plugins/marketplace.json`, and configured
HTTPS catalogues share one loader. Remote sources are configured in
`plugins/marketplace-sources.json` and expose status through
`/api/plugins/sources`; installation still uses the same hashes and bundles.

Knowledge and literature plugins can configure independent HTTP(S) services in
Settings. Knowledge Service Protocol v1 supports health, capabilities and
citation-bearing query results. Literature Service Protocol v1 adds the
`unsubscribed → subscribed → connected → enabled` lifecycle and normalized
search results. The repository's static examples remain test fixtures rather
than production content packages.

## Implemented contribution types

| Contribution | Minimal host behavior | Built-in example |
|---|---|---|
| `skills` | On enable, atomically materializes the complete Skill directory into a plugin-owned global router category | Research Methods Skill (test) |
| `previewers` | Matches a selected file and opens Preview RPC v1 | Neuroscience Data Viewer |
| `knowledgeBases` | Opens the test UI and can bind a Knowledge Service v1 connection | Brain Atlas Knowledge |
| `panels` | Opens custom plugin UI in the marketplace host | Research Dashboard |
| `literatureProviders` | Opens the test UI and can bind a subscription service | Neuroscience Literature |
| `agentInstructions` | Appends targeted instructions when an Agent is created | Academic Writing Instructions (test) |
| `workflows` | Opens an interactive workflow UI | Reproducible Analysis Workflow |

The bundled knowledge, literature, panel, and workflow applications remain test
fixtures. Knowledge and literature additionally support remote connections, so
production content and indexes stay outside downloadable Bundles. Workspace
panel placement and agent-executed workflow steps require their dedicated host
APIs.

## Installed state and settings

- The marketplace owns discovery, download, details, updates, and rollback.
- Settings lists downloaded plugins only and provides their global enable/disable controls.
- Compatibility is evaluated against the running BrainPilot version on every read. Incompatible files remain installed but their contributions are not loaded, and they cannot be enabled.
- A disabled Skill is removed from the globally scanned router projection while its immutable installed Bundle remains available for re-enable, update, or uninstall.
