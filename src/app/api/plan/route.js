const maxBodyBytes = 16 * 1024;
const requestTimeoutMs = 90_000;

function errorResponse(detail, status) {
  return Response.json({ detail }, { status });
}

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request) {
  if (Number(request.headers.get("content-length")) > maxBodyBytes) {
    return errorResponse("Request body is too large.", 413);
  }

  let input;
  try {
    const body = await readBody(request);
    if (body === null) return errorResponse("Request body is too large.", 413);
    input = JSON.parse(body);
  } catch {
    return errorResponse("Send a valid JSON request.", 400);
  }

  const prompt = typeof input?.prompt === "string" ? input.prompt.trim() : "";
  const preferred = input?.preferred_technologies ?? "";
  if (!prompt || prompt.length > 2000 || typeof preferred !== "string" || preferred.length > 500) {
    return errorResponse("Enter a project brief of up to 2,000 characters and up to 500 characters of preferred technologies.", 422);
  }

  const timeout = AbortSignal.timeout(requestTimeoutMs);
  try {
    const plannerUrl = process.env.AI_PLANNER_URL ?? "http://127.0.0.1:8001";
    const headers = { "Content-Type": "application/json" };
    if (process.env.PLANNER_INTERNAL_TOKEN) {
      headers["X-Planner-Token"] = process.env.PLANNER_INTERNAL_TOKEN;
    }
    const response = await fetch(new URL("/plan", plannerUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt, preferred_technologies: preferred.trim() }),
      signal: AbortSignal.any([request.signal, timeout]),
    });

    const retryAfter = response.headers.get("retry-after");
    return Response.json(await response.json(), {
      status: response.status,
      headers: retryAfter ? { "Retry-After": retryAfter } : undefined,
    });
  } catch {
    if (timeout.aborted) return errorResponse("The planner took too long. Try again.", 504);
    return errorResponse("Could not reach the Python planner.", 502);
  }
}
