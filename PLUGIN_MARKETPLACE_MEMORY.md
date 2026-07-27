# BrainPilot Plugin Marketplace — Engineering Memory

Last updated: 2026-07-24
Working branch: `codex/plugin-marketplace-mvp`

## Goal

Build a controlled extension marketplace that separates Skills, knowledge-base providers, and functional plugins. The first executable vertical slice is a read-only NIfTI previewer.

## Progress

- Implemented a deployment-curated marketplace and persistent installed-plugin registry under `<BP_DATA_DIR>/plugins/`.
- Added real local-relative and HTTPS bundle download, SHA-256 verification, path traversal checks, size/file-count limits, atomic installation, enable/disable, and uninstall.
- Added marketplace panels for Skills, knowledge bases, and functional plugins. Per-extension switches live in the marketplace; Settings is reserved for future global policy.
- Added a built-in, verified `org.brainpilot.nifti-viewer` marketplace entry so a fresh deployment can exercise the flow without an external catalogue.
- Added enabled-previewer discovery and an enabled-only UI endpoint with a restrictive CSP.
- Added frontend suffix/priority matching and a sandboxed iframe host. The host reads only the file selected by the user and transfers its bytes with `postMessage`; plugin code receives no BrainPilot API, cookie, DOM, or network capability.
- Added a dependency-free NIfTI-1 viewer that reads `.nii` and browser-supported `.nii.gz`, shows header metadata, and renders the central axial slice.
- Promoted the internal manifest and message shapes into the publishable `@brainpilot/plugin-sdk` package. Legacy `kind` and `extensions` manifests normalize into the v1 contribution model.
- Added Preview RPC v1 (`initialize`, `open`, `dispose`, `ready`, `rendered`, `error`, `resize`) with a compatibility path for the original ready/file messages.
- Added per-previewer entry loading and enabled-only multi-asset serving for JS, CSS, images, JSON, WASM, and workers.
- Added `brainpilot plugin create`, `validate`, and `pack` developer commands plus a generated previewer template.
- Added Plugin API and `engines.brainpilot` compatibility validation.
- Implemented minimal hosts and built-in examples for all six declared types: routed Skill Pack, NIfTI Previewer, static Brain Atlas Knowledge Base, Research Dashboard UI Panel, searchable Neuroscience Literature Provider, and interactive Reproducible Analysis Workflow.
- Added a shared enabled-application discovery endpoint and marketplace Open action for knowledge, literature, panel, and workflow contributions.
- Promoted the marketplace from a Settings-only panel to a first-class workspace page. Its primary-navigation entry sits directly below Live Demo and exposes category counts, search, install/enable controls, state summaries, responsive cards, and an embedded application surface.
- Reduced the Settings plugin tab to an installed-only management surface. Discovery and download exist only in the marketplace; both surfaces can enable or disable downloaded extensions.
- Added a universal marketplace detail dialog for every extension, including non-UI contributions. It shows description, plugin ID, publisher, version, kind, installation state, categories, declared capabilities, and context-appropriate download/enable/open actions.
- Added an official in-repository release index. Official sources are packaged into immutable per-version bundles at runtime, while the marketplace exposes the latest compatible manifest plus ordered release history and notes.
- Extended the installed Registry compatibly with `activeVersion`, `previousVersion`, and `updatedAt`. Registries written before this change automatically treat `manifest.version` as the active version.
- Added update discovery, atomic update, and rollback APIs. Updates preserve enabled state, keep the immediately previous bundle, switch all contribution discovery to the active manifest, and prune older inactive versions.
- Published NIfTI Viewer `0.2.0` alongside `0.1.0` as the first official update path; generated static assets receive their release version so update/rollback can be verified in the running viewer.
- Added marketplace update badges, current/latest version facts, release history, release notes, update action, and rollback action. Settings remains installed-only and intentionally does not become a second update catalogue.
- Marked protocol/demo entries (Skill, knowledge, literature, panel, workflow, and File Context Bridge) with explicit `status: test` marketplace metadata and a visible “测试插件” badge. Neuroscience Data Viewer remains the only unmarked production-capable built-in example.
- Standardized the monorepo on one lockstep BrainPilot version for plugin compatibility. New publishable manifests require `engines.brainpilot`; marketplace and Settings expose the required range and current version, and incompatible installed plugins remain on disk but are excluded from all contribution hosts.
- Replaced the original single-file, three-level Skill projection with an atomic complete-directory projection at `skills-router/99_Marketplace_<plugin-id>/<skill-id>/`. Disable detaches and deletes only this runtime projection; the installed Bundle remains intact.

## Current execution model

```text
Marketplace manifest + verified bundle
  -> installed registry (disabled by default)
  -> user enables previewer
  -> FileSidebar matches longest extension, then priority
  -> sandboxed iframe loads enabled plugin UI
  -> host transfers selected file bytes
  -> plugin renders a read-only preview
```

The backend never evaluates plugin JavaScript. The iframe uses `sandbox="allow-scripts"`; its response CSP disables network connections and all undeclared resource classes.

## Reserved service architecture

The knowledge and literature model is intentionally reserved for a later service-backed implementation; do not deepen the current static-bundle examples into production content packages.

