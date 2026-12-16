import type { Delivery } from "./delivery";

// Undefined is permission for the caller to use HTTP. Once sent, a line
// either finishes here or fails here. Replaying it could speak and bill twice.
type Turn = {
  text: string;
  sent: boolean;
  stream?: ReadableStreamDefaultController<Uint8Array>;
  resolve(response?: Response): void;
  reject(error: unknown): void;
  detach(): void;
};

export function speechChannel(owner: string) {
  let socket: WebSocket;
  const unavailable = { stop() {}, speak: () => undefined };
  if (globalThis.location?.protocol !== "https:" || !owner || typeof WebSocket !== "function") return unavailable;
  try {
    socket = new WebSocket("wss://" + location.host + "/api/voice/speech", "screenless." + owner);
    socket.binaryType = "arraybuffer";
  } catch { return unavailable; }

  let ready = false, closed = false, limited = false;
  let voice: Delivery["voice"];
  let turn: Turn | undefined;
  const timeout = setTimeout(() => close(), 25000);

  function take() {
    const current = turn;
    turn = undefined;
    current?.detach();
    return current;
  }
  function close(error?: unknown) {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    socket.onclose = socket.onerror = socket.onmessage = null;
    socket.close();
    const current = take();
    if (!current) return;
    if (limited && !current.stream) return current.resolve(new Response(null, { status: 429 }));
    if (!current.sent && !error) return current.resolve();
    const reason = error ?? new Error("Voice disconnected");
    if (current.stream) current.stream.error(reason);
    else current.reject(reason);
  }
  function stop() { close(new DOMException("Voice stopped", "AbortError")); }
  function send() {
    if (!ready || !turn || turn.sent) return;
    if (socket.readyState !== 1) return close();
    try {
      socket.send(turn.text);
      turn.sent = true;
    } catch { close(); }
  }
  socket.onerror = socket.onclose = () => close();
  socket.onmessage = ({ data }) => {
    if (closed) return;
    if (data === "limit") {
      limited = true;
      return close();
    }
    if (data === "ready") {
      clearTimeout(timeout);
      ready = true;
      return send();
    }
    if (!turn?.sent) return close();
    if (data === "done" && turn.stream) return take()?.stream?.close();
    if (!(data instanceof ArrayBuffer)) return close();
    if (!turn.stream) {
      const current = turn;
      const pcm = new ReadableStream<Uint8Array>({
        start(controller) { current.stream = controller; },
        cancel() { if (turn === current) stop(); },
      });
      current.resolve(new Response(pcm, { headers: { "content-type": "audio/pcm" } }));
    }
    turn.stream?.enqueue(new Uint8Array(data));
  };

  function speak(text: string, signal: AbortSignal, selected: Delivery["voice"] = "marin") {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (limited) return Promise.resolve(new Response(null, { status: 429 }));
    if (closed) return undefined;
    if (turn) return Promise.reject(new Error("Voice in use"));
    // OpenAI locks a voice after its first audio. A different voice gets
    // a fresh HTTP renderer before this socket receives any of its text.
    if (voice && voice !== selected) return undefined;
    voice = selected;
    return new Promise<Response | undefined>((resolve, reject) => {
      // Warming is speculative. A still-connecting transport must not put
      // a 25-second barrier in front of a ready answer.
      const grace = ready ? undefined : setTimeout(() => { if (!ready) close(); }, 750);
      turn = { text, sent: false, resolve, reject, detach() {
        clearTimeout(grace);
        signal.removeEventListener("abort", stop);
      } };
      signal.addEventListener("abort", stop, { once: true });
      send();
    });
  }
  return { stop, speak };
}
