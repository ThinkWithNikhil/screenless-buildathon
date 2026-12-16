import { AIMessage, AIMessageChunk, ToolMessage, type BaseMessage } from "@langchain/core/messages";

export class GatewayRefusal extends Error {
  readonly status: number;

  constructor(message: string, code: number) {
    super(message);
    this.status = Number.isInteger(code) && code >= 400 && code <= 599 ? code : 502;
  }
}

export function gatewayRefusal(error: unknown) {
  if (error instanceof GatewayRefusal) return error;
  if (error instanceof Error && error.cause instanceof GatewayRefusal) return error.cause;
}

// Keep the existing LangGraph SSE protocol. Tool names drive the live activity
// indicator. Only the last assistant response can be a card, and only after
// the graph closes successfully (including afterAgent's persistence write).
export function cardStream(source: ReadableStream<[BaseMessage, unknown]>, savedProgram?: () => string | undefined) {
  const reader = source.getReader();
  const encoder = new TextEncoder();
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    cancel(reason) {
      cancelled = true;
      return reader.cancel(reason);
    },
    async start(controller) {
      function send(event: string, data: unknown) {
        controller.enqueue(encoder.encode("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"));
      }
      const message = (value: unknown) => send("messages", [value, {}]);
      let program = "";
      let answerId: string | undefined;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (cancelled) return;
          if (done) break;
          const [part] = value;
          if (ToolMessage.isInstance(part)) {
            program = "";
            message({ type: "tool", tool_call_id: part.tool_call_id, content: "" });
          } else if (AIMessage.isInstance(part)) {
            const calls = AIMessageChunk.isInstance(part) ? part.tool_call_chunks : part.tool_calls;
            if (calls?.length) {
              program = "";
              const starts = calls.filter(call => call.id && call.name).map(({ id, name }) => ({ id, name }));
              if (starts.length) message({ type: "AIMessageChunk", content: "", tool_call_chunks: starts });
            } else {
              // Metadata-only usage chunks may have an unrelated ID.
              const delta = part.text;
              if (!delta) continue;
              if (answerId && part.id && answerId !== part.id) program = "";
              if (part.id) answerId = part.id;
              program += delta;
            }
          }
        }
        if (program) message({ type: "AIMessageChunk", content: savedProgram?.() ?? program });
        send("end", {});
      } catch (error) {
        if (cancelled) return;
        send("error", { message: gatewayRefusal(error)?.message ?? "Screenless couldn’t finish this response." });
      } finally {
        reader.releaseLock();
        if (!cancelled) controller.close();
      }
    },
  });
}
