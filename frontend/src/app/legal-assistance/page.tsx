"use client";

import { ChangeEvent, FormEvent, useRef, useState } from "react";
import { calculateDocumentReadiness } from "@/lib/document-readiness";
import type { VerificationStatus } from "@/lib/document-verification";
import {
  appendFileSelections,
  applyFileSelectionResult,
  removeFileSelection,
} from "@/lib/file-selection";

const workflowSteps = [
  { id: "issue", label: "Describe your problem" },
  { id: "documents", label: "Review identified issue" },
  { id: "upload", label: "Upload documents" },
  { id: "summary", label: "Review your summary" },
] as const;

const acceptedMimeTypes: Record<string, readonly string[]> = {
  ".pdf": ["application/pdf"],
  ".jpg": ["image/jpeg", "image/pjpeg"],
  ".jpeg": ["image/jpeg", "image/pjpeg"],
  ".png": ["image/png"],
};
const maxFileSize = 10 * 1024 * 1024;
const maxExtractedTextPreviewLength = 1200;

type WorkflowStage = "issue" | "documents" | "upload" | "assessment" | "summary" | "legalAid";
type LLMStatus =
  | "generated"
  | "not_configured"
  | "unavailable"
  | "invalid_response"
  | "not_used";
type LegalProvision = {
  documentId: string;
  title: string;
  citation: string;
  section: string;
  sourceUrl: string;
  jurisdiction: string;
  text: string;
  explanation: string;
};
type DocumentInformation = {
  name: string;
  documentType: string | null;
  extractionStatus: "success" | "partial" | "failed";
  verificationStatus: VerificationStatus | null;
  textLength: number;
  warning: string | null;
};
type IssueAnalysis = {
  success: boolean;
  demo: boolean;
  originalIssue: string | null;
  jurisdiction: string | null;
  category: string | null;
  identifiedIssue: string | null;
  explanation: string;
  caseSummary: string;
  legalRelevance: string;
  legalProvisions: LegalProvision[];
  documentInformation: DocumentInformation[];
  missingInformation: string[];
  requiredDocuments: string[];
  nextSteps: string[];
  limitations: string[];
  llmStatus: LLMStatus;
  llmMessage: string | null;
  disclaimer: string;
  error: string | null;
};

type Evidence = {
  readiness: number | null;
  documents: {
    name: string;
    documentType: string;
    relevance: "relevant" | "partially_relevant" | "not_relevant" | "cannot_assess";
    strength: number;
    reasons: string[];
  }[];
};

type FileSelection = {
  id: string;
  fingerprint: string;
  file: File;
  name: string;
  size: number;
  documentType: string;
  uploadStatus: "uploading" | "uploaded" | "error";
  processingStatus: "processing" | "processed" | "unreadable" | "error";
  extractionMethod: "pdf_text" | "ocr" | null;
  extractionStatus: "success" | "partial" | "failed";
  warning: string | null;
  textLength: number;
  extractedTextLength: number;
  extractedTextPreview: string;
  extractedText: string;
  verificationStatus: VerificationStatus | null;
  verificationExplanation: string;
  message: string;
};

type ProcessDocumentResult = {
  name: string;
  documentType: string | null;
  uploadStatus: "received" | "rejected";
  status: "processed" | "unreadable" | "error";
  extractionMethod: "pdf_text" | "ocr" | null;
  extractionStatus: "success" | "partial" | "failed";
  extractedText: string | null;
  warning: string | null;
  textLength: number;
  extractedTextLength: number;
  extractedTextTruncated: boolean;
  verificationStatus: VerificationStatus;
  verificationExplanation: string;
  error: string | null;
};

type ProcessDocumentsResponse = {
  success: boolean;
  initialImplementation: true;
  files: ProcessDocumentResult[];
  error: string | null;
};

const categoryLabels: Record<string, string> = {
  rental_property: "Rental and Property",
  employment: "Employment",
  consumer: "Consumer Rights",
};

const documentReasons: Record<string, string> = {
  "Employment agreement or offer letter": "May help confirm the role and agreed employment terms.",
  "Recent payslips or wage records": "May help you organize the wages paid and any amount in question.",
  "Work-related notices or communications": "May provide a record of conversations about the issue.",
  "Records of hours worked or attendance": "May help compare the time worked with wage records.",
  "Rental or lease agreement": "May help clarify the rental terms and responsibilities discussed.",
  "Rent and security-deposit payment records": "May help track rent and deposit amounts and payment dates.",
  "Written communications with the landlord or property manager": "May provide a record of requests and responses.",
  "Repair requests, notices, or property-condition records": "May help document reported repairs or the property's condition.",
  "Receipt, invoice, or order confirmation": "May help identify the purchase or service and the amount paid.",
  "Warranty or service terms": "May help you refer to the product or service information provided.",
  "Written communications with the seller or service provider": "May provide a record of your request and the provider's response.",
  "Photos or records documenting the product or service issue": "May help you keep a record of the issue described.",
};

function getCategoryLabel(category: string | null | undefined) {
  return category
    ? categoryLabels[category] ?? "Other"
    : "Not identified";
}

function getVerificationLabel(status: VerificationStatus) {
  const labels: Record<VerificationStatus, string> = {
    matched: "Appears to match",
    needs_review: "Needs your review",
    mismatch: "May be a different document",
    unreadable: "Could not be checked",
  };
  return labels[status];
}

function isProcessDocumentsResponse(value: unknown): value is ProcessDocumentsResponse {
  if (typeof value !== "object" || value === null) return false;
  const response = value as Record<string, unknown>;
  return (
    typeof response.success === "boolean" &&
    response.initialImplementation === true &&
    Array.isArray(response.files) &&
    response.files.every((item) => {
      if (typeof item !== "object" || item === null) return false;
      const file = item as Record<string, unknown>;
      return (
        typeof file.name === "string" &&
        (typeof file.documentType === "string" || file.documentType === null) &&
        (file.uploadStatus === "received" || file.uploadStatus === "rejected") &&
        (file.status === "processed" || file.status === "unreadable" || file.status === "error") &&
        (file.extractionMethod === "pdf_text" ||
          file.extractionMethod === "ocr" ||
          file.extractionMethod === null) &&
        (file.extractionStatus === "success" ||
          file.extractionStatus === "partial" ||
          file.extractionStatus === "failed") &&
        (typeof file.extractedText === "string" || file.extractedText === null) &&
        (typeof file.warning === "string" || file.warning === null) &&
        typeof file.textLength === "number" &&
        typeof file.extractedTextLength === "number" &&
        (file.verificationStatus === "matched" ||
          file.verificationStatus === "needs_review" ||
          file.verificationStatus === "mismatch" ||
          file.verificationStatus === "unreadable") &&
        typeof file.verificationExplanation === "string" &&
        (typeof file.error === "string" || file.error === null)
      );
    }) &&
    (typeof response.error === "string" || response.error === null)
  );
}

