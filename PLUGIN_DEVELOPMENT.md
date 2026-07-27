# BrainPilot Plugin Development

BrainPilot Preview Plugin SDK v1 lets a plugin contribute one or more read-only file previewers without importing BrainPilot internals.

## Quick start

```bash
brainpilot plugin create my-viewer --id org.example.my-viewer
brainpilot plugin validate my-viewer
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

Preview RPC v1 currently transfers the complete selected file and may include host-selected companion files. Range reads, directory datasets, commands, and general compute providers require future host implementations; the non-preview contribution types below currently use deliberately small hosts.

## Implemented contribution types

| Contribution | Minimal host behavior | Built-in example |
|---|---|---|
| `skills` | On enable, atomically materializes the complete Skill directory into a plugin-owned global router category | Research Methods Skill (test) |
| `previewers` | Matches a selected file and opens Preview RPC v1 | Neuroscience Data Viewer |
| `knowledgeBases` | Opens an enabled static knowledge application | Brain Atlas Knowledge |
| `panels` | Opens custom plugin UI in the marketplace host | Research Dashboard |
| `literatureProviders` | Opens a provider-owned searchable literature UI | Neuroscience Literature |
| `workflows` | Opens an interactive workflow UI | Reproducible Analysis Workflow |

Knowledge, literature, panel, and workflow contributions currently share the static application host and are marked as test plugins. Knowledge and literature are reserved for remote service/connection models rather than downloadable content Bundles. Workspace panel placement and agent-executed workflow steps require their dedicated host APIs.

## Installed state and settings

- The marketplace owns discovery, download, details, updates, and rollback.
- Settings lists downloaded plugins only and provides their global enable/disable controls.
- Compatibility is evaluated against the running BrainPilot version on every read. Incompatible files remain installed but their contributions are not loaded, and they cannot be enabled.
- A disabled Skill is removed from the globally scanned router projection while its immutable installed Bundle remains available for re-enable, update, or uninstall.
