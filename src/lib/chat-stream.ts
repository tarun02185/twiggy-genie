import type { ChatEvents } from "../contracts/chat";

type Received = { [Name in keyof ChatEvents]: { name: Name; data: ChatEvents[Name] } }[keyof ChatEvents];
const events = new Set(["accepted", "tool", "text", "choices", "cart", "review", "eval_review", "order", "error", "done"]);

export async function readChatStream(response: Response, emit: (event: Received) => void) {
  if (!response.body) throw new Error("No response stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let sequence = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      buffered += decoder.decode(part.value, { stream: true });
      const frames = buffered.split(/\r?\n\r?\n/);
      buffered = frames.pop() ?? "";
      for (const frame of frames) {
        const lines = frame.split(/\r?\n/);
        const name = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        const id = lines.find((line) => line.startsWith("id:"))?.slice(3).trim();
        const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        const index = Number(id?.split(".").at(-1));
        if (!name || !events.has(name) || !Number.isSafeInteger(index) || index <= sequence || !data) continue;
        sequence = index;
        emit({ name, data: JSON.parse(data) } as Received);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
