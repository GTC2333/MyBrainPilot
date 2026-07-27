# BrainPilot Versioning

BrainPilot uses one lockstep SemVer for every package in this monorepo. The root `package.json` is the single source of truth, and `npm run version:sync` aligns all Workspace package versions and internal dependency ranges.

```text
BrainPilot, Web, Backend, Runtime, CLI, Protocol, Plugin SDK = 0.1.1
```

Release tags use `v<version>`. `npm run version:check` must pass in CI before publishing.

Plugins have independent SemVer versions and declare one compatible BrainPilot range:

```json
{
  "version": "1.2.0",
  "apiVersion": "1",
  "engines": {
    "brainpilot": ">=0.1.1 <0.2.0"
  }
}
```

`apiVersion` and persistent `schemaVersion` values remain separate compatibility identifiers. They do not follow the product version automatically.
