import assert from "node:assert/strict";
import test from "node:test";
import { speechChannel } from "../src/voice/speech-channel.ts";

const owner = "ab".repeat(32);
function fixture(t, protocol = "https:") {
  const sockets = [];
  class Socket {
    readyState = 1;
    sent = [];
    constructor(url, subprotocol) {
      this.url = url;
      this.protocol = subprotocol;
      sockets.push(this);
    }
    send(text) { this.sent.push(text); }
    emit(data) { this.onmessage?.({ data }); }
    close() { this.readyState = 3; }
  }
  for (const [key, value] of Object.entries({ WebSocket: Socket, location: { protocol, host: "example.test:443" } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const channel = speechChannel(owner);
  t.after(channel.stop);
  return { channel, socket: sockets[0], sockets };
}

test("a warmed socket waits for readiness, streams packets and serves another line", async t => {
  const { socket, channel } = fixture(t);
  assert.equal(socket.url, "wss://example.test:443/api/voice/speech");
  assert.equal(socket.protocol, "screenless." + owner);
  assert.equal(socket.binaryType, "arraybuffer");
  const first = new AbortController();
  const response = channel.speak("One", first.signal);
  assert.deepEqual(socket.sent, []);
  socket.emit("ready");
  socket.emit("ready");
  assert.deepEqual(socket.sent, ["One"]);
  socket.emit(Uint8Array.of(1, 2).buffer);
  const audio = await response;
  assert.equal(audio.headers.get("content-type"), "audio/pcm");
  const reader = audio.body.getReader();
  assert.deepEqual((await reader.read()).value, Uint8Array.of(1, 2));
  socket.emit(Uint8Array.of(3, 4).buffer);
  socket.emit("done");
  assert.deepEqual((await reader.read()).value, Uint8Array.of(3, 4));
  assert.equal((await reader.read()).done, true);
  const next = channel.speak("Two", new AbortController().signal);
  first.abort();
  assert.deepEqual(socket.sent, ["One", "Two"]);
  socket.emit("limit");
  assert.equal((await next).status, 429);
});

test("HTTP fallback is permitted for unsupported origins, startup failure and timeout", async t => {
  const signal = new AbortController().signal;
  const local = fixture(t, "http:");
  assert.equal(local.socket, undefined);
  assert.equal(local.channel.speak("Local", signal), undefined);
  const { socket, channel } = fixture(t);
  const waiting = channel.speak("One", signal);
  socket.onerror();
  assert.equal(await waiting, undefined);
  assert.deepEqual(socket.sent, []);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const opening = fixture(t);
  const pending = opening.channel.speak("Later", signal);
  t.mock.timers.tick(25000);
  assert.equal(await pending, undefined);
  assert.equal(opening.socket.readyState, 3);
});

test("a post-send failure or interruption never grants fallback or reconnects", async t => {
  for (const phase of ["waiting", "sent", "streaming", "stopped"]) {
    const { socket, channel, sockets } = fixture(t);
    const controller = new AbortController();
    const response = channel.speak("Only once", controller.signal);
    if (phase !== "waiting") socket.emit("ready");
    if (phase === "streaming") {
      socket.emit(new ArrayBuffer(2));
      const audio = await response;
      controller.abort();
      await assert.rejects(audio.arrayBuffer(), { name: "AbortError" });
    } else if (phase === "sent") {
      socket.onclose();
      await assert.rejects(response, /disconnected/);
    } else {
      if (phase === "stopped") channel.stop();
      else controller.abort();
      await assert.rejects(response, { name: "AbortError" });
    }
    socket.emit("ready");
    assert.equal(socket.readyState, 3);
    assert.equal(sockets.length, 1);
    assert.equal(socket.sent.length, phase === "waiting" ? 0 : 1);
  }
});

test("changing a locked voice falls back before sending any text to the old speaker", async t => {
  const { socket, channel } = fixture(t);
  socket.emit("ready");
  const signal = new AbortController().signal;
  const first = channel.speak("One", signal, "cedar");
  socket.emit(new ArrayBuffer(2));
  socket.emit("done");
  assert.equal((await first).status, 200);
  assert.equal(channel.speak("Two", signal, "marin"), undefined);
  assert.deepEqual(socket.sent, ["One"]);
  const third = channel.speak("Three", signal, "cedar");
  socket.emit(new ArrayBuffer(2));
  socket.emit("done");
  assert.equal((await third).status, 200);
  assert.deepEqual(socket.sent, ["One", "Three"]);
});

test("a slow speculative socket cannot stall a ready answer", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { socket, channel } = fixture(t);
  const pending = channel.speak("First", new AbortController().signal);
  t.mock.timers.tick(751);
  assert.equal(await pending, undefined);
  socket.emit("ready");
  assert.deepEqual(socket.sent, []);
  assert.equal(socket.readyState, 3);
});
