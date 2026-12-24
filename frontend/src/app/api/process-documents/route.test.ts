import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { POST } from "./route.ts";
import { createProcessDocumentsHandler } from "./handler.ts";

function createPdf(text: string) {
  return createPdfPages([text]);
}

function createPdfPages(pageTexts: string[]) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>"];
  const pageObjectIds = pageTexts.map((_, index) => 3 + index * 2);
  const fontObjectId = 3 + pageTexts.length * 2;
  objects.push(
    `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageTexts.length} >>`,
  );
  pageTexts.forEach((text, index) => {
    const pageObjectId = pageObjectIds[index];
    const contentObjectId = pageObjectId + 1;
    const lines: string[] = [];
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const lastLine = lines.at(-1);
      if (lastLine && `${lastLine} ${word}`.length <= 65) {
        lines[lines.length - 1] = `${lastLine} ${word}`;
      } else {
        lines.push(word);
      }
    }
    const content = `BT /F1 12 Tf 72 720 Td ${lines
      .map(
        (line) =>
          `(${line.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)")}) Tj T*`,
      )
      .join(" ")} ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjectId} 0 R >> >> /Contents ${contentObjectId} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    );
  });
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

function requestWithFiles(
  files: { name: string; bytes: Uint8Array; type?: string }[],
  documentTypes: string[],
  category = "rental_property",
) {
  const formData = new FormData();
  for (const file of files) {
    const bytes = new ArrayBuffer(file.bytes.byteLength);
    new Uint8Array(bytes).set(file.bytes);
    formData.append(
      "files",
      new File([bytes], file.name, { type: file.type ?? "application/pdf" }),
    );
  }
  for (const documentType of documentTypes) {
    formData.append("documentTypes", documentType);
  }
  formData.append("category", category);
  return new NextRequest("http://localhost/api/process-documents", {
    method: "POST",
    body: formData,
  });
}

test("processes a PDF and returns extracted and verification statuses separately", async () => {
  const response = await POST(
    requestWithFiles(
      [
        {
          name: "lease.pdf",
          bytes: createPdf(
            "Rental agreement between landlord and tenant. Property address 8 Main Road. Monthly rent and security deposit are listed.",
          ),
        },
      ],
      ["Rental or lease agreement"],
    ),
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.files[0].status, "processed");
  assert.equal(payload.files[0].verificationStatus, "matched");
  assert.match(payload.files[0].verificationExplanation, /preliminary type match/i);
});

test("returns a type mismatch for a bank statement uploaded as a lease", async () => {
  const response = await POST(
    requestWithFiles(
      [
        {
          name: "bank.pdf",
          bytes: createPdf(
            "Bank statement for account number 1234. Statement period June. Opening balance 500, closing balance 300, debit and credit transactions.",
          ),
        },
      ],
      ["Rental or lease agreement"],
    ),
  );
  const payload = await response.json();

  assert.equal(payload.files[0].status, "processed");
  assert.equal(payload.files[0].verificationStatus, "mismatch");
});

test("processes different supported checklist documents in one request", async () => {
  const response = await POST(
    requestWithFiles(
      [
        {
          name: "lease.pdf",
          bytes: createPdf(
            "Rental agreement between landlord and tenant. Property address 8 Main Road. Monthly rent and security deposit are listed.",
          ),
        },
        {
          name: "deposit.pdf",
          bytes: createPdf(
            "Payment receipt. Transaction ID UPI-44. Amount paid: 20,000. Payment date: 4 June. Security deposit for rental property paid to landlord.",
          ),
        },
      ],
      [
        "Rental or lease agreement",
        "Rent and security-deposit payment records",
      ],
    ),
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.files.length, 2);
  assert.deepEqual(
    payload.files.map((file: { verificationStatus: string }) => file.verificationStatus),
    ["matched", "matched"],
    JSON.stringify(payload.files),
  );
});

test("rejects a checklist item that does not belong to the submitted category", async () => {
  const response = await POST(
    requestWithFiles(
      [{ name: "lease.pdf", bytes: createPdf("Some PDF content") }],
      ["Rental or lease agreement"],
      "consumer",
    ),
  );

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /must belong/i);
});

test("rejects duplicate file content assigned more than once in a request", async () => {
  const bytes = createPdf("Same PDF content.");
  const response = await POST(
    requestWithFiles(
      [
        { name: "first.pdf", bytes },
        { name: "copy.pdf", bytes },
      ],
      ["Rental or lease agreement", "Rent and security-deposit payment records"],
    ),
  );

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /same uploaded file/i);
});