function isIssueAnalysis(value: unknown): value is IssueAnalysis {
  if (typeof value !== "object" || value === null) return false;
  const response = value as Record<string, unknown>;
  return (
    typeof response.success === "boolean" &&
    typeof response.demo === "boolean" &&
    (typeof response.originalIssue === "string" || response.originalIssue === null) &&
    (typeof response.jurisdiction === "string" || response.jurisdiction === null) &&
    (typeof response.category === "string" || response.category === null) &&
    (typeof response.identifiedIssue === "string" || response.identifiedIssue === null) &&
    typeof response.explanation === "string" &&
    typeof response.caseSummary === "string" &&
    typeof response.legalRelevance === "string" &&
    Array.isArray(response.legalProvisions) &&
    response.legalProvisions.every((item) => {
      if (typeof item !== "object" || item === null) return false;
      const provision = item as Record<string, unknown>;
      return (
        typeof provision.documentId === "string" &&
        typeof provision.title === "string" &&
        typeof provision.citation === "string" &&
        typeof provision.section === "string" &&
        typeof provision.sourceUrl === "string" &&
        typeof provision.jurisdiction === "string" &&
        typeof provision.text === "string" &&
        typeof provision.explanation === "string"
      );
    }) &&
    Array.isArray(response.documentInformation) &&
    response.documentInformation.every((item) => {
      if (typeof item !== "object" || item === null) return false;
      const document = item as Record<string, unknown>;
      return (
        typeof document.name === "string" &&
        (typeof document.documentType === "string" ||
          document.documentType === null) &&
        (document.extractionStatus === "success" ||
          document.extractionStatus === "partial" ||
          document.extractionStatus === "failed") &&
        (document.verificationStatus === "matched" ||
          document.verificationStatus === "needs_review" ||
          document.verificationStatus === "mismatch" ||
          document.verificationStatus === "unreadable" ||
          document.verificationStatus === null) &&
        typeof document.textLength === "number" &&
        (typeof document.warning === "string" || document.warning === null)
      );
    }) &&
    Array.isArray(response.missingInformation) &&
    response.missingInformation.every((item) => typeof item === "string") &&
    Array.isArray(response.requiredDocuments) &&
    response.requiredDocuments.every((document) => typeof document === "string") &&
    Array.isArray(response.nextSteps) &&
    response.nextSteps.every((step) => typeof step === "string") &&
    Array.isArray(response.limitations) &&
    response.limitations.every((item) => typeof item === "string") &&
    (response.llmStatus === "generated" ||
      response.llmStatus === "not_configured" ||
      response.llmStatus === "unavailable" ||
      response.llmStatus === "invalid_response" ||
      response.llmStatus === "not_used") &&
    (typeof response.llmMessage === "string" || response.llmMessage === null) &&
    typeof response.disclaimer === "string" &&
    (typeof response.error === "string" || response.error === null)
  );
}

function getFileIssue(file: File) {
  const extension = `.${file.name.split(".").pop()?.toLowerCase() ?? ""}`;
  const expectedMimeTypes = acceptedMimeTypes[extension];

  if (!expectedMimeTypes) {
    return "Unsupported type. Choose a PDF, JPG, JPEG, or PNG file.";
  }
  if (file.type && !expectedMimeTypes.includes(file.type)) {
    return "The file type does not match its PDF or image extension.";
  }
  if (file.size === 0) {
    return "This file is empty.";
  }
  if (file.size > maxFileSize) {
    return "File exceeds the 10 MB size limit.";
  }
  return "";
}

