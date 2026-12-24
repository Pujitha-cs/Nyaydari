import { NextRequest, NextResponse } from "next/server.js";

export async function POST(request: NextRequest) {
  const backend = process.env.BACKEND_API_URL;
  if (!backend) {
    return NextResponse.json({ error: "The analysis service is not configured." }, { status: 503 });
  }
  try {
    const response = await fetch(new URL("/assess-evidence", backend), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: await request.text(),
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
    if (!response.ok) {
      return NextResponse.json({ error: "Evidence assessment failed." }, { status: response.status });
    }
    return NextResponse.json(await response.json());
  } catch {
    return NextResponse.json({ error: "The analysis service could not be reached." }, { status: 502 });
  }
}
