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
    const timeout = window.setTimeout(() => {
      if (!delivered && !cancelled) setError("Plugin did not become ready in time.");
    }, 10_000);
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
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
      const usesWorker = previewer.previewer.id === "worker-neuro";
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
      const brainVisionPaths = (() => {
        const found = /^(.*)\.(vhdr|eeg|vmrk)$/i.exec(path);
        return found ? [".vhdr", ".eeg", ".vmrk"].map((suffix) => `${found[1]}${suffix}`) : [];
      })();
      const companionPaths = brainVisionPaths.filter((candidate) => candidate !== path);
      void Promise.all([api.sandbox.readRawFile(sandboxId, path), ...companionPaths.map(async (candidate) => ({ candidate, blob: await api.sandbox.readRawFile(sandboxId, candidate).catch(() => null) }))])
        .then(async ([primary, ...siblings]) => ({
          blob: primary as Blob,
          buffer: await (primary as Blob).arrayBuffer(),
          companions: await Promise.all((siblings as Array<{ candidate: string; blob: Blob | null }>).filter((item) => item.blob !== null).map(async ({ candidate, blob }) => ({
            name: candidate.split("/").pop()!, size: blob!.size, buffer: await blob!.arrayBuffer(),
          }))),
        }))
        .then(async ({ blob, buffer, companions }) => {
        if (cancelled) return;
        const message: PreviewHostToPluginMessage = { type: "preview/open", rpcVersion: PREVIEW_RPC_VERSION, token: tokenRef.current, requestId: crypto.randomUUID(), file: { name, size: buffer.byteLength, mime: blob.type || undefined }, buffer, ...(companions.length ? { companions } : {}) };
        iframeRef.current?.contentWindow?.postMessage(isV1Ready ? message : { type: "brainpilot-preview-file", token: tokenRef.current, name, buffer }, "*", [buffer, ...companions.map((companion) => companion.buffer)]);
        if (isLegacyReady) setStatus("");
      }).catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    };
    window.addEventListener("message", onMessage);
    return () => { cancelled = true; window.clearTimeout(timeout); window.removeEventListener("message", onMessage); };
  }, [sandboxId, path, name, previewer.pluginId]);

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
