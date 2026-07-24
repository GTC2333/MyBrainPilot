# @brainpilot/plugin-sdk

Stable manifest and Preview RPC v1 types for BrainPilot plugins. New previewers declare `contributes.previewers[].match` and communicate with the host using the exported `PreviewHostToPluginMessage` / `PreviewPluginToHostMessage` unions.

Node helpers under `@brainpilot/plugin-sdk/node` validate, scaffold, and pack JSON plugin bundles.