test("preserves PDF signature, file-size, and MIME validation", async () => {
  const invalidSignature = await POST(
    requestWithFiles(
      [{ name: "fake.pdf", bytes: new TextEncoder().encode("not a PDF") }],
      ["Rental or lease agreement"],
    ),
  );
  const invalidPayload = await invalidSignature.json();
  assert.equal(invalidPayload.files[0].uploadStatus, "rejected");
  assert.equal(invalidPayload.files[0].verificationStatus, "unreadable");

  const invalidMime = await POST(
    requestWithFiles(
      [
        {
          name: "wrong-mime.pdf",
          bytes: createPdf("valid PDF header"),
          type: "text/plain",
        },
      ],
      ["Rental or lease agreement"],
    ),
  );
  assert.equal((await invalidMime.json()).files[0].uploadStatus, "rejected");

  const oversized = await POST(
    requestWithFiles(
      [{ name: "large.pdf", bytes: new Uint8Array(10 * 1024 * 1024 + 1) }],
      ["Rental or lease agreement"],
    ),
  );
  assert.equal((await oversized.json()).files[0].error, "The file exceeds the 10 MB limit.");

  const oversizedImage = await POST(
    requestWithFiles(
      [
        {
          name: "large.png",
          bytes: new Uint8Array(10 * 1024 * 1024 + 1),
          type: "image/png",
        },
      ],
      ["Rental or lease agreement"],
    ),
  );
  assert.equal((await oversizedImage.json()).files[0].error, "The file exceeds the 10 MB limit.");

  const tooManyFiles = await POST(
    requestWithFiles(
      Array.from({ length: 11 }, (_, index) => ({
        name: `invalid-${index}.pdf`,
        bytes: new TextEncoder().encode(`not a PDF ${index}`),
      })),
      Array.from({ length: 11 }, () => "Rental or lease agreement"),
    ),
  );
  assert.equal(tooManyFiles.status, 413);
});

test("marks text-free or corrupted PDFs unreadable without conflating extraction and verification", async () => {
  const postWithEmptyOcr = createProcessDocumentsHandler(async () => [
    { text: "" },
  ]);
  const emptyTextPdf = await postWithEmptyOcr(
    requestWithFiles(
      [{ name: "empty.pdf", bytes: createPdf("") }],
      ["Rental or lease agreement"],
    ),
  );
  const emptyPayload = await emptyTextPdf.json();
  assert.equal(
    emptyPayload.files[0].status,
    "unreadable",
    JSON.stringify(emptyPayload.files[0]),
  );
  assert.equal(emptyPayload.files[0].verificationStatus, "unreadable");

  const corrupted = await POST(
    requestWithFiles(
      [{ name: "corrupted.pdf", bytes: new TextEncoder().encode("%PDF-1.4\nbroken") }],
      ["Rental or lease agreement"],
    ),
  );
  const corruptedPayload = await corrupted.json();
  assert.equal(corruptedPayload.files[0].status, "error");
  assert.equal(corruptedPayload.files[0].verificationStatus, "unreadable");
});

test("uses embedded PDF text without invoking OCR when every page has sufficient text", async () => {
  let ocrCalled = false;
  const post = createProcessDocumentsHandler(async () => {
    ocrCalled = true;
    return [];
  });
  const response = await post(
    requestWithFiles(
      [
        {
          name: "lease.pdf",
          bytes: createPdf(
            "Rental agreement between landlord and tenant. Property address 8 Main Road. Monthly rent and security deposit are listed.",
          ),
        },
      ],
      ["Rental or lease agreement"],
    ),
  );
  const payload = await response.json();

  assert.equal(ocrCalled, false);
  assert.equal(payload.files[0].extractionMethod, "pdf_text");
  assert.equal(payload.files[0].extractionStatus, "success");
});

test("runs OCR on scanned PDF pages and combines text in page order", async () => {
  const post = createProcessDocumentsHandler(async (images) => {
    assert.equal(images.length, 2);
    return [
      { text: "First scanned page contains readable OCR text." },
      { text: "Second scanned page contains readable OCR text." },
    ];
  });
  const response = await post(
    requestWithFiles(
      [{ name: "scanned.pdf", bytes: createPdfPages(["", ""]) }],
      ["Rental or lease agreement"],
    ),
  );
  const payload = await response.json();
  const file = payload.files[0];

  assert.equal(file.status, "processed");
  assert.equal(file.extractionMethod, "ocr");
  assert.equal(file.extractionStatus, "success");
  assert.ok(
    file.extractedText.indexOf("First scanned page") <
      file.extractedText.indexOf("Second scanned page"),
  );
  assert.match(file.warning, /recognition errors/i);
});

test("reports PDF screenshot rendering failures", async () => {
  let ocrCalled = false;
  const post = createProcessDocumentsHandler(
    async () => {
      ocrCalled = true;
      return [];
    },
    async () => {
      throw new Error("mock screenshot rendering failure");
    },
  );
  const response = await post(
    requestWithFiles(
      [{ name: "scanned.pdf", bytes: createPdfPages([""]) }],
      ["Rental or lease agreement"],
    ),
  );
  const file = (await response.json()).files[0];

  assert.equal(ocrCalled, false);
  assert.equal(file.status, "error");
  assert.match(file.warning, /could not be rendered/i);
  assert.match(file.error, /mock screenshot rendering failure/i);
});

