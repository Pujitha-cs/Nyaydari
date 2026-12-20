export type FileSelectionState = {
  id: string;
  documentType: string;
  uploadStatus: "uploading" | "uploaded" | "error";
  processingStatus: "processing" | "processed" | "unreadable" | "error";
};

export function appendFileSelections<T>(
  current: readonly T[],
  additions: readonly T[],
): T[] {
  return [...current, ...additions];
}

export function removeFileSelection<T extends { id: string }>(
  current: readonly T[],
  id: string,
): T[] {
  return current.filter((item) => item.id !== id);
}

export function applyFileSelectionResult<T extends FileSelectionState>(
  current: readonly T[],
  result: T,
  replaceExisting: boolean,
): T[] {
  const updated = current.map((item) => (item.id === result.id ? result : item));
  const replacementSucceeded =
    replaceExisting &&
    result.uploadStatus === "uploaded" &&
    result.processingStatus === "processed";

  if (!replacementSucceeded) return updated;

  return updated.filter(
    (item) =>
      item.id === result.id ||
      item.documentType !== result.documentType ||
      item.uploadStatus !== "uploaded",
  );
}