export default function LegalAssistancePage() {
  const [problem, setProblem] = useState("");
  const [submittedProblem, setSubmittedProblem] = useState("");
  const [issueAnalysis, setIssueAnalysis] = useState<IssueAnalysis | null>(null);
  const [jurisdiction, setJurisdiction] = useState("India");
  const [state, setState] = useState("");
  const [submittedJurisdiction, setSubmittedJurisdiction] = useState("");
  const [submittedState, setSubmittedState] = useState("");
  const [error, setError] = useState("");
  const [isSubmittingIssue, setIsSubmittingIssue] = useState(false);
  const [stage, setStage] = useState<WorkflowStage>("issue");
  const [hasSubmittedIssue, setHasSubmittedIssue] = useState(false);
  const [availableDocuments, setAvailableDocuments] = useState<string[]>([]);
  const [files, setFiles] = useState<FileSelection[]>([]);
  const [uploadError, setUploadError] = useState("");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [hasAnalyzedDocuments, setHasAnalyzedDocuments] = useState(false);
  const [evidence, setEvidence] = useState<(Evidence & { key: string }) | null>(null);
  const [aidState, setAidState] = useState("");
  const workflowGeneration = useRef(0);

  const handleAnalyzeIssue = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmittingIssue) return;
    if (!problem.trim()) {
      setError("Please describe your legal problem before continuing.");
      return;
    }

    workflowGeneration.current += 1;
    setError("");
    setIssueAnalysis(null);
    setHasSubmittedIssue(false);
    setSubmittedProblem("");
    setSubmittedJurisdiction("");
    setSubmittedState("");
    setAvailableDocuments([]);
    setFiles([]);
    setUploadError("");
    setIsAnalyzing(false);
    setHasAnalyzedDocuments(false);
    setAidState("");
    setStage("issue");
    setIsSubmittingIssue(true);

    const issue = problem.trim();
    const selectedJurisdiction = [state.trim(), jurisdiction]
      .filter(Boolean)
      .join(", ");

    try {
      const response = await fetch("/api/analyze-issue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          issue,
          ...(selectedJurisdiction ? { jurisdiction: selectedJurisdiction } : {}),
        }),
      });

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        setError("The analysis service returned an unreadable response. Please try again.");
        return;
      }

      if (!isIssueAnalysis(payload)) {
        setError("The analysis service returned an unexpected response. Please try again.");
        return;
      }
      if (!response.ok || !payload.success) {
        setError(payload.error || "We could not analyze this issue. Please review it and try again.");
        return;
      }
      if (!payload.originalIssue) {
        setError("The analysis service did not return the submitted issue. Please try again.");
        return;
      }
      if (!payload.category) {
        setError(
          payload.explanation ||
            "We could not confidently categorize this issue. Please add details about what happened and try again.",
        );
        return;
      }

      setIssueAnalysis(payload);
      setSubmittedProblem(payload.originalIssue);
      setSubmittedJurisdiction(payload.jurisdiction ?? "");
      setSubmittedState(state.trim());
      setAvailableDocuments([]);
      setHasSubmittedIssue(true);
      setStage("documents");
    } catch {
      setError("We could not reach the analysis service. Check your connection and try again.");
    } finally {
      setIsSubmittingIssue(false);
    }
  };

  const toggleDocument = (document: string) => {
    setAvailableDocuments((current) =>
      current.includes(document)
        ? current.filter((item) => item !== document)
        : [...current, document],
    );
  };

  const handleFiles = async (
    documentType: string,
    event: ChangeEvent<HTMLInputElement>,
    replaceExisting = false,
  ) => {
    const generation = workflowGeneration.current;
    const selectedFiles = Array.from(event.target.files ?? []);
    const additions = selectedFiles.map((file) => {
      const message = getFileIssue(file);
      return {
        id: `${file.name}-${file.size}-${file.lastModified}-${documentType}`,
        fingerprint: `${file.name}-${file.size}-${file.lastModified}`,
        file,
        name: file.name,
        size: file.size,
        documentType,
        uploadStatus: message ? ("error" as const) : ("uploading" as const),
        processingStatus: message ? ("error" as const) : ("processing" as const),
        extractionMethod: null,
        extractionStatus: "failed" as const,
        warning: null,
        textLength: 0,
        extractedTextLength: 0,
        extractedTextPreview: "",
        extractedText: "",
        verificationStatus: null,
        verificationExplanation: "",
        message: message || "Uploading for text extraction and OCR…",
      };
    });

    const existingIds = new Set(files.map((file) => file.id));
    const assignedIds = new Set(
      files
        .filter((file) => file.uploadStatus !== "error")
        .map((file) => file.fingerprint),
    );
    const uniqueAdditions = additions
      .filter((file) => !existingIds.has(file.id))
      .map((file) => {
        if (file.uploadStatus !== "error" && assignedIds.has(file.fingerprint)) {
          return {
            ...file,
            uploadStatus: "error" as const,
            processingStatus: "error" as const,
            message: "This file is already assigned to another document type. Select a different file.",
          };
        }
        if (file.uploadStatus !== "error") assignedIds.add(file.fingerprint);
        return file;
      });

    setFiles((current) => appendFileSelections(current, uniqueAdditions));
    setUploadError("");
    event.target.value = "";

    await Promise.all(
      uniqueAdditions
        .filter((file) => file.uploadStatus === "uploading")
        .map(async (selectedFile) => {
          const formData = new FormData();
          formData.append("files", selectedFile.file, selectedFile.name);
          formData.append("documentTypes", selectedFile.documentType);
          if (issueAnalysis?.category) {
            formData.append("category", issueAnalysis.category);
          }

          try {
            const response = await fetch("/api/process-documents", {
              method: "POST",
              body: formData,
            });
            let payload: unknown;
            try {
              payload = await response.json();
            } catch {
              throw new Error("The document service returned an unreadable response.");
            }
            if (!isProcessDocumentsResponse(payload) || payload.files.length !== 1) {
              throw new Error(
                isProcessDocumentsResponse(payload) && payload.error
                  ? payload.error
                  : "The document service returned an unexpected response.",
              );
            }

            if (generation !== workflowGeneration.current) return;
            const result = payload.files[0];
            const isReceived = result.uploadStatus === "received";
            const processingStatus: FileSelection["processingStatus"] =
              result.status === "processed"
                ? "processed"
                : result.status === "unreadable"
                  ? "unreadable"
                  : "error";
            const extractionLabel =
              result.extractionMethod === "ocr" ? "OCR" : "PDF text extraction";
            const message = result.error
              ?? `${extractionLabel} ${result.extractionStatus === "partial" ? "partially extracted" : "completed"} (${result.textLength.toLocaleString()} characters). The type check is preliminary and does not assess legal relevance or authenticity.`;

            const processedSelection = {
              ...selectedFile,
              uploadStatus: isReceived ? ("uploaded" as const) : ("error" as const),
              processingStatus,
              extractionMethod: result.extractionMethod,
              extractionStatus: result.extractionStatus,
              warning: result.warning,
              textLength: result.textLength,
              extractedTextLength: result.extractedTextLength,
              extractedTextPreview: result.extractedText
                ? result.extractedText.slice(0, maxExtractedTextPreviewLength)
                : "",
              extractedText: result.extractedText ?? "",
              verificationStatus: result.verificationStatus,
              verificationExplanation: result.verificationExplanation,
              message,
            };
            setFiles((current) =>
              applyFileSelectionResult(
                current,
                processedSelection,
                replaceExisting,
              ),
            );
          } catch (uploadFailure) {
            if (generation !== workflowGeneration.current) return;
            const failedSelection = {
              ...selectedFile,
              uploadStatus: "error" as const,
              processingStatus: "error" as const,
              message:
                uploadFailure instanceof Error
                  ? uploadFailure.message
                  : "The file could not be uploaded or processed. Please try again.",
            };
            setFiles((current) =>
              applyFileSelectionResult(current, failedSelection, replaceExisting),
            );
          }
        }),
    );
  };

  const handleAnalyzeDocuments = async () => {
    const missingRequirements = available.filter(
      (document) =>
        !files.some(
          (file) => file.documentType === document && file.uploadStatus === "uploaded",
        ),
    );
    if (missingRequirements.length > 0) {
      setUploadError(
        `Add a valid file for each selected document before continuing. Still missing: ${missingRequirements.join("; ")}.`,
      );
      return;
    }

    setUploadError("");
    setHasAnalyzedDocuments(false);
    setStage("assessment");
    setIsAnalyzing(true);

    const generation = workflowGeneration.current;
    const documents = files
      .filter(
        (file) =>
          file.uploadStatus === "uploaded" &&
          availableDocuments.includes(file.documentType),
      )
      .map((file) => ({
        name: file.name,
        documentType: file.documentType,
        extractionStatus: file.extractionStatus,
        verificationStatus: file.verificationStatus,
        textPreview: file.extractedTextPreview.slice(0, maxExtractedTextPreviewLength),
        textLength: file.textLength,
        warning: file.warning,
      }));

    try {
      const response = await fetch("/api/analyze-issue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          issue: submittedProblem,
          ...(issueAnalysis?.jurisdiction
            ? { jurisdiction: issueAnalysis.jurisdiction }
            : {}),
          documents,
        }),
      });

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error("The analysis service returned an unreadable response.");
      }

      if (!isIssueAnalysis(payload)) {
        throw new Error("The analysis service returned an unexpected response.");
      }
      if (!response.ok || !payload.success) {
        throw new Error(
          payload.error || "The analysis service could not update your summary.",
        );
      }

      if (generation !== workflowGeneration.current) return;
      const evidenceFiles = files.filter(
        (file) => file.uploadStatus === "uploaded" && availableDocuments.includes(file.documentType),
      );
      const evidenceResponse = await fetch("/api/assess-evidence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          complaint: submittedProblem,
          requiredDocuments: payload.requiredDocuments,
          documents: evidenceFiles.map((file) => ({
            name: file.name,
            documentType: file.documentType,
            extractionStatus: file.extractionStatus,
            verificationStatus: file.verificationStatus ?? "unreadable",
            text: file.extractedText,
          })),
        }),
      });
      if (!evidenceResponse.ok) throw new Error("Evidence assessment failed.");
      const assessed = (await evidenceResponse.json()) as Evidence;

      if (generation !== workflowGeneration.current) return;
      setEvidence({ ...assessed, key: evidenceFiles.map((file) => file.id).join("|") });
      setIssueAnalysis(payload);
      setHasAnalyzedDocuments(true);
      setStage("assessment");
    } catch (analysisFailure) {
      if (generation !== workflowGeneration.current) return;
      setUploadError(
        analysisFailure instanceof Error
          ? `We could not update the AI-assisted summary. ${analysisFailure.message} Your issue classification is still available; retry when the service is reachable.`
          : "We could not update the AI-assisted summary. Your issue classification is still available; retry when the service is reachable.",
      );
      setStage("upload");
    } finally {
      if (generation === workflowGeneration.current) {
        setIsAnalyzing(false);
      }
    }
  };

  const relevantDocuments = issueAnalysis?.requiredDocuments ?? [];
  const readiness = calculateDocumentReadiness(
    relevantDocuments,
    files
      .filter((file) => file.uploadStatus === "uploaded" && file.verificationStatus)
      .map((file) => ({
        documentType: file.documentType,
        name: file.name,
        uploadStatus: "received" as const,
        verificationStatus: file.verificationStatus as VerificationStatus,
      })),
  );
  const missingRecommendedDocuments = readiness.documents.missing;
  // Scores are shown only while they still describe the files on screen.
  const currentEvidence =
    evidence?.key ===
    files
      .filter((file) => file.uploadStatus === "uploaded" && availableDocuments.includes(file.documentType))
      .map((file) => file.id)
      .join("|")
      ? evidence
      : null;
  const documentCompleteness = currentEvidence?.readiness ?? null;
  const progressStageIndex =
    stage === "issue"
      ? 0
      : stage === "documents"
        ? 1
        : stage === "upload" || stage === "assessment"
          ? 2
          : 3;
  const available = relevantDocuments.filter((document) =>
    availableDocuments.includes(document),
  );
  const missing = relevantDocuments.filter(
    (document) => !availableDocuments.includes(document),
  );
  const completedRequirements = available.filter((document) =>
    files.some((file) => file.documentType === document && file.uploadStatus === "uploaded"),
  );
  const missingRequirements = available.filter(
    (document) => !completedRequirements.includes(document),
  );
  const getDocumentUploadStatus = (document: string) => {
    const matchingFiles = files.filter((file) => file.documentType === document);
    if (matchingFiles.some((file) => file.uploadStatus === "uploading")) {
      return "Uploading…";
    }
    if (matchingFiles.some((file) => file.processingStatus === "processed")) {
      return "Uploaded successfully · Text extracted";
    }
    if (matchingFiles.some((file) => file.processingStatus === "unreadable")) {
      return "Unreadable document";
    }
    if (matchingFiles.some((file) => file.uploadStatus === "error")) {
      return "Upload failed";
    }
    if (matchingFiles.some((file) => file.processingStatus === "error")) {
      return "Uploaded successfully · Text extraction failed";
    }
    return "Not uploaded";
  };
  const getDocumentStatusClass = (status: string) =>
    status === "Not uploaded"
      ? "document-status document-status-pending"
      : status === "Unreadable document" || status === "Upload failed" || status.includes("failed")
        ? "document-status document-status-error"
        : "document-status document-status-success";
  const jurisdictionLabel = issueAnalysis
    ? issueAnalysis.jurisdiction ?? ""
    : [submittedState, submittedJurisdiction].filter(Boolean).join(", ");
  const selectedFiles = files.filter(
    (file) => file.uploadStatus === "uploaded" && availableDocuments.includes(file.documentType),
  );
  const isUploading = files.some((file) => file.uploadStatus === "uploading");
  const retainedFiles = files.filter(
    (file) => !availableDocuments.includes(file.documentType),
  );
  return (
    <div className="page-shell legal-workflow">
      <div className="page-intro">
        <div className="eyebrow"><span /> YOUR FIRST STEP</div>
        <h1>{stage === "issue" ? "Describe Your Legal Problem" : "Your legal assistance guide"}</h1>
        <p>
          Organize what happened, keep track of relevant documents, and review
          general next steps. This demo does not provide legal advice.
        </p>
      </div>

      <nav className="workflow-progress" aria-label="Legal assistance progress">
        {workflowSteps.map((step, index) => {
          const isComplete = index < progressStageIndex;
          return (
            <div
              className={`workflow-progress-step${index === progressStageIndex ? " is-current" : ""}${isComplete ? " is-complete" : ""}`}
              key={step.id}
              aria-current={index === progressStageIndex ? "step" : undefined}
            >
              <span>{isComplete ? "✓" : `0${index + 1}`}</span>
              <span>{step.label}</span>
            </div>
          );
        })}
      </nav>

      {hasSubmittedIssue && (
        <section className="case-summary case-summary-redesigned panel" aria-labelledby="case-summary-title">
          <div className="case-summary-heading">
            <div>
              <div className="result-label">CASE SUMMARY</div>
              <h2 id="case-summary-title">Review your complaint</h2>
            </div>
            <button
              className="button button-secondary edit-issue-button"
              type="button"
              onClick={() => setStage("issue")}
            >
              Edit issue
            </button>
          </div>
          <div className="case-summary-highlight">
            <div className="case-summary-original">
              <div className="result-label">YOUR COMPLAINT</div>
              <p>{submittedProblem}</p>
            </div>
            <div className="case-summary-category">
              <div className="result-label">IDENTIFIED CATEGORY</div>
              <span className="category-tag">
                {getCategoryLabel(issueAnalysis?.category)}
              </span>
            </div>
          </div>
          <section className="case-summary-explanation" aria-labelledby="simple-explanation-title">
            <h3 id="simple-explanation-title">Case summary</h3>
            <p>{issueAnalysis?.caseSummary}</p>
            <h3>How retrieved legal information may relate</h3>
            <p>{issueAnalysis?.legalRelevance}</p>
            <span>{issueAnalysis?.llmMessage}</span>
          </section>
          <div className="case-summary-jurisdiction">
            <strong>Jurisdiction</strong>
            <span>{jurisdictionLabel || "Not specified"}</span>
          </div>
          <p className="case-summary-disclaimer">
            This is preliminary information based on a machine-learning category prediction, retrieved legal sources, and optional AI-generated explanations. It is not legal advice or a verified legal assessment. Suggested documents are general examples and may not apply to every situation. Consult a qualified legal professional for advice.
          </p>
        </section>
      )}

      {stage === "issue" && (
        <>
          <form className="assistance-layout" onSubmit={handleAnalyzeIssue} noValidate>
            <div className="form-column">
              <section className="panel problem-panel">
                <div className="panel-heading">
                  <div className="step-number">01</div>
                  <div>
                    <h2>What&apos;s going on?</h2>
                    <p>Share only what you feel comfortable sharing.</p>
                  </div>
                </div>
                <label className="field-label" htmlFor="problem">
                  Describe your situation <span>(required)</span>
                </label>
                <textarea
                  id="problem"
                  className="problem-textarea"
                  maxLength={2000}
                  placeholder="For example: I moved out of my rented apartment two months ago, but my landlord has not returned my security deposit or explained why..."
                  value={problem}
                  onChange={(event) => {
                    setProblem(event.target.value);
                    if (error) setError("");
                  }}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? "problem-error" : "problem-hint"}
                />
                <div className="textarea-footer">
                  <span id={error ? "problem-error" : "problem-hint"} className={error ? "field-error" : ""} role={error ? "alert" : undefined}>
                    {error || "Please avoid sharing highly sensitive personal details."}
                  </span>
                  <span>{problem.length}/2,000</span>
                </div>
                <label className="field-label jurisdiction-label" htmlFor="jurisdiction">
                  Where is this happening?
                </label>
                <div className="jurisdiction-fields">
                  <select
                    id="jurisdiction"
                    value={jurisdiction}
                    onChange={(event) => {
                      setJurisdiction(event.target.value);
                      setState("");
                    }}
                    className="form-select"
                  >
                    <option>India</option>
                    <option>Other / not sure</option>
                  </select>
                  {jurisdiction === "India" ? (
                    <select
                      aria-label="Specify your state or union territory"
                      value={state}
                      onChange={(event) => setState(event.target.value)}
                      className="form-select"
                    >
                      <option value="">Select state / union territory (optional)</option>
                      {[
                        "Andhra Pradesh", "Delhi", "Gujarat", "Karnataka", "Kerala",
                        "Maharashtra", "Punjab", "Rajasthan", "Tamil Nadu",
                        "Telangana", "Uttar Pradesh", "West Bengal",
                      ].map((option) => <option key={option}>{option}</option>)}
                    </select>
                  ) : (
                    <input
                      aria-label="Specify your country or region"
                      className="form-input"
                      placeholder="Specify country or region (optional)"
                      value={state}
                      onChange={(event) => setState(event.target.value)}
                    />
                  )}
                </div>
                <button className="button button-primary analyze-button" type="submit" disabled={isSubmittingIssue}>
                  {isSubmittingIssue
                    ? "Analyzing issue…"
                    : hasSubmittedIssue
                      ? "Save changes and continue"
                      : "Analyze Issue"}
                  {!isSubmittingIssue && <span aria-hidden="true">→</span>}
                </button>
                <p className="form-footnote">
                  Your issue is sent to this application&apos;s API for classification and legal-source retrieval. If configured, it may also be sent to a remote AI inference endpoint. Avoid sharing highly sensitive information.
                </p>
                {isSubmittingIssue && (
                  <p className="form-footnote" role="status" aria-live="polite">
                    Classifying the issue, retrieving source material, and preparing any available AI explanation. Please wait.
                  </p>
                )}
              </section>
            </div>
            <aside className="side-note">
              <span className="side-note-icon" aria-hidden="true">✳</span>
              <h3>A good first step</h3>
              <p>
                Include what happened, when it happened, and what outcome
                you&apos;re hoping for. You don&apos;t need to know the legal terms.
              </p>
              <div className="side-note-rule" />
              <p className="side-note-small">
                Please don&apos;t include account numbers, identity documents or
                other sensitive personal information.
              </p>
              <div className="trust-note"><span aria-hidden="true">⌑</span> General information only</div>
            </aside>
          </form>
        </>
      )}

      {stage === "documents" && (
        <section className="workflow-content" aria-labelledby="documents-title">
          <div className="results-heading">
            <div>
              <div className="eyebrow"><span /> PRELIMINARY MACHINE-LEARNING CLASSIFICATION</div>
              <h2>Start with documents you may have.</h2>
              <p>
                This complaint is grouped under {getCategoryLabel(issueAnalysis?.category)}.
              </p>
            </div>
            <span className="demo-badge">DEMO · TRAINED ML CLASSIFIER</span>
          </div>
          <div className="sample-alert" role="note">
            <span aria-hidden="true">ⓘ</span>
            <span><strong>Preliminary checklist only.</strong> These general suggestions are not mandatory legal requirements.</span>
          </div>
          <article className="result-card">
            <div className="result-label">
              {issueAnalysis?.category
                ? `DOCUMENTS FOR ${getCategoryLabel(issueAnalysis.category).toUpperCase()}`
                : "SUGGESTED DOCUMENTS"}
            </div>
            <h2 id="documents-title" className="workflow-section-title">Which of these do you already have?</h2>
            <div className="document-checklist">
              {relevantDocuments.map((document, index) => {
                const isAvailable = availableDocuments.includes(document);
                const status = getDocumentUploadStatus(document);
                const uploadedFiles = files.filter(
                  (file) =>
                    file.documentType === document &&
                    file.uploadStatus === "uploaded",
                );
                const inputId = `checklist-file-${index}`;
                return (
                  <article className="checklist-card" key={document}>
                    <div className="checklist-card-copy">
                      <label className="checklist-card-title">
                        <input
                          type="checkbox"
                          checked={isAvailable}
                          onChange={() => toggleDocument(document)}
                        />
                        <span>{document}</span>
                      </label>
                      <p>{documentReasons[document] ?? "May help you organize records related to your complaint."}</p>
                    </div>
                    <div className="checklist-card-actions">
                      <span className={getDocumentStatusClass(status)}>{status}</span>
                      <label className="button button-secondary checklist-upload-button" htmlFor={inputId}>
                        {status === "Not uploaded" || status === "Upload failed" ? "Upload file" : "Replace file"}
                      </label>
                      <input
                        id={inputId}
                        className="visually-hidden-file-input"
                        type="file"
                        accept=".pdf,application/pdf,.jpg,.jpeg,image/jpeg,.png,image/png"
                        onChange={(event) =>
                          handleFiles(
                            document,
                            event,
                            status !== "Not uploaded" && status !== "Upload failed",
                          )
                        }
                      />
                      {uploadedFiles.length > 0 && (
                        <ul className="file-status-list checklist-uploaded-files">
                          {uploadedFiles.map((file) => (
                            <li key={file.id}>
                              <span className="file-status-name">{file.name}</span>
                              <button
                                type="button"
                                className="remove-file-button"
                                onClick={() =>
                                  setFiles((current) =>
                                    removeFileSelection(current, file.id),
                                  )
                                }
                                aria-label={`Remove ${file.name} for ${document}`}
                              >
                                Remove
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </article>
                );
              })}
              {relevantDocuments.length === 0 && (
                <p className="upload-empty-state">
                  The demo did not return a document checklist for this issue. You can continue without selecting documents.
                </p>
              )}
            </div>
            <div className="document-columns">
              <div><strong className="status-available">Selected as available ({available.length})</strong><p>{available.length ? available.join(", ") : "None selected yet."}</p></div>
              <div>
                <strong className="status-missing">Not selected ({missing.length})</strong>
                <p>
                  {missing.length
                    ? missing.join(", ")
                    : relevantDocuments.length
                      ? "All checklist items selected."
                      : "No checklist items were returned."}
                </p>
              </div>
            </div>
            <div className="workflow-actions">
              <button className="button button-primary" type="button" onClick={() => setStage("upload")}>
                Continue to Upload <span aria-hidden="true">→</span>
              </button>
            </div>
          </article>
        </section>
      )}

      {stage === "upload" && (
        <section className="workflow-content" aria-labelledby="upload-title">
          <div className="results-heading">
            <div>
              <div className="eyebrow"><span /> DOCUMENTS</div>
              <h2 id="upload-title">Add the files you selected.</h2>
              <p>Choose files that correspond to the checklist. You can return and change your selections at any time.</p>
            </div>
            <span className="demo-badge">INITIAL DOCUMENT PROCESSING</span>
          </div>
          <div className="sample-alert" role="note">
            <span aria-hidden="true">ⓘ</span>
            <span><strong>Initial server-side document processing.</strong> Selected PDFs and images are sent to this application for text extraction or OCR and are not saved permanently. When you continue, up to 1,200 characters of extracted text per selected document may also be sent to the configured remote AI endpoint. OCR can make recognition errors; extraction does not verify authenticity or establish whether a legal claim will succeed. Avoid uploading information you do not want sent to that endpoint.</span>
          </div>
          <article className="result-card upload-stage-card">
            <div className="upload-counts" aria-live="polite">
              <div><strong>{available.length}</strong><span>Selected document types</span></div>
              <div><strong>{completedRequirements.length}</strong><span>Requirements uploaded</span></div>
              <div><strong>{missingRequirements.length}</strong><span>Remaining uploads</span></div>
            </div>
            {available.length > 0 ? (
              <div className="upload-requirements">
                {available.map((document, index) => {
                  const matchingFiles = files.filter((file) => file.documentType === document);
                  const isComplete = matchingFiles.some((file) => file.uploadStatus === "uploaded");
                  const status = getDocumentUploadStatus(document);
                  return (
                    <section className="upload-requirement" key={document}>
                      <div className="upload-requirement-heading">
                        <div>
                          <h3>{document}</h3>
                          <span className={getDocumentStatusClass(status)}>{status}</span>
                        </div>
                        <label className="button button-secondary upload-file-button" htmlFor={`document-file-${index}`}>
                          {isComplete ? "Add another file" : "Choose file"}
                        </label>
                        <input
                          id={`document-file-${index}`}
                          className="visually-hidden-file-input"
                          type="file"
                          accept=".pdf,application/pdf,.jpg,.jpeg,image/jpeg,.png,image/png"
                          onChange={(event) => handleFiles(document, event)}
                        />
                      </div>
                      {matchingFiles.length > 0 ? (
                        <ul className="file-status-list" aria-label={`Files for ${document}`}>
                          {matchingFiles.map((file) => (
                            <li key={file.id} className={file.uploadStatus === "error" || file.processingStatus === "unreadable" ? "file-status-error" : ""}>
                              <span className="file-status-name">{file.name}</span>
                              <span>
                                {file.uploadStatus === "uploading"
                                  ? "Uploading…"
                                  : file.uploadStatus === "error"
                                    ? file.message
                                    : file.processingStatus === "processed"
                                      ? `${file.extractionMethod === "ocr" ? "OCR" : "PDF text"} · ${file.extractedTextLength.toLocaleString()} characters extracted. ${file.message}`
                                      : file.processingStatus === "unreadable"
                                        ? file.message
                                        : `Text extraction failed. ${file.message}`}
                              </span>
                              {file.warning && (
                                <span className="upload-warning" role="status">
                                  Warning: {file.warning}
                                </span>
                              )}
                              {file.verificationStatus && (
                                <span
                                  className={`verification-status verification-status-${file.verificationStatus}`}
                                  role="status"
                                >
                                  <strong>{getVerificationLabel(file.verificationStatus)}</strong>
                                  {" · "}
                                  {file.verificationExplanation}
                                </span>
                              )}
                              {file.processingStatus === "processed" &&
                                file.extractedTextPreview && (
                                  <details>
                                    <summary>Extracted text preview</summary>
                                    <pre
                                      style={{
                                        whiteSpace: "pre-wrap",
                                        overflowWrap: "anywhere",
                                      }}
                                    >
                                      {file.extractedTextPreview}
                                    </pre>
                                  </details>
                                )}
                              <button
                                type="button"
                                className="remove-file-button"
                                onClick={() =>
                                  setFiles((current) =>
                                    removeFileSelection(current, file.id),
                                  )
                                }
                                aria-label={`Remove ${file.name} for ${document}`}
                              >
                                {file.verificationStatus === "mismatch" ||
                                file.verificationStatus === "needs_review" ||
                                file.verificationStatus === "unreadable"
                                  ? "Remove and replace"
                                  : "Remove"}
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="upload-empty-state">No file selected for this document type.</p>
                      )}
                    </section>
                  );
                })}
              </div>
            ) : (
              <p className="upload-empty-state">No document types selected. You can continue to a demo assessment without document uploads.</p>
            )}
            {files.some((file) => !availableDocuments.includes(file.documentType)) && (
              <section className="retained-files">
                <h3>Files retained for documents no longer selected</h3>
                <p>These files have not been removed. Re-select the document type to use its existing file, or remove it explicitly.</p>
                <ul className="file-status-list">
                  {files.filter((file) => !availableDocuments.includes(file.documentType)).map((file) => (
                    <li key={file.id} className={file.uploadStatus === "error" || file.processingStatus === "unreadable" ? "file-status-error" : ""}>
                      <span className="file-status-name">{file.name} · {file.documentType}</span>
                      <span>
                        {file.uploadStatus === "uploaded"
                          ? `${getDocumentUploadStatus(file.documentType)} · retained for a deselected requirement. ${file.message}`
                          : file.uploadStatus === "uploading"
                            ? "Uploading…"
                            : file.message}
                      </span>
                      <button
                        type="button"
                        className="remove-file-button"
                        onClick={() =>
                          setFiles((current) =>
                            removeFileSelection(current, file.id),
                          )
                        }
                        aria-label={`Remove ${file.name}`}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {missingRequirements.length > 0 && (
              <p className="upload-validation-error" role="status">
                Still needed: {missingRequirements.join("; ")}.
              </p>
            )}
            {uploadError && <p className="upload-validation-error" role="alert">{uploadError}</p>}
            <div className="workflow-actions workflow-actions-between">
              <button className="button button-secondary" type="button" onClick={() => setStage("documents")}>
                ← Back to Document Selection
              </button>
              <button className="button button-primary" type="button" onClick={handleAnalyzeDocuments} disabled={missingRequirements.length > 0 || isAnalyzing || isUploading}>
                {isUploading ? "Processing files…" : "Continue to Assessment"} {!isUploading && <span aria-hidden="true">→</span>}
              </button>
            </div>
          </article>
        </section>
      )}

      {(isAnalyzing || (stage === "assessment" && hasAnalyzedDocuments)) && (
        <section className="workflow-content assessment-content" aria-live="polite">
          {isAnalyzing ? (
            <div className="analysis-loading" role="status">
              <span className="loading-spinner" aria-hidden="true" />
              <h2>Updating your case summary…</h2>
              <p>Refreshing retrieved legal information and next steps with the selected document summaries. Extracted text may contain OCR errors; documents are not authenticated or legally validated.</p>
            </div>
          ) : (
            <>
              <div className="results-heading">
                <div>
                  <div className="eyebrow"><span /> PRELIMINARY CASE ASSESSMENT</div>
                  <h2>What this demo can—and can&apos;t—tell you.</h2>
                  <p>Readiness reflects how well your documents cover the checklist, relate to your complaint and contain key details.</p>
                </div>
                <span className="demo-badge">INITIAL PROCESSING · NOT VERIFIED</span>
              </div>
              <div className="sample-alert" role="note">
                <span aria-hidden="true">ⓘ</span>
                <span><strong>Document checks are preliminary and based on extracted text.</strong> They do not verify authenticity, signatures, legal validity, or whether the document proves your claim. OCR may misread content; please compare extracted text with the original and review the uploaded documents yourself.</span>
              </div>
              <article className="result-card result-wide">
                <div className="result-label">DOCUMENT STATUS</div>
                <h3 className="assessment-card-title">Files received ({selectedFiles.length})</h3>
                <ul className="analysis-file-list">
                  {selectedFiles.map((file) => (
                    <li key={file.id}>
                      <strong>{file.name} — {file.documentType}</strong>
                      <span>
                        {file.processingStatus === "processed"
                          ? `${file.extractionMethod === "ocr" ? "OCR" : "PDF text"} ${file.extractionStatus === "partial" ? "partially extracted" : "extracted"} (${file.extractedTextLength.toLocaleString()} characters) · authenticity not verified`
                          : file.processingStatus === "unreadable"
                            ? `Unreadable: ${file.message}`
                            : `Text extraction failed: ${file.message}`}
                      </span>
                      {file.warning && <span><strong>Warning:</strong> {file.warning}</span>}
                      <span className={`verification-status verification-status-${file.verificationStatus ?? "unreadable"}`}>
                        <strong>{getVerificationLabel(file.verificationStatus ?? "unreadable")}</strong>
                        {" · "}
                        {file.verificationExplanation || "The document type could not be checked."}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="result-body">
                  Extracted text is not interpreted for legal meaning. Files with upload errors are listed in the upload stage and are not counted as received.
                </p>
              </article>
              {currentEvidence && (
                <article className="result-card result-wide">
                  <div className="result-label">EVIDENCE RELEVANCE AND STRENGTH</div>
                  <ul className="analysis-file-list">
                    {currentEvidence.documents.map((item) => (
                      <li key={`${item.name}-${item.documentType}`}>
                        <strong>{item.name}: {item.relevance.replace(/_/g, " ")} · strength {item.strength}/100</strong>
                        <span>{item.reasons.join(" ")}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              )}
              <div className="results-grid assessment-grid">
                <article className="result-card result-featured">
                  <div className="result-label">DOCUMENT COMPLETENESS</div>
                  {documentCompleteness === null ? (
                    <>
                      <h3 className="readiness-title">Assessment unavailable</h3>
                      <p className="result-body">No current score. Continue to Assessment again after changing files.</p>
                    </>
                  ) : (
                    <div className="readiness-display">
                      <h3 className="readiness-title">{documentCompleteness}% document readiness</h3>
                      <div
                        className="readiness-progress"
                        role="progressbar"
                        aria-label="Document readiness"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={documentCompleteness}
                      >
                        <span style={{ width: `${documentCompleteness}%` }} />
                      </div>
                      <p className="readiness-count">
                        {readiness.matched} of {relevantDocuments.length} recommended documents appear to match the requested type
                      </p>
                      <p className="readiness-remaining">
                        {readiness.missing} {readiness.missing === 1 ? "document" : "documents"} still missing
                      </p>
                      <p className="result-body">
                        This preliminary type/readiness score is not a measure of authenticity, legal validity, evidence sufficiency, case strength, or likely outcome.
                      </p>
                    </div>
                  )}
                </article>
                <article className="result-card">
                  <div className="result-label">DOCUMENT READINESS DETAILS</div>
                  <p className="result-body"><strong>Appear to match:</strong> {readiness.documents.matched.length ? readiness.documents.matched.join("; ") : "None."}</p>
                  <p className="result-body"><strong>Need manual review ({readiness.needsReview}):</strong> {readiness.documents.needsReview.length ? readiness.documents.needsReview.join("; ") : "None."}</p>
                  <p className="result-body"><strong>Mismatched ({readiness.mismatch}):</strong> {readiness.documents.mismatch.length ? readiness.documents.mismatch.join("; ") : "None."}</p>
                  <p className="result-body"><strong>Unreadable ({readiness.unreadable}):</strong> {readiness.documents.unreadable.length ? readiness.documents.unreadable.join("; ") : "None."}</p>
                  <p className="result-body"><strong>Still missing ({readiness.missing}):</strong> {missingRecommendedDocuments.length ? missingRecommendedDocuments.join("; ") : relevantDocuments.length ? "None." : "None recommended."}</p>
                  <p className="result-body">A type match is only a preliminary indication based on extracted text. It does not verify authenticity, signatures, legal validity, or whether the document proves your claim. Please review the uploaded documents yourself.</p>
                </article>
                <article className="result-card">
                  <div className="result-label">APPROXIMATE CASE DURATION</div>
                  <h3 className="assessment-card-title">No reliable range available</h3>
                  <p className="result-body">No numerical estimate is provided. Actual duration depends on jurisdiction, dispute complexity, deadlines, and the legal process.</p>
                </article>
                <article className="result-card">
                  <div className="result-label">APPROXIMATE CASE COST</div>
                  <h3 className="assessment-card-title">No reliable range available</h3>
                  <p className="result-body">No numerical estimate is provided. Actual costs depend on jurisdiction, dispute complexity, and the legal process.</p>
                </article>
                <article className="result-card result-wide guidance-card">
                  <div className="result-label">LIMITATIONS AND DISCLAIMER</div>
                  <p className="result-body">This preliminary checklist and document-readiness score do not establish whether a legal claim will succeed. PDF text extraction and OCR do not verify document authenticity. A qualified legal professional must review the evidence and advise on rights, deadlines, costs, and process.</p>
                </article>
              </div>
              <div className="workflow-actions workflow-actions-between">
                <button className="button button-secondary" type="button" onClick={() => setStage("upload")}>
                  ← Back to Documents
                </button>
                <button className="button button-primary" type="button" onClick={() => setStage("summary")}>
                  Continue to Case Summary <span aria-hidden="true">→</span>
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {stage === "summary" && hasAnalyzedDocuments && (
        <section className="workflow-content" aria-labelledby="case-summary-next-steps-title">
          <div className="results-heading">
            <div>
              <div className="eyebrow"><span /> YOUR RESULTS</div>
              <h2 id="case-summary-next-steps-title">Case Summary &amp; Next Steps</h2>
              <p>A concise record of your issue, document status, and practical next steps.</p>
            </div>
            <span className="demo-badge">DEMO · NOT LEGAL ADVICE</span>
          </div>
          <div className="sample-alert" role="note">
            <span aria-hidden="true">ⓘ</span>
            <span><strong>Initial document processing.</strong> This application extracts embedded PDF text and uses OCR for scanned PDFs and supported images. OCR may be inaccurate. Extracted previews are not a document-relevance determination and do not verify authenticity or legal validity.</span>
          </div>
          <div className="results-grid">
            <article className="result-card">
              <div className="result-label">YOUR ORIGINAL LEGAL ISSUE</div>
              <p className="result-body">{submittedProblem}</p>
              <p className="result-body"><strong>Jurisdiction:</strong> {jurisdictionLabel || "Not specified"}</p>
            </article>
            <article className="result-card">
              <div className="result-label">IDENTIFIED CATEGORY</div>
              <p className="result-body"><span className="category-tag">{getCategoryLabel(issueAnalysis?.category)}</span></p>
              <h3 className="summary-simple-language-title">Case summary</h3>
              <p className="result-body">{issueAnalysis?.caseSummary}</p>
              <p className="result-body"><strong>AI status:</strong> {issueAnalysis?.llmStatus === "generated" ? "AI-generated explanation" : "No generated explanation; source records are shown when available"}</p>
              <p className="result-body">{issueAnalysis?.llmMessage}</p>
              <p className="result-body"><strong>Suggested documents:</strong> {issueAnalysis?.requiredDocuments.length ? issueAnalysis.requiredDocuments.join("; ") : "The demo did not identify a document checklist."}</p>
            </article>
            <article className="result-card result-wide">
              <div className="result-label">RELEVANT LEGAL PROVISIONS · RETRIEVED SOURCES</div>
              <p className="result-body">Citations and source links below come from the curated legal knowledge base. Explanations are generated separately and are not themselves official statutory text.</p>
              <p className="result-body"><strong>How they may relate:</strong> {issueAnalysis?.legalRelevance}</p>
              {issueAnalysis?.legalProvisions.length ? (
                <ul className="analysis-file-list">
                  {issueAnalysis.legalProvisions.map((provision) => (
                    <li key={provision.documentId}>
                      <strong>{provision.citation}</strong>
                      <span>{provision.title} · Section {provision.section} · {provision.jurisdiction}</span>
                      <span>{provision.explanation || "No AI-generated explanation is available for this retrieved provision."}</span>
                      <a href={provision.sourceUrl} target="_blank" rel="noreferrer">
                        Official source: {provision.sourceUrl}
                      </a>
                      <details>
                        <summary>View retrieved source text</summary>
                        <p className="result-body">{provision.text}</p>
                      </details>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="result-body">No verified legal provisions were retrieved for this issue. No provision-specific explanation or citation is provided.</p>
              )}
            </article>
            {issueAnalysis?.documentInformation.length ? (
              <article className="result-card result-wide">
                <div className="result-label">DOCUMENT / EVIDENCE INFORMATION</div>
                <p className="result-body">Document metadata and a text preview of up to 1,200 characters per file were supplied to the AI request. Extraction status does not establish relevance, authenticity, or legal validity.</p>
                <ul className="analysis-file-list">
                  {issueAnalysis.documentInformation.map((document) => (
                    <li key={`${document.name}-${document.documentType}`}>
                      <strong>{document.name}{document.documentType ? ` · ${document.documentType}` : ""}</strong>
                      <span>Extraction: {document.extractionStatus} · {document.textLength.toLocaleString()} characters extracted · document type check: {document.verificationStatus ?? "not available"}</span>
                      {document.warning && <span><strong>Warning:</strong> {document.warning}</span>}
                    </li>
                  ))}
                </ul>
              </article>
            ) : null}
            <article className="result-card result-wide">
              <div className="result-label">MISSING INFORMATION</div>
              {issueAnalysis?.missingInformation.length ? (
                <ul className="next-step-list">
                  {issueAnalysis.missingInformation.map((item, index) => (
                    <li key={`${index}-${item}`}>{item}</li>
                  ))}
                </ul>
              ) : (
                <p className="result-body">No missing-information review was returned.</p>
              )}
            </article>
            <article className="result-card result-wide">
              <div className="result-label">DOCUMENTS RECEIVED AND STILL MISSING</div>
              <div className="summary-readiness">
                {documentCompleteness === null ? (
                  <strong>Assessment unavailable.</strong>
                ) : (
                  <>
                    <h3>{documentCompleteness}% document readiness</h3>
                    <div
                      className="readiness-progress"
                      role="progressbar"
                      aria-label="Document readiness"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={documentCompleteness}
                    >
                      <span style={{ width: `${documentCompleteness}%` }} />
                    </div>
                    <p>
                      {readiness.matched} of {relevantDocuments.length} recommended documents appear to match the requested type · {readiness.missing} {readiness.missing === 1 ? "document" : "documents"} still missing
                    </p>
                  </>
                )}
              </div>
              <p className="result-body"><strong>Appear to match:</strong> {readiness.documents.matched.length ? readiness.documents.matched.join("; ") : "None."}</p>
              <p className="result-body"><strong>Need manual review ({readiness.needsReview}):</strong> {readiness.documents.needsReview.length ? readiness.documents.needsReview.join("; ") : "None."}</p>
              <p className="result-body"><strong>Mismatched ({readiness.mismatch}):</strong> {readiness.documents.mismatch.length ? readiness.documents.mismatch.join("; ") : "None."}</p>
              <p className="result-body"><strong>Unreadable ({readiness.unreadable}):</strong> {readiness.documents.unreadable.length ? readiness.documents.unreadable.join("; ") : "None."}</p>
              <p className="result-body"><strong>Still missing ({readiness.missing}):</strong> {missingRecommendedDocuments.length ? missingRecommendedDocuments.join("; ") : relevantDocuments.length ? "None." : "None recommended."}</p>
              <p className="result-body"><strong>Documents received ({selectedFiles.length}):</strong> {selectedFiles.length ? selectedFiles.map((file) => `${file.name} (${file.documentType}; ${file.extractionMethod === "ocr" ? "OCR" : "PDF text"})`).join("; ") : "None."}</p>
              <p className="result-body"><strong>Selected requirements received ({completedRequirements.length}/{available.length}):</strong> {completedRequirements.length ? completedRequirements.join("; ") : "None"}.</p>
              <p className="result-body"><strong>Still missing for your selections:</strong> {missingRequirements.length ? missingRequirements.join("; ") : available.length ? "No selected document type is missing an upload." : "You did not select any document types as available."}</p>
              <p className="result-body"><strong>Not selected as available:</strong> {missing.length ? missing.join("; ") : "None."} Received documents are not necessarily readable or relevant evidence.</p>
              {selectedFiles.some((file) => file.processingStatus === "unreadable") && (
                <p className="result-body"><strong>Unreadable documents:</strong> {selectedFiles.filter((file) => file.processingStatus === "unreadable").map((file) => `${file.name}: ${file.message}`).join("; ")}.</p>
              )}
              {selectedFiles.some((file) => file.warning) && (
                <p className="result-body"><strong>Extraction warnings:</strong> {selectedFiles.filter((file) => file.warning).map((file) => `${file.name}: ${file.warning}`).join("; ")}.</p>
              )}
              {retainedFiles.length > 0 && (
                <p className="result-body"><strong>Retained for deselected document types:</strong> {retainedFiles.map((file) => `${file.name} (${file.documentType})`).join("; ")}. These files are preserved in this page&apos;s state and are not counted toward current requirements.</p>
              )}
              {files.some((file) => file.uploadStatus === "error") && (
                <p className="result-body"><strong>Upload errors:</strong> {files.filter((file) => file.uploadStatus === "error").map((file) => `${file.name} (${file.documentType}): ${file.message}`).join("; ")}</p>
              )}
              {selectedFiles.some((file) => file.processingStatus === "error") && (
                <p className="result-body"><strong>Text extraction errors:</strong> {selectedFiles.filter((file) => file.processingStatus === "error").map((file) => `${file.name}: ${file.message}`).join("; ")}</p>
              )}
            </article>
            <article className="result-card result-wide">
              <div className="result-label">DOCUMENT ANALYSIS FINDINGS</div>
              <p className="result-body">Document type checks are preliminary and based on extracted text. Relevance and strength are automated text-based estimates. They do not prove an allegation or verify authenticity or legal validity. OCR may contain errors.</p>
            </article>
            <article className="result-card result-featured">
              <div className="result-label">LEGAL OUTCOME</div>
              <h3>No outcome prediction provided</h3>
              <p className="result-body">The classifier and document-readiness score do not establish whether a legal claim will succeed. Document contents require review by a qualified legal professional.</p>
            </article>
            <article className="result-card">
              <div className="result-label">DURATION AND COST</div>
              <p className="result-body"><strong>Duration:</strong> No numerical estimate is provided. Actual timing depends on jurisdiction, dispute complexity, deadlines, and the legal process.</p>
              <p className="result-body"><strong>Cost:</strong> No numerical estimate is provided. Actual costs depend on jurisdiction, dispute complexity, and the legal process.</p>
            </article>
            <article className="result-card result-wide">
              <div className="result-label">RECOMMENDED NEXT STEPS</div>
              {issueAnalysis?.nextSteps.length ? (
                <ol className="next-step-list">
                  {issueAnalysis.nextSteps.map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}
                </ol>
              ) : (
                <p className="result-body">No category-specific next steps were returned. Write down relevant dates and consult a qualified lawyer or official legal aid authority for guidance.</p>
              )}
              <p className="result-body"><strong>API disclaimer:</strong> {issueAnalysis?.disclaimer}</p>
              <p className="result-body">The document-readiness score is not a legal-outcome prediction. Duration and cost are not estimated; consult a qualified legal professional familiar with the jurisdiction and dispute.</p>
            </article>
            <article className="result-card result-wide">
              <div className="result-label">LIMITATIONS AND DISCLAIMER</div>
              <ul className="next-step-list">
                {issueAnalysis?.limitations.map((item, index) => (
                  <li key={`${index}-${item}`}>{item}</li>
                ))}
              </ul>
              <p className="result-body">{issueAnalysis?.disclaimer}</p>
            </article>
          </div>
          <div className="summary-actions">
            <button
              className="button button-primary legal-aid-cta"
              type="button"
              onClick={() => {
                setAidState(submittedState);
                setStage("legalAid");
              }}
            >
              Check Legal Aid Eligibility <span aria-hidden="true">→</span>
            </button>
            <p>This is optional. You can review the summary and next steps without completing an eligibility check.</p>
          </div>
          <div className="workflow-actions workflow-actions-between">
            <button className="button button-secondary" type="button" onClick={() => setStage("assessment")}>
              ← Back to Assessment
            </button>
            <button className="button button-secondary" type="button" onClick={() => setStage("upload")}>
              Review Documents
            </button>
          </div>
        </section>
      )}

      {stage === "legalAid" && (
        <section className="workflow-content" aria-labelledby="legal-aid-title">
          <div className="results-heading">
            <div>
              <div className="eyebrow"><span /> OPTIONAL · LEGAL AID</div>
              <h2 id="legal-aid-title">Check Legal Aid Eligibility</h2>
              <p>This page provides official contact starting points, not an eligibility determination.</p>
            </div>
            <span className="demo-badge">INFORMATION ONLY</span>
          </div>
          <div className="sample-alert" role="note">
            <span aria-hidden="true">ⓘ</span>
            <span><strong>No eligibility application is submitted.</strong> This demo does not store or send your details and cannot confirm eligibility.</span>
          </div>
          <article className="result-card">
            <div className="result-label">JURISDICTION TO CONTACT</div>
            <p className="result-body">Your jurisdiction helps identify which official legal services authority can explain the applicable programs and criteria.</p>
            {submittedJurisdiction === "India" ? (
              <div className="aid-state-field">
                <label className="field-label" htmlFor="aid-state">State or union territory (optional)</label>
                <select
                  id="aid-state"
                  className="form-select"
                  value={aidState}
                  onChange={(event) => setAidState(event.target.value)}
                >
                  <option value="">Select state / union territory</option>
                  {[
                    "Andhra Pradesh", "Delhi", "Gujarat", "Karnataka", "Kerala",
                    "Maharashtra", "Punjab", "Rajasthan", "Tamil Nadu",
                    "Telangana", "Uttar Pradesh", "West Bengal",
                  ].map((option) => <option key={option}>{option}</option>)}
                </select>
                <p className="upload-help">This helps you identify a state or district legal services authority. You may leave it blank and use the national authority.</p>
              </div>
            ) : (
              <p className="result-body"><strong>Entered jurisdiction:</strong> {jurisdictionLabel || "Not specified"}</p>
            )}
            <div className="aid-eligibility-info">
              <h3>Potential eligibility</h3>
              <p>
                Eligibility cannot be determined here. Criteria and any income
                thresholds depend on the applicable official program and
                jurisdiction. This demo does not have verified, state-specific
                criteria to compare against your circumstances.
              </p>
              <p>
                No income or other sensitive personal details are requested:
                without verified local criteria, requesting them would not
                support a reliable result. Ask the official authority what
                information and documents it requires.
              </p>
            </div>
            {submittedJurisdiction === "India" ? (
              <div className="official-aid-link">
                <div className="result-label">OFFICIAL STARTING POINT</div>
                <p className="result-body">
                  Contact the National Legal Services Authority (NALSA) for
                  information and official state/district legal services
                  authority contacts. Ask the relevant authority about
                  current eligibility criteria and application steps.
                </p>
                <a href="https://nalsa.gov.in/" target="_blank" rel="noreferrer">
                  National Legal Services Authority (NALSA) official website ↗
                </a>
              </div>
            ) : (
              <div className="official-aid-link">
                <div className="result-label">FIND AN OFFICIAL AUTHORITY</div>
                <p className="result-body">
                  Reliable legal aid program information is not available
                  here for this jurisdiction. Contact the government legal
                  aid authority or court information service for your area;
                  confirm that any website is official before sharing details.
                </p>
              </div>
            )}
          </article>
          <div className="workflow-actions workflow-actions-between">
            <button className="button button-secondary" type="button" onClick={() => setStage("summary")}>
              ← Back to Case Summary
            </button>
            <button className="button button-secondary" type="button" onClick={() => setStage("summary")}>
              Return to Case Summary
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