test("reports OCR worker initialization failures for scanned PDFs", async () => {
  const post = createProcessDocumentsHandler(async () => {
    throw new Error("OCR worker initialization failed: missing traineddata");
  });
  const response = await post(
    requestWithFiles(
      [{ name: "scanned.pdf", bytes: createPdfPages([""]) }],
      ["Rental or lease agreement"],
    ),
  );
  const file = (await response.json()).files[0];

  assert.equal(file.status, "error");
  assert.match(file.warning, /OCR could not be completed/i);
  assert.match(file.error, /worker initialization failed: missing traineddata/i);
});

test("reports OCR timeouts for scanned PDF pages", async () => {
  const post = createProcessDocumentsHandler(async () => [
    { text: "", error: "OCR page processing timed out." },
  ]);
  const response = await post(
    requestWithFiles(
      [{ name: "scanned.pdf", bytes: createPdfPages([""]) }],
      ["Rental or lease agreement"],
    ),
  );
  const file = (await response.json()).files[0];

  assert.equal(file.status, "error");
  assert.match(file.error, /OCR page processing timed out/i);
});

test("limits PDF OCR to five low-text pages and reports partial extraction", async () => {
  let ocrPageCount = 0;
  const post = createProcessDocumentsHandler(async (images) => {
    ocrPageCount = images.length;
    return images.map((_, index) => ({
      text: `Scanned page ${index + 1} contains enough text for extraction.`,
    }));
  });
  const response = await post(
    requestWithFiles(
      [{ name: "long-scan.pdf", bytes: createPdfPages(Array(6).fill("")) }],
      ["Rental or lease agreement"],
    ),
  );
  const file = (await response.json()).files[0];

  assert.equal(ocrPageCount, 5);
  assert.equal(file.extractionStatus, "partial");
  assert.match(file.warning, /limited to 5 pages/i);
});

test("runs OCR directly on supported image uploads", async () => {
  const post = createProcessDocumentsHandler(async (images) => {
    assert.equal(images.length, 1);
    return [
      {
        text: "Tax invoice from the seller. Invoice number 123. Product item and total amount.",
      },
    ];
  });
  const png = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
  ]);
  const response = await post(
    requestWithFiles(
      [{ name: "receipt.png", bytes: png, type: "image/png" }],
      ["Receipt, invoice, or order confirmation"],
      "consumer",
    ),
  );
  const file = (await response.json()).files[0];

  assert.equal(file.status, "processed");
  assert.equal(file.extractionMethod, "ocr");
  assert.equal(file.extractionStatus, "success");
  assert.match(file.extractedText, /Tax invoice/);
});

test("marks empty image OCR output as failed and unreadable", async () => {
  const post = createProcessDocumentsHandler(async () => [{ text: "" }]);
  const png = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
  ]);
  const response = await post(
    requestWithFiles(
      [{ name: "blank.png", bytes: png, type: "image/png" }],
      ["Receipt, invoice, or order confirmation"],
      "consumer",
    ),
  );
  const file = (await response.json()).files[0];

  assert.equal(file.status, "unreadable");
  assert.equal(file.extractionStatus, "failed");
  assert.match(file.warning, /did not find readable text/i);
});

test("reports OCR adapter failures instead of returning successful extraction", async () => {
  const post = createProcessDocumentsHandler(async () => {
    throw new Error("mock OCR failure");
  });
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0x00]);
  const response = await post(
    requestWithFiles(
      [{ name: "receipt.jpg", bytes: jpeg, type: "image/jpeg" }],
      ["Receipt, invoice, or order confirmation"],
      "consumer",
    ),
  );
  const payload = await response.json();
  const file = payload.files[0];

  assert.equal(payload.success, false);
  assert.equal(file.status, "error");
  assert.equal(file.extractionStatus, "failed");
  assert.equal(file.textLength, 0);
  assert.match(file.warning, /could not be completed/i);
});

test("rejects unsupported image formats", async () => {
  let ocrCalled = false;
  const post = createProcessDocumentsHandler(async () => {
    ocrCalled = true;
    return [];
  });
  const response = await post(
    requestWithFiles(
      [{ name: "receipt.tiff", bytes: new Uint8Array([0x49, 0x49]), type: "image/tiff" }],
      ["Receipt, invoice, or order confirmation"],
      "consumer",
    ),
  );
  const file = (await response.json()).files[0];

  assert.equal(file.uploadStatus, "rejected");
  assert.match(file.error, /PDF, JPG, JPEG, and PNG/i);
  assert.equal(ocrCalled, false);
});
