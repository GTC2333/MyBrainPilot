import { useEffect, useRef, useState } from "react";
import { api } from "../../utils/api";
import type { EnabledPreviewer } from "./previewerRegistry";
import { PREVIEW_RPC_VERSION, isPreviewPluginMessage, type PreviewHostToPluginMessage } from "@brainpilot/plugin-sdk";
import { emitFileContext, type FileContextFocus } from "../../contexts/fileContext";

export function PluginPreviewHost({ previewer, sandboxId, path, name }: {
  previewer: EnabledPreviewer;
  sandboxId: string;
  path: string;
  name: string;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const tokenRef = useRef(crypto.randomUUID());
  const [status, setStatus] = useState("Loading plugin…");
  const [error, setError] = useState<string | null>(null);
  const [height, setHeight] = useState(440);

  useEffect(() => {
    let cancelled = false;
    let delivered = false;
    const fileHandles = new Map<string, string>([["primary", path]]);
    const timeout = window.setTimeout(() => {
      if (!delivered && !cancelled) setError("Plugin did not become ready in time.");
    }, 10_000);
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (isPreviewPluginMessage(event.data) && event.data.type === "preview/read-range" && event.data.token === tokenRef.current) {
        const sourcePath = fileHandles.get(event.data.handle);
        if (!sourcePath) {
          iframeRef.current?.contentWindow?.postMessage({ type: "preview/error", rpcVersion: PREVIEW_RPC_VERSION, token: tokenRef.current, requestId: event.data.requestId, message: "Unknown preview file handle." }, "*");
          return;
        }
        const length = Math.min(event.data.length, 8 * 1024 * 1024);
        void api.sandbox.readRawFileRange(sandboxId, sourcePath, event.data.offset, length).then(async ({ blob, offset, totalSize }) => {
          if (cancelled) return;
          const buffer = await blob.arrayBuffer();
          iframeRef.current?.contentWindow?.postMessage({ type: "preview/range-result", rpcVersion: PREVIEW_RPC_VERSION, token: tokenRef.current, requestId: event.data.requestId, handle: event.data.handle, offset, totalSize, buffer }, "*", [buffer]);
        }).catch((cause) => {
          if (!cancelled) iframeRef.current?.contentWindow?.postMessage({ type: "preview/error", rpcVersion: PREVIEW_RPC_VERSION, token: tokenRef.current, requestId: event.data.requestId, message: cause instanceof Error ? cause.message : String(cause) }, "*");
        });
        return;
      }
      if (event.data?.type === "file-context/focus" && event.data?.token === tokenRef.current) {
        const focus = event.data.focus as FileContextFocus | undefined;
        if (focus && ["time-window", "frame", "position"].includes(focus.kind)) {
          emitFileContext({ path, name, size: 0, focus });
        }
      }
      if (isPreviewPluginMessage(event.data) && event.data.token === tokenRef.current) {
        if (event.data.type === "preview/error") setError(event.data.message);
        if (event.data.type === "preview/rendered") setStatus("");
        if (event.data.type === "preview/resize") setHeight(Math.max(240, Math.min(2000, event.data.height)));
      }
      const isV1Ready = isPreviewPluginMessage(event.data) && event.data.type === "preview/ready" && event.data.token === tokenRef.current;
      const isLegacyReady = event.data?.type === "brainpilot-preview-ready" && event.data?.token === tokenRef.current;
      if ((!isV1Ready && !isLegacyReady) || delivered) return;
      delivered = true;
      setStatus("Reading file…");
      const usesWorker = previewer.previewer.delivery === "derived" || previewer.previewer.id === "worker-neuro";
      if (usesWorker) {
        setStatus("Deriving bounded preview…");
        void api.sandbox.neuroPreview(sandboxId, path).then((derived) => {
          if (cancelled) return;
          const message: PreviewHostToPluginMessage = {
            type: "preview/open", rpcVersion: PREVIEW_RPC_VERSION, token: tokenRef.current,
            requestId: crypto.randomUUID(), file: { name, size: 0 }, buffer: new ArrayBuffer(0), derived,
          };
          iframeRef.current?.contentWindow?.postMessage(message, "*", [message.buffer]);
        }).catch((cause) => { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); });
        return;
      }
      const datasetPaths = (() => {
        const dataset = previewer.previewer.match?.dataset;
        if (dataset && typeof dataset !== "string" && dataset.kind === "stem-siblings") {
          const matched = dataset.companions.find((suffix) => path.toLowerCase().endsWith(suffix.toLowerCase()));
          if (matched) {
            const stem = path.slice(0, -matched.length);
            return dataset.companions.map((suffix) => `${stem}${suffix}`);
          }
        }
        const legacy = /^(.*)\.(vhdr|eeg|vmrk)$/i.exec(path);
        return legacy ? [".vhdr", ".eeg", ".vmrk"].map((suffix) => `${legacy[1]}${suffix}`) : [];
      })();
      const companionPaths = datasetPaths.filter((candidate) => candidate !== path);
      companionPaths.forEach((candidate, index) => fileHandles.set(`companion:${index}`, candidate));
      const dataset = datasetPaths.length ? { kind: typeof previewer.previewer.match?.dataset === "object" ? previewer.previewer.match.dataset.kind : "stem-siblings", primaryHandle: "primary", members: [
        { name, size: 0, handle: "primary" },
        ...companionPaths.map((candidate, index) => ({ name: candidate.split("/").pop()!, size: 0, handle: `companion:${index}` })),
      ] } : undefined;
      if (previewer.previewer.delivery === "range") {
        const candidates = [{ path, handle: "primary", name }, ...companionPaths.map((candidate, index) => ({ path: candidate, handle: `companion:${index}`, name: candidate.split("/").pop()! }))];
        void Promise.all(candidates.map(async (candidate, index) => ({ candidate, info: await api.sandbox.readRawFileRange(sandboxId, candidate.path, 0, 1).catch((error) => index === 0 ? Promise.reject(error) : null) })))
          .then((resolved) => {
            if (cancelled) return;
            const rule = typeof previewer.previewer.match?.dataset === "object" ? previewer.previewer.match.dataset : undefined;
            const missingRequired = (rule?.required ?? []).find((suffix) => resolved.some(({ candidate, info }) => candidate.path.toLowerCase().endsWith(suffix.toLowerCase()) && info === null));
            if (missingRequired) throw new Error(`Required dataset member is missing: ${missingRequired}`);
            const members = resolved.filter((item) => item.info !== null).map(({ candidate, info }) => ({ name: candidate.name, size: info!.totalSize, handle: candidate.handle }));
            for (const { candidate, info } of resolved) if (info === null) fileHandles.delete(candidate.handle);
            const buffer = new ArrayBuffer(0);
            const message: PreviewHostToPluginMessage = { type: "preview/open", rpcVersion: PREVIEW_RPC_VERSION, token: tokenRef.current, requestId: crypto.randomUUID(), file: { name, size: members[0]?.size ?? 0, handle: "primary" }, buffer, ...(dataset ? { dataset: { ...dataset, members } } : {}) };
            iframeRef.current?.contentWindow?.postMessage(message, "*", [buffer]);
          }).catch((cause) => { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); });
        return;
      }
      void Promise.all([api.sandbox.readRawFile(sandboxId, path), ...companionPaths.map(async (candidate) => ({ candidate, blob: await api.sandbox.readRawFile(sandboxId, candidate).catch(() => null) }))])
        .then(async ([primary, ...siblings]) => {
          const siblingFiles = siblings as Array<{ candidate: string; blob: Blob | null }>;
          const rule = typeof previewer.previewer.match?.dataset === "object" ? previewer.previewer.match.dataset : undefined;
          const missingRequired = (rule?.required ?? []).find((suffix) => siblingFiles.some(({ candidate, blob }) => candidate.toLowerCase().endsWith(suffix.toLowerCase()) && blob === null));
          if (missingRequired) throw new Error(`Required dataset member is missing: ${missingRequired}`);
          const companions = await Promise.all(siblingFiles.filter((item) => item.blob !== null).map(async ({ candidate, blob }) => ({
            name: candidate.split("/").pop()!, size: blob!.size, handle: `companion:${companionPaths.indexOf(candidate)}`, buffer: await blob!.arrayBuffer(),
          })));
          const primaryBlob = primary as Blob;
          return {
            blob: primaryBlob,
            buffer: await primaryBlob.arrayBuffer(),
            companions,
            resolvedDataset: dataset ? { ...dataset, members: [{ name, size: primaryBlob.size, handle: "primary" }, ...companions.map(({ name: companionName, size, handle }) => ({ name: companionName, size, handle }))] } : undefined,
          };
        })
        .then(async ({ blob, buffer, companions, resolvedDataset }) => {
        if (cancelled) return;
        const message: PreviewHostToPluginMessage = { type: "preview/open", rpcVersion: PREVIEW_RPC_VERSION, token: tokenRef.current, requestId: crypto.randomUUID(), file: { name, size: buffer.byteLength, mime: blob.type || undefined, handle: "primary" }, buffer, ...(companions.length ? { companions } : {}), ...(resolvedDataset ? { dataset: resolvedDataset } : {}) };
        iframeRef.current?.contentWindow?.postMessage(isV1Ready ? message : { type: "brainpilot-preview-file", token: tokenRef.current, name, buffer }, "*", [buffer, ...companions.map((companion) => companion.buffer)]);
        if (isLegacyReady) setStatus("");
      }).catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    };
    window.addEventListener("message", onMessage);
    return () => { cancelled = true; window.clearTimeout(timeout); window.removeEventListener("message", onMessage); };
  }, [sandboxId, path, name, previewer.pluginId, previewer.previewer.delivery]);

  const entry = previewer.previewer.entry;
  const src = `${entry ? api.plugins.previewAssetUrl(previewer.pluginId, previewer.pluginVersion, entry) : api.plugins.previewUiUrl(previewer.pluginId, previewer.pluginVersion)}#${encodeURIComponent(tokenRef.current)}`;
  const initialize = () => {
    const message: PreviewHostToPluginMessage = { type: "preview/initialize", rpcVersion: PREVIEW_RPC_VERSION, token: tokenRef.current, theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light" };
    iframeRef.current?.contentWindow?.postMessage(message, "*");
  };
  return <div className="plugin-preview-host">
    {error ? <p className="file-preview__notice">{error}</p> : null}
    {!error && status ? <p className="file-preview__notice">{status}</p> : null}
    <iframe ref={iframeRef} sandbox="allow-scripts" src={src} onLoad={initialize} style={{ minHeight: height }} title={`${previewer.displayName}: ${name}`} />
  </div>;
}