- Literature is subscription-based. A marketplace entry represents an entitlement and remote provider connection, with lifecycle states such as `unsubscribed`, `subscribed`, `connected`, and `enabled`; literature content is not downloaded as a plugin Bundle.
- Knowledge bases are independent services. BrainPilot may offer a hosted service, while users may connect a separately deployed compatible service. Knowledge content and indexes do not live in the BrainPilot repository.
- BrainPilot keeps only the service protocol, connector configuration, health/capability negotiation, query/citation types, test mocks, and self-hosting documentation.
- The intended Knowledge Service Protocol v1 surface includes health, capabilities, collections, query, and document retrieval. Agent-facing results must carry normalized citations.
- The marketplace action for service entries is `Subscribe` or `Connect`, not `Download`. Download/update/rollback remains for Skills and functional plugin Bundles.
- Settings must eventually separate downloaded extensions, knowledge-service connections, and literature subscriptions. The current Brain Atlas and Neuroscience Literature static examples are fixtures, not the target production delivery model.

Workflow and GoT design discussion is maintained separately in [`docs/WORKFLOW_GOT_DESIGN.md`](docs/WORKFLOW_GOT_DESIGN.md). The current static workflow contribution remains a test plugin until that executable protocol is implemented.

## Skill activation across sessions

- Marketplace Skills materialize under `bp_template/skills-router/99_Marketplace/<plugin>/<skill>/` rather than Pi's always-on `bp_template/skills/` directory.
- Existing agents already own a `skill_search` tool bound to the router directory. `skill_search` scans the filesystem on every query and has no catalogue cache, so an enabled Skill is discoverable by existing and new sessions on their next tool call without recreating the session or runtime.
- Activation is instance/global today: all sessions sharing the same BrainPilot data root see the same enabled marketplace Skills. Per-project or per-session enablement is not implemented.
- Hot discovery is not the same as awareness. An agent already running a turn will not automatically search again merely because a Skill was installed. A future catalogue-change event should notify sessions on their next turn and advertise added/updated Skill names.
- Disabling prevents future discovery but cannot remove Skill text already returned into an existing conversation context. Reproducible sessions may later need version pinning or a recorded Skill snapshot.
- The current materializer copies only the declared `SKILL.md`; complete Skill packages must also materialize referenced scripts, templates, and `references/` files atomically.

## Decisions and lessons

1. Installation is not execution. A marketplace feature is incomplete until the file surface dispatches to an enabled contribution and a constrained host runs it.
2. Keep lifecycle controls close to extensions. Install/enable/disable/uninstall belong in the marketplace; Settings should contain only deployment-wide trust, network, compute, and source policy.
3. Start with a narrow host contract. The MVP pushes one selected `ArrayBuffer` to one read-only iframe instead of exposing a general filesystem RPC.
4. Use longest-suffix matching before priority. This prevents `.nii` handlers from incorrectly beating `.nii.gz` handlers.
5. Built-in plugins should use the same bundle and registry path as external plugins. This exercises the real install path and avoids a second privileged implementation.
6. CSP and iframe sandboxing are complementary. The sandbox separates the document from the host origin; CSP blocks network and unexpected resources.
7. Browser-only parsing is appropriate for the first small, read-only preview. Heavy scientific dependencies and arbitrary Python remain outside the plugin bundle and require a later controlled Preview Worker.
8. Stable ecosystem APIs must live outside the host implementation. Shared manifest/RPC types now come from `@brainpilot/plugin-sdk`; the backend and web host no longer define competing protocol shapes.
9. Backward compatibility is explicit: v0 fields are normalized at installation, the legacy UI route remains, and the host understands the original handshake while new plugins use Preview RPC v1.
10. Discovery needs first-class information architecture. A marketplace hidden inside Settings is technically reachable but does not behave like a product surface; navigation belongs beside other workspace destinations, while global plugin policy can remain in Settings.
11. Separate discovery from management. The market owns browsing, details, and download; Settings reflects only local installed state. Duplicating the full catalogue in Settings creates two competing marketplaces and obscures what has actually been downloaded.
12. Keep distribution-source semantics behind release metadata. Today `builtin:<source>@<version>` resolves to repository-owned official artifacts; a later server can provide HTTPS artifacts with the same manifest, hash, release, update, and rollback flow.
13. Persist the active manifest as well as the active version. Contribution discovery stays simple and backward-compatible, while rollback reconstructs the previous manifest from its immutable installed directory.

## Known limits

- Preview files are currently read into memory in full and capped by the existing 50 MiB preview limit.
- Only NIfTI-1 scalar datatypes used by the viewer are supported; orientation transforms, overlays, time navigation, NIfTI-2, CIFTI, and complex/RGB datatypes are not.
- Companion-file and dataset matching are not implemented. BrainVision, EEGLAB, DICOM series, BIDS, and directory-based formats need a dataset contract.
- Static multi-asset preview plugins have a dedicated Preview RPC host; the other implemented contribution types use skill materialization or the generic static application host.
- Knowledge, literature, panel, and workflow examples currently use a generic static application host. They do not yet index agent knowledge, inject citations into chat, occupy first-class workspace panel slots, or execute agent workflow steps.
- Hosted multi-tenant installs still need per-user versus administrator-global registry scoping.
- Container/Python preview workers, panels, workflows, updates, signatures, publisher identity, revocation, and rollback are future work.

## Verification

- Plugin SDK: 3 contract/compatibility tests passed.
- Backend: 14 test files, 192 tests passed, including official `0.1.0 → 0.2.0` update and rollback with enabled-state preservation.
- Web: 54 test files, 406 tests passed, including marketplace category/search and sidebar placement coverage.
- CLI: 8 test files, 106 tests passed; create/validate/pack also passed a real temporary-project smoke test.
- TypeScript project builds and package dry-runs include both the SDK and built-in NIfTI plugin assets.

## Next recommended slice

Replace whole-file transfer with short-lived file handles and range reads, then define `PreviewRequest` / `PreviewResult` plus companion-file discovery. After that, add a BrainPilot-owned preview worker for EEG/NWB/SNIRF/OME-TIFF rather than allowing marketplace bundles to execute arbitrary Python.
