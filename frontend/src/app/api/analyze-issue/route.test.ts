import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { POST } from "./route.ts";

const responseBody = {
  success: true,
  demo: true,
  originalIssue: "My mobile phone arrived defective.",
  jurisdiction: "India",
  category: "consumer",
  identifiedIssue: "Predicted complaint category: consumer.",
  explanation: "Preliminary category and source information.",
  caseSummary: "The buyer reports receiving a defective product.",
  legalRelevance: "Retrieved provisions may be relevant but do not establish a violation.",
  legalProvisions: [
    {
      documentId: "consumer-section-test",
      title: "Synthetic test source",
      citation: "Synthetic test citation",
      section: "test",
      sourceUrl: "https://example.gov.in/test",
      jurisdiction: "India",
      text: "Synthetic text used only by this proxy test.",
      explanation: "Synthetic model explanation.",
    },
  ],
  documentInformation: [
    {
      name: "receipt.pdf",
      documentType: "Receipt",
      extractionStatus: "success",
      verificationStatus: "matched",
      textLength: 250,
      warning: null,
    },
  ],
  missingInformation: ["When was the product purchased?"],
  requiredDocuments: ["Receipt"],
  nextSteps: ["Keep the order record."],
  limitations: ["This is general information, not legal advice."],
  llmStatus: "generated",
  llmMessage: "Synthetic test status.",
  disclaimer: "Not legal advice.",
  error: null,
};

function createRequest(body: unknown) {
  return new NextRequest("http://localhost/api/analyze-issue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("forwards document previews and accepts the structured backend response", async () => {
  const originalBackendUrl = process.env.BACKEND_API_URL;
  const originalFetch = globalThis.fetch;
  process.env.BACKEND_API_URL = "http://127.0.0.1:8000";
  let forwardedBody: Record<string, unknown> | undefined;
  const mockFetch: typeof fetch = async (_input, init) => {
    forwardedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Response.json(responseBody);
  };
  globalThis.fetch = mockFetch;

  try {
    const response = await POST(
      createRequest({
        issue: "My mobile phone arrived defective.",
        jurisdiction: "India",
        documents: [
          {
            name: "receipt.pdf",
            documentType: "Receipt",
            extractionStatus: "success",
            verificationStatus: "matched",
            textPreview: "Synthetic receipt preview.",
            textLength: 250,
            warning: null,
          },
        ],
      }),
    );
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.legalProvisions[0].sourceUrl, responseBody.legalProvisions[0].sourceUrl);
    assert.equal(
      (forwardedBody?.documents as Array<{ textPreview: string }>)[0].textPreview,
      "Synthetic receipt preview.",
    );
    assert.equal(JSON.stringify(forwardedBody).includes("LLM_API_KEY"), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBackendUrl === undefined) {
      delete process.env.BACKEND_API_URL;
    } else {
      process.env.BACKEND_API_URL = originalBackendUrl;
    }
  }
});

test("reports an unreachable backend with an understandable error", async () => {
  const originalBackendUrl = process.env.BACKEND_API_URL;
  const originalFetch = globalThis.fetch;
  process.env.BACKEND_API_URL = "http://127.0.0.1:8000";
  const mockFetch: typeof fetch = async () => {
    throw new Error("connection refused");
  };
  globalThis.fetch = mockFetch;

  try {
    const response = await POST(createRequest({ issue: "A consumer complaint." }));
    const payload = await response.json();

    assert.equal(response.status, 502);
    assert.match(payload.error, /could not be reached/i);
    assert.equal(payload.llmStatus, "not_used");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBackendUrl === undefined) {
      delete process.env.BACKEND_API_URL;
    } else {
      process.env.BACKEND_API_URL = originalBackendUrl;
    }
  }
});

test("rejects oversized or malformed document summaries", async () => {
  const response = await POST(
    createRequest({
      issue: "A consumer complaint.",
      documents: [
        {
          name: "receipt.pdf",
          documentType: "Receipt",
          extractionStatus: "success",
          verificationStatus: "matched",
          textPreview: "x".repeat(1201),
          textLength: 1201,
          warning: null,
        },
      ],
    }),
  );
  const payload = await response.json();

  assert.equal(response.status, 400);
  assert.match(payload.error, /valid document summaries/i);
});
