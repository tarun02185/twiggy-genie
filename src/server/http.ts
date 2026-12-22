export function privateJson(body: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Cache-Control", "no-store");
  return Response.json(body, { status, headers: responseHeaders });
}

export function problem(
  status: number,
  code: string,
  message: string,
  headers?: HeadersInit,
): Response {
  return privateJson({ ok: false, error: { code, message, retryable: status === 429 || status === 503 } }, status, headers);
}

export async function readJson(request: Request): Promise<unknown> {
  const mime = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mime !== "application/json" || !request.body) return null;

  const limit = 16_384;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";

  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(text + decoder.decode()) as unknown;
      bytes += chunk.value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
