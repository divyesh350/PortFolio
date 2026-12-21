export interface Artifact {
  id: string;
  title: string;
  kind: string;
  sourceType: string;
  summary: string | null;
  contentText?: string | null;
  isPinnedApp: boolean;
  isArchived: boolean;
  createdAt: string;
}
export function downloadArtifact(artifact: Artifact) {
  const content = artifact.contentText;
  if (!content) return;
  const extension =
    artifact.kind === "json"
      ? "json"
      : artifact.kind === "markdown"
        ? "md"
        : "txt";
  const url = URL.createObjectURL(
    new Blob([content], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${artifact.title.replace(/[^a-z0-9 -]/gi, "_")}.${extension}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
