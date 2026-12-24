import { PDFParse } from "pdf-parse";
import { NextRequest, NextResponse } from "next/server.js";
import { createHash } from "node:crypto";
import {
  isSupportedDocumentType,
  verifyDocumentType,
  type VerificationStatus,
} from "../../../lib/document-verification.ts";

const MAX_FILE_COUNT = 10;
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_DOCUMENT_TYPE_LENGTH = 300;
const MAX_RETURNED_TEXT_LENGTH = 100_000;
const MAX_OCR_PAGES = 5;
const MIN_PAGE_TEXT_CHARACTERS = 20;
const OCR_WORKER_TIMEOUT_MS = 30_000;
const OCR_PAGE_TIMEOUT_MS = 20_000;
const OCR_MAX_DURATION_MS = 60_000;
const MAX_ACTIVE_OCR_WORKERS = 2;

type FileResult = {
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

type OcrPageResult = {
  text: string;
  error?: string;
};

export type OcrAdapter = (
  images: readonly Uint8Array[],
) => Promise<readonly OcrPageResult[]>;

type ApiResponse = {
  success: boolean;
  initialImplementation: true;
  files: FileResult[];
  error: string | null;
};

type PdfExtraction = {
  text: string;
  method: "pdf_text" | "ocr";
  status: "success" | "partial" | "failed";
  warning: string | null;
  error: string | null;
};

type PdfScreenshotPages = Awaited<ReturnType<PDFParse["getScreenshot"]>>["pages"];

export type PdfScreenshotAdapter = (
  parser: PDFParse,
  pageNumbers: readonly number[],
) => Promise<PdfScreenshotPages>;

type OcrWaiter = {
  grant: () => void;
  timeout: ReturnType<typeof setTimeout>;
};

let activeOcrWorkers = 0;
const ocrWaiters: OcrWaiter[] = [];

function jsonResponse(body: ApiResponse, status: number) {
  return NextResponse.json(body, { status });
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Unknown processing error.";
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function acquireOcrWorkerSlot(deadline: number) {
  if (activeOcrWorkers < MAX_ACTIVE_OCR_WORKERS) {
    activeOcrWorkers += 1;
  } else {
    await new Promise<void>((resolve, reject) => {
      const remainingTime = deadline - Date.now();
      if (remainingTime <= 0) {
        reject(new Error("OCR worker queue timed out."));
        return;
      }

      const waiter: OcrWaiter = {
        grant: () => {
          clearTimeout(waiter.timeout);
          resolve();
        },
        timeout: setTimeout(() => {
          const index = ocrWaiters.indexOf(waiter);
          if (index >= 0) ocrWaiters.splice(index, 1);
          reject(new Error("OCR worker queue timed out."));
        }, remainingTime),
      };
      ocrWaiters.push(waiter);
    });
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const nextWaiter = ocrWaiters.shift();
    if (nextWaiter) {
      clearTimeout(nextWaiter.timeout);
      nextWaiter.grant();
    } else {
      activeOcrWorkers -= 1;
    }
  };
}

async function recognizeImages(images: readonly Uint8Array[]): Promise<OcrPageResult[]> {
  if (images.length === 0) return [];

  const deadline = Date.now() + OCR_MAX_DURATION_MS;
  const { createWorker } = await import("tesseract.js");
  const releaseSlot = await acquireOcrWorkerSlot(deadline);
  let workerPromise: ReturnType<typeof createWorker> | null = null;
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;

  try {
    workerPromise = createWorker("eng");
    worker = await withTimeout(
      workerPromise,
      Math.min(OCR_WORKER_TIMEOUT_MS, deadline - Date.now()),
      "OCR worker initialization timed out.",
    );

    const results: OcrPageResult[] = [];
    for (const image of images) {
      const remainingTime = deadline - Date.now();
      if (remainingTime <= 0) {
        results.push({ text: "", error: "OCR processing timed out." });
        break;
      }

      try {
        const result = await withTimeout(
          worker.recognize(Buffer.from(image)),
          Math.min(OCR_PAGE_TIMEOUT_MS, remainingTime),
          "OCR page processing timed out.",
        );
        results.push({ text: result.data.text });
      } catch (error) {
        results.push({ text: "", error: errorMessage(error) });
        break;
      }
    }

    return results;
  } catch (error) {
    if (!worker && workerPromise) {
      void workerPromise
        .then((lateWorker) => lateWorker.terminate())
        .catch((cleanupError: unknown) => {
          console.error("Late OCR worker cleanup failed:", errorMessage(cleanupError));
        });
    }
    throw error;
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch (error) {
        console.error("OCR worker cleanup failed:", errorMessage(error));
      }
    }
    releaseSlot();
  }
}

function fileResult(
  file: File,
  documentType: string | null,
  values: Partial<FileResult> & Pick<FileResult, "uploadStatus" | "status">,
): FileResult {
  const textLength = values.textLength ?? values.extractedTextLength ?? 0;
  return {
    name: file.name,
    documentType,
    uploadStatus: values.uploadStatus,
    status: values.status,
    extractionMethod: values.extractionMethod ?? null,
    extractionStatus: values.extractionStatus ?? "failed",
    extractedText: values.extractedText ?? null,
    warning: values.warning ?? null,
    textLength,
    extractedTextLength: values.extractedTextLength ?? textLength,
    extractedTextTruncated: values.extractedTextTruncated ?? false,
    verificationStatus: values.verificationStatus ?? "unreadable",
    verificationExplanation:
      values.verificationExplanation ??
      "The PDF could not be checked against a supported checklist type.",
    error: values.error ?? null,
  };
}

function hasPdfSignature(bytes: Uint8Array) {
  const header = new TextDecoder().decode(bytes.subarray(0, 1024));
  return header.includes("%PDF-");
}

function hasPngSignature(bytes: Uint8Array) {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function hasJpegSignature(bytes: Uint8Array) {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function hasSufficientText(text: string) {
  return text.replace(/\s/g, "").length >= MIN_PAGE_TEXT_CHARACTERS;
}

function uniqueWarnings(warnings: readonly string[]) {
  return [...new Set(warnings.filter(Boolean))].join(" ");
}

async function extractPdfText(
  parser: PDFParse,
  result: Awaited<ReturnType<PDFParse["getText"]>>,
  ocrAdapter: OcrAdapter,
  screenshotAdapter: PdfScreenshotAdapter,
): Promise<PdfExtraction> {
  const pages = result.pages
    .map((page) => ({ number: page.num, text: page.text ?? "" }))
    .sort((left, right) => left.number - right.number);

  if (pages.length === 0) {
    const text = result.text.trim();
    return {
      text,
      method: "pdf_text",
      status: text ? "partial" : "failed",
      warning: "Per-page text was unavailable, so OCR was skipped to preserve page order.",
      error: null,
    };
  }

  const pagesNeedingOcr = pages.filter((page) => !hasSufficientText(page.text));
  if (pagesNeedingOcr.length === 0) {
    return {
      text: result.text,
      method: "pdf_text",
      status: "success",
      warning: null,
      error: null,
    };
  }

  const pagesToOcr = pagesNeedingOcr.slice(0, MAX_OCR_PAGES);
  const warnings: string[] = [
    "OCR text may contain recognition errors; review it against the original document.",
  ];
  if (pagesNeedingOcr.length > pagesToOcr.length) {
    warnings.push(
      `OCR was limited to ${MAX_OCR_PAGES} pages; ${pagesNeedingOcr.length - pagesToOcr.length} additional low-text page(s) were not processed.`,
    );
  }

  const ocrTextByPage = new Map<number, string>();
  const failedPages = new Set<number>();
  const ocrErrors: string[] = [];
  let screenshotPages: PdfScreenshotPages = [];

  try {
    screenshotPages = await screenshotAdapter(
      parser,
      pagesToOcr.map((page) => page.number),
    );
  } catch (error) {
    console.error("PDF page rendering for OCR failed:", errorMessage(error));
    warnings.push("Scanned or low-text PDF pages could not be rendered for OCR.");
    ocrErrors.push(`PDF page rendering failed: ${errorMessage(error)}`);
    for (const page of pagesToOcr) failedPages.add(page.number);
  }

  if (screenshotPages.length > 0) {
    try {
      const ocrResults = await ocrAdapter(screenshotPages.map((page) => page.data));
      screenshotPages.forEach((screenshot, index) => {
        const ocrResult = ocrResults[index];
        if (ocrResult?.error) {
          failedPages.add(screenshot.pageNumber);
          ocrErrors.push(
            `OCR failed for PDF page ${screenshot.pageNumber}: ${ocrResult.error}`,
          );
          console.error(
            `OCR failed for PDF page ${screenshot.pageNumber}:`,
            ocrResult.error,
          );
        }
        if (ocrResult?.text.trim()) {
          ocrTextByPage.set(screenshot.pageNumber, ocrResult.text.trim());
        } else {
          failedPages.add(screenshot.pageNumber);
        }
      });

      if (ocrResults.length < screenshotPages.length) {
        warnings.push("OCR did not return results for every rendered PDF page.");
        ocrErrors.push("OCR did not return results for every rendered PDF page.");
      }
    } catch (error) {
      console.error("PDF OCR failed:", errorMessage(error));
      warnings.push("OCR could not be completed for one or more PDF pages.");
      ocrErrors.push(`OCR processing failed: ${errorMessage(error)}`);
      for (const page of pagesToOcr) failedPages.add(page.number);
    }
  } else if (pagesToOcr.length > 0 && failedPages.size === 0) {
    warnings.push("No PDF page images were available for OCR.");
    ocrErrors.push("No PDF page images were available for OCR.");
    for (const page of pagesToOcr) failedPages.add(page.number);
  }

  const combinedPages = pages.map((page) => {
    const text = ocrTextByPage.get(page.number) ?? page.text;
    if (!hasSufficientText(text)) failedPages.add(page.number);
    return `-- ${page.number} of ${result.total || pages.length} --\n${text.trim()}`;
  });
  const text = combinedPages.join("\n\n").trim();
  const allPagesReadable = pages.every((page) =>
    hasSufficientText(ocrTextByPage.get(page.number) ?? page.text),
  );
  const status = !text
    ? "failed"
    : allPagesReadable && failedPages.size === 0 && pagesNeedingOcr.length <= MAX_OCR_PAGES
      ? "success"
      : "partial";

  if (failedPages.size > 0) {
    warnings.push(
      `Readable text was not obtained from PDF page(s): ${[...failedPages].sort((a, b) => a - b).join(", ")}.`,
    );
  }

  return {
    text,
    method: "ocr",
    status,
    warning: uniqueWarnings(warnings),
    error: uniqueWarnings(ocrErrors) || null,
  };
}

const renderPdfPages: PdfScreenshotAdapter = async (parser, pageNumbers) => {
  const screenshots = await parser.getScreenshot({
    partial: [...pageNumbers],
    desiredWidth: 1600,
    imageBuffer: true,
    imageDataUrl: false,
  });
  return screenshots.pages;
};

function typeVerification(
  documentType: string | null,
  category: string | null,
  text: string,
) {
  return documentType && category
    ? verifyDocumentType(category, documentType, text)
    : {
        status: "needs_review" as const,
        explanation: "Select a supported checklist document type to check the extracted text.",
      };
}

async function processFile(
  file: File,
  documentType: string | null,
  category: string | null,
  ocrAdapter: OcrAdapter,
  screenshotAdapter: PdfScreenshotAdapter,
): Promise<FileResult> {
  const unreadableVerification = {
    verificationStatus: "unreadable" as const,
    verificationExplanation: "The document could not be read, so its document type could not be checked.",
  };
  if (file.size === 0) {
    return fileResult(file, documentType, {
      uploadStatus: "rejected",
      status: "error",
      warning: "The file is empty.",
      ...unreadableVerification,
      error: "The file is empty.",
    });
  }
  if (file.size > MAX_FILE_SIZE) {
    return fileResult(file, documentType, {
      uploadStatus: "rejected",
      status: "error",
      warning: "The file exceeds the 10 MB limit.",
      ...unreadableVerification,
      error: "The file exceeds the 10 MB limit.",
    });
  }

  const extension = file.name.split(".").pop()?.toLowerCase();
  const format =
    extension === "pdf"
      ? "pdf"
      : extension === "jpg" || extension === "jpeg"
        ? "jpeg"
        : extension === "png"
          ? "png"
          : null;
  const expectedMimeTypes =
    format === "pdf"
      ? ["application/pdf"]
      : format === "jpeg"
        ? ["image/jpeg", "image/pjpeg"]
        : format === "png"
          ? ["image/png"]
          : [];

  if (!format || (file.type !== "" && !expectedMimeTypes.includes(file.type))) {
    return fileResult(file, documentType, {
      uploadStatus: "rejected",
      status: "error",
      warning: "Unsupported file type. Only PDF, JPG, JPEG, and PNG files are accepted.",
      ...unreadableVerification,
      error: "Unsupported file type. Only PDF, JPG, JPEG, and PNG files are accepted.",
    });
  }

  const data = new Uint8Array(await file.arrayBuffer());
  const validSignature =
    format === "pdf"
      ? hasPdfSignature(data)
      : format === "png"
        ? hasPngSignature(data)
        : hasJpegSignature(data);
  if (!validSignature) {
    const error =
      format === "pdf"
        ? "The file does not contain a valid PDF header."
        : "The file content does not match its image format.";
    return fileResult(file, documentType, {
      uploadStatus: "rejected",
      status: "error",
      warning: error,
      ...unreadableVerification,
      error,
    });
  }

  if (format !== "pdf") {
    try {
      const results = await ocrAdapter([data]);
      const text = results[0]?.text.trim() ?? "";
      const warning = results[0]?.error
        ? "OCR could not be completed for this image."
        : text
          ? hasSufficientText(text)
            ? "OCR text may contain recognition errors; review it against the original image."
            : "OCR returned only a small amount of text; review the extracted text against the original image."
          : "OCR did not find readable text in this image.";
      const extractionStatus = results[0]?.error
        ? text
          ? "partial"
          : "failed"
        : !text
          ? "failed"
          : hasSufficientText(text)
            ? "success"
            : "partial";
      const verification = text
        ? typeVerification(documentType, category, text)
        : {
            status: unreadableVerification.verificationStatus,
            explanation: unreadableVerification.verificationExplanation,
          };
      return fileResult(file, documentType, {
        uploadStatus: "received",
        status: results[0]?.error ? "error" : text ? "processed" : "unreadable",
        extractionMethod: "ocr",
        extractionStatus,
        extractedText: text ? text.slice(0, MAX_RETURNED_TEXT_LENGTH) : null,
        textLength: text.length,
        extractedTextLength: text.length,
        extractedTextTruncated: text.length > MAX_RETURNED_TEXT_LENGTH,
        warning,
        verificationStatus: verification.status,
        verificationExplanation: verification.explanation,
        error: results[0]?.error
          ? warning
          : text
            ? null
            : warning,
      });
    } catch (error) {
      console.error("Image OCR failed:", errorMessage(error));
      const warning = "OCR could not be completed for this image.";
      return fileResult(file, documentType, {
        uploadStatus: "received",
        status: "error",
        extractionMethod: "ocr",
        extractionStatus: "failed",
        warning,
        ...unreadableVerification,
        error: warning,
      });
    }
  }

  let parser: PDFParse | null = null;
  try {
    parser = new PDFParse({ data });
    const pdfText = await parser.getText();
    const extraction = await extractPdfText(
      parser,
      pdfText,
      ocrAdapter,
      screenshotAdapter,
    );
    const text = extraction.text;
    const hasText = text.replace(/--\s*\d+\s+of\s+\d+\s*--/g, "").trim().length > 0;

    if (!hasText) {
      const warning =
        extraction.warning ??
        "No readable text could be extracted from this document.";
      return fileResult(file, documentType, {
        uploadStatus: "received",
        status: extraction.error ? "error" : "unreadable",
        extractionMethod: extraction.method,
        extractionStatus: "failed",
        warning,
        ...unreadableVerification,
        error: extraction.error ?? warning,
      });
    }

    const verification = typeVerification(documentType, category, text);
    return fileResult(file, documentType, {
      uploadStatus: "received",
      status: "processed",
      extractionMethod: extraction.method,
      extractionStatus: extraction.status,
      warning: extraction.warning,
      extractedTextLength: text.length,
      textLength: text.length,
      extractedText: text.slice(0, MAX_RETURNED_TEXT_LENGTH),
      extractedTextTruncated: text.length > MAX_RETURNED_TEXT_LENGTH,
      verificationStatus: verification.status,
      verificationExplanation: verification.explanation,
      error: extraction.error,
    });
  } catch (error) {
    console.error(
      "PDF extraction failed:",
      errorMessage(error),
    );
    const passwordProtected = /password|encrypt/i.test(errorMessage(error));
    const warning = passwordProtected
      ? "The PDF appears to be password-protected and could not be read."
      : "The PDF is damaged or its text and page images could not be extracted.";
    return fileResult(file, documentType, {
      uploadStatus: "received",
      status: "error",
      extractionMethod: "pdf_text",
      extractionStatus: "failed",
      warning,
      ...unreadableVerification,
      error: warning,
    });
  } finally {
    if (parser) {
      try {
        await parser.destroy();
      } catch (error) {
        console.error(
          "PDF parser cleanup failed:",
          error instanceof Error ? error.message : "Unknown cleanup error.",
        );
      }
    }
  }
}

export function createProcessDocumentsHandler(
  ocrAdapter: OcrAdapter = recognizeImages,
  screenshotAdapter: PdfScreenshotAdapter = renderPdfPages,
) {
  return async function handleProcessDocuments(request: NextRequest) {
    const contentType = request.headers.get("content-type") ?? "";
    const mediaType = contentType.split(";")[0].trim().toLowerCase();
    if (mediaType !== "multipart/form-data") {
      return jsonResponse(
        {
          success: false,
          initialImplementation: true,
          files: [],
          error: "Content-Type must be multipart/form-data.",
        },
        415,
      );
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return jsonResponse(
        {
          success: false,
          initialImplementation: true,
          files: [],
          error: "The multipart request could not be read.",
        },
        400,
      );
    }

    const fileEntries = formData.getAll("files");
    if (fileEntries.length === 0) {
      return jsonResponse(
        {
          success: false,
          initialImplementation: true,
          files: [],
          error: "At least one file is required in the 'files' field.",
        },
        400,
      );
    }
    if (fileEntries.length > MAX_FILE_COUNT) {
      return jsonResponse(
        {
          success: false,
          initialImplementation: true,
          files: [],
          error: `A maximum of ${MAX_FILE_COUNT} files is allowed per request.`,
        },
        413,
      );
    }
    if (!fileEntries.every((entry) => entry instanceof File)) {
      return jsonResponse(
        {
          success: false,
          initialImplementation: true,
          files: [],
          error: "Every value in the 'files' field must be a file.",
        },
        400,
      );
    }

    const files = fileEntries as File[];
    const documentTypeEntries = formData.getAll("documentTypes");
    if (
      documentTypeEntries.length > 0 &&
      (documentTypeEntries.length !== files.length ||
        !documentTypeEntries.every(
          (entry) =>
            typeof entry === "string" &&
            entry.trim().length > 0 &&
            entry.length <= MAX_DOCUMENT_TYPE_LENGTH,
        ))
    ) {
      return jsonResponse(
        {
          success: false,
          initialImplementation: true,
          files: [],
          error: "Provide one non-empty document type of at most 300 characters for each file.",
        },
        400,
      );
    }

    const documentTypes = documentTypeEntries.length
      ? (documentTypeEntries as string[]).map((value) => value.trim())
      : files.map(() => null);

    const categoryEntry = formData.get("category");
    const category =
      typeof categoryEntry === "string" ? categoryEntry.trim() : null;
    if (
      documentTypes.some((documentType) => documentType !== null) &&
      (!category ||
        documentTypes.some(
          (documentType) =>
            documentType !== null &&
            !isSupportedDocumentType(category, documentType),
        ))
    ) {
      return jsonResponse(
        {
          success: false,
          initialImplementation: true,
          files: [],
          error: "Each document type must belong to the submitted supported complaint category.",
        },
        400,
      );
    }

    const eligibleFiles = files.filter(
      (file) => file.size > 0 && file.size <= MAX_FILE_SIZE,
    );
    const fileHashes = await Promise.all(
      eligibleFiles.map(async (file) =>
        createHash("sha256")
          .update(new Uint8Array(await file.arrayBuffer()))
          .digest("hex"),
      ),
    );
    if (new Set(fileHashes).size !== fileHashes.length) {
      return jsonResponse(
        {
          success: false,
          initialImplementation: true,
          files: [],
          error: "The same uploaded file cannot be assigned more than once in a request.",
        },
        400,
      );
    }

    const results = await Promise.all(
      files.map((file, index) =>
        processFile(
          file,
          documentTypes[index],
          category,
          ocrAdapter,
          screenshotAdapter,
        ),
      ),
    );
    const success = results.every(
      (result) =>
        result.uploadStatus === "received" &&
        result.status !== "error",
    );

    return jsonResponse(
      {
        success,
        initialImplementation: true,
        files: results,
        error: null,
      },
      200,
    );
  };
}
