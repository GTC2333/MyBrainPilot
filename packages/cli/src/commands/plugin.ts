import { resolve } from "node:path";
import { createPreviewerPlugin, packPlugin, readPluginManifest } from "@brainpilot/plugin-sdk/node";

export async function pluginCreate(options: { dir: string; id: string }, log: (message: string) => void = console.log): Promise<void> {
  const root = resolve(options.dir);
  await createPreviewerPlugin(root, options.id);
  log(`Created previewer plugin at ${root}`);
}

export async function pluginValidate(options: { dir: string }, log: (message: string) => void = console.log): Promise<void> {
  const manifest = await readPluginManifest(resolve(options.dir));
  log(`Valid ${manifest.id}@${manifest.version} (Plugin API ${manifest.apiVersion})`);
}

export async function pluginPack(options: { dir: string; output?: string }, log: (message: string) => void = console.log): Promise<void> {
  const result = await packPlugin(resolve(options.dir), options.output ? resolve(options.output) : undefined);
  log(`Packed ${result.output}`);
  log(`sha256 ${result.sha256}`);
}
