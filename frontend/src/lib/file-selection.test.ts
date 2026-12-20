import assert from "node:assert/strict";
import test from "node:test";
import {
  appendFileSelections,
  applyFileSelectionResult,
  removeFileSelection,
  type FileSelectionState,
} from "./file-selection.ts";
import { calculateDocumentReadiness } from "./document-readiness.ts";

function selection(
  id: string,
  uploadStatus: FileSelectionState["uploadStatus"],
  processingStatus: FileSelectionState["processingStatus"],
  documentType = "Rental or lease agreement",
): FileSelectionState & {
  name: string;
  verificationStatus: "matched" | "mismatch";
} {
  return {
    id,
    documentType,
    uploadStatus,
    processingStatus,
    name: `${id}.pdf`,
    verificationStatus: id === "matching" ? "matched" : "mismatch",
  };
}

test("replaces the uploaded file for a document type after successful processing", () => {
  const original = selection("original", "uploaded", "processed");
  const replacement = selection("replacement", "uploaded", "processed");

  const updated = applyFileSelectionResult(
    [
      original,
      selection("other-type", "uploaded", "processed", "Other document"),
      replacement,
    ],
    replacement,
    true,
  );

  assert.deepEqual(updated.map(({ id }) => id), ["other-type", "replacement"]);
  assert.deepEqual(
    updated.filter(({ documentType }) => documentType === replacement.documentType),
    [replacement],
  );
});

test("keeps the original uploaded file when replacement processing fails", () => {
  const original = selection("original", "uploaded", "processed");
  const failedReplacement = selection("replacement", "error", "error");

  const updated = applyFileSelectionResult(
    [original, failedReplacement],
    failedReplacement,
    true,
  );

  assert.deepEqual(updated, [original, failedReplacement]);
});

test("keeps the original uploaded file when replacement text is unreadable", () => {
  const original = selection("original", "uploaded", "processed");
  const unreadableReplacement = selection("replacement", "uploaded", "unreadable");

  const updated = applyFileSelectionResult(
    [original, unreadableReplacement],
    unreadableReplacement,
    true,
  );

  assert.deepEqual(updated, [original, unreadableReplacement]);
});

test("adding another file retains the existing file", () => {
  const original = selection("original", "uploaded", "processed");
  const additional = selection("additional", "uploaded", "processed");

  assert.deepEqual(appendFileSelections([original], [additional]), [
    original,
    additional,
  ]);
});

test("removes only the selected file and updates active documents and readiness", () => {
  const matchingFile = selection("matching", "uploaded", "processed");
  const otherFile = selection("other", "uploaded", "processed");

  const updated = removeFileSelection([matchingFile, otherFile], matchingFile.id);
  const activeFiles = updated.filter((file) => file.uploadStatus === "uploaded");
  const readiness = calculateDocumentReadiness(
    ["Rental or lease agreement"],
    activeFiles.map((file) => ({
      documentType: file.documentType,
      name: file.name,
      uploadStatus: "received" as const,
      verificationStatus: file.verificationStatus,
    })),
  );

  assert.deepEqual(updated, [otherFile]);
  assert.deepEqual(activeFiles.map(({ id }) => id), ["other"]);
  assert.equal(readiness.percentage, 0);
  assert.deepEqual(readiness.documents.mismatch, [
    "Rental or lease agreement (other.pdf)",
  ]);
});
