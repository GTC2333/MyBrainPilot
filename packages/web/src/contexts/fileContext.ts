/** A durable, non-copying reference from a file preview into a chat turn. */
export type FileContextFocus = {
  kind: "time-window" | "frame" | "position";
  startSeconds?: number;
  endSeconds?: number;
  channels?: string[];
  frame?: number;
  x?: number;
  y?: number;
};

export type FileContextRef = { path: string; name: string; size: number; focus?: FileContextFocus };
export const FILE_CONTEXT_EVENT = "brainpilot:file-context";

export function emitFileContext(detail: FileContextRef): void {
  window.dispatchEvent(new CustomEvent<FileContextRef>(FILE_CONTEXT_EVENT, { detail }));
}

export function fileContextPrompt(refs: FileContextRef[]): string {
  return refs.map((ref) => {
    const focus = ref.focus ? `\n<focus>${JSON.stringify(ref.focus)}</focus>` : "";
    return `<file_context path="${ref.path}" name="${ref.name}" size_bytes="${ref.size}">${focus}\n</file_context>`;
  }).join("\n");
}
