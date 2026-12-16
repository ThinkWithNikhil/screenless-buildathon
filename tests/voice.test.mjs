import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { startVoice } from "../src/voice/session.ts";
import { readBody } from "../src/server/input.ts";

test("voice input rejects other content types and limits streamed bytes", async () => {
  const read = (body, type) => readBody(new Request("https://example.test", {
    method: "POST", body, headers: { "content-type": type },
  }), "application/sdp", 4);
  assert.equal(await read("v=0", "application/json"), 415);
  assert.equal(await read("12345", "application/sdp"), 413);
  assert.equal(await read("v=0", "application/sdp"), "v=0");
});

function harness(t) {
  const track = { enabled: true, stops: 0, stop() { this.stops++; } };
  const mic = { getAudioTracks: () => [track], getTracks: () => [track] };
  const peers = [], events = [], levels = [];
  let read, level = 0, now = 0, timer;
  const sim = {
    track, mic, events, levels,
    get peer() { return peers.at(-1); },
    capture: async () => mic,
    busy: false, reply: 200,
    async sample(amplitude, elapsed = 40) {
      now += elapsed;
      level = amplitude;
      await read();
    },
    async phrase() {
      await this.sample(.1);
      await this.sample(.1);
      await this.sample(0, 590);
    },
    async ready() {
      this.start();
      await settle();
      assert.equal(this.peer.remote.sdp, "answer");
      this.peer.emit("session.created", { session: { type: "transcription" } });
    },
    start(language) {
      return this.stop = startVoice("current-account", {
        onStart: () => events.push("start"), onEnd: () => events.push("end"),
        onReady: () => events.push("ready"), onClose: reason => events.push(reason),
        onTurn: text => events.push(text), onEmpty: () => events.push("empty"),
        onLevel: value => levels.push(value), busy: () => sim.busy,
      }, language);
    },
    expire() { timer(); },
  };
  const globals = {
    window: new EventTarget(), document: new EventTarget(), performance: { now: () => now },
    setInterval(fn) { read = fn; return 42; },
    clearInterval(id) { if (id === 42) read = undefined; },
    setTimeout(fn) { timer = fn; return 43; },
    clearTimeout(id) { if (id === 43) timer = undefined; },
    navigator: { mediaDevices: { getUserMedia: options => {
      assert.equal(options.audio.echoCancellation, true);
      return sim.capture();
    } } },
    RTCPeerConnection: class {
      constructor() { peers.push(this); }
      channel = { readyState: "open", sent: [], send(data) { this.sent.push(JSON.parse(data)); }, close() {} };
      createDataChannel() { return this.channel; }
      addTrack() { return { getStats: () => [{ kind: "audio", type: "media-source", audioLevel: level }] }; }
      createOffer() { return { sdp: "offer" }; }
      setLocalDescription(value) { this.localDescription = value; }
      setRemoteDescription(value) { this.remote = value; }
      close() { this.closed = true; }
      emit(type, data = {}) { this.channel.onmessage({ data: JSON.stringify({ type, ...data }) }); }
      commit(id) { this.emit("input_audio_buffer.committed", { item_id: id }); }
      final(id, transcript) { this.emit("conversation.item.input_audio_transcription.completed", { item_id: id, transcript }); }
    },
    fetch: async (url, options) => {
      assert.equal(url, "/api/voice/session");
      assert.equal(options.headers["X-Screenless-Owner"], "current-account");
      assert.equal(options.body, "offer");
      sim.language = options.headers["X-Screenless-Language"];
      return new Response("answer", { status: sim.reply, headers: { "content-type": "application/sdp" } });
    },
  };
  const restore = [];
  for (const [name, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    restore.push(() => prior ? Object.defineProperty(globalThis, name, prior) : delete globalThis[name]);
  }
  t.after(() => { sim.stop?.(); restore.forEach(action => action()); });
  return sim;
}

test("only a locally detected turn and its matching final transcript enter the workspace", async t => {
  const s = harness(t);
  assert.throws(() => startVoice("", {}), /signed-in account/);
  await s.ready();
  assert.throws(() => s.start(), /already active/);
  s.peer.final("stray", "Go silent");
  s.peer.emit("response.done");
  s.peer.emit("conversation.item.input_audio_transcription.delta", { item_id: "1", delta: "Stop" });
  await s.sample(.04);
  await s.sample(0);
  assert.deepEqual(s.events, ["ready"]); // Ignore clicks.
  await s.sample(.12);
  await s.sample(.1);
  assert.deepEqual(s.events, ["ready", "start"]); // Interrupt before the network.
  await s.sample(0, 360);
  assert.deepEqual(s.peer.channel.sent, []);
  await s.sample(0, 210);
  assert.deepEqual(s.peer.channel.sent, [{ type: "input_audio_buffer.commit" }]);
  s.peer.commit("1");
  s.peer.final("unrelated", "Go silent");
  s.peer.final("1", "  Compare these  ");
  s.peer.final("1", "duplicate");
  assert.deepEqual(s.events, ["ready", "start", "end", "Compare these"]);
  assert.ok(s.levels.some(level => level > 0));
  s.stop();
  s.peer.final("1", "too late");
  assert.equal(s.events.at(-1), "stopped");
  assert.equal(s.track.stops, 1);
  assert.equal(s.peer.closed, true);
});

test("a resumed sentence reaches the agent once in commit order, including self-corrections", async t => {
  const s = harness(t);
  await s.ready();
  await s.phrase();
  s.peer.commit("a");
  await s.phrase();
  s.peer.commit("a");
  s.peer.commit("b");
  s.peer.final("b", "actually tomorrow.");
  s.peer.final("b", "duplicate");
  assert.deepEqual(s.events, ["ready", "start", "end", "start", "end"]);
  s.peer.final("a", "Today,");
  assert.equal(s.events.at(-1), "Today, actually tomorrow.");
  await s.phrase();
  s.peer.commit("c");
  s.peer.final("c", " ");
  assert.equal(s.events.at(-1), "empty");
});

test("steady background noise settles without trapping the next turn", async t => {
  const s = harness(t);
  await s.ready();
  for (let i = 0; i < 75; ++i) await s.sample(.014);
  assert.equal(s.peer.channel.sent.length, 1);
  s.peer.commit("background");
  s.peer.final("background", "");
  await s.sample(.12);
  await s.sample(.2);
  await s.sample(.014, 600);
  s.peer.commit("voice");
  s.peer.final("voice", "My day");
  assert.equal(s.events.at(-1), "My day");
});

test("stop while requesting permission, denial and account mismatch cannot leave live audio behind", async t => {
  const s = harness(t);
  const late = Promise.withResolvers();
  s.capture = () => late.promise;
  s.start()();
  late.resolve(s.mic);
  await settle();
  assert.equal(s.track.stops, 1);
  assert.equal(s.peer.remote, undefined);
  s.capture = async () => { throw new DOMException("denied", "NotAllowedError"); };
  s.start();
  await settle();
  assert.equal(s.events.at(-1), "denied");
  assert.equal(s.peer.closed, true);
  s.capture = async () => s.mic;
  for (const [code, expected] of [[403, "account"], [429, "limit"], [502, "unavailable"]]) {
    s.reply = code;
    s.start();
    await settle();
    assert.equal(s.events.at(-1), expected);
    assert.equal(s.peer.closed, true);
  }
  assert.equal(s.track.stops, 4);
});

test("a mobile route can settle before exchanging SDP, but a later mute cancels immediately", async t => {
  const s = harness(t);
  s.track.muted = true;
  s.start("te-IN");
  await settle();
  assert.equal(s.peer.remote, undefined);
  s.track.muted = false;
  s.track.onunmute();
  await settle();
  assert.equal(s.peer.remote.sdp, "answer");
  assert.equal(s.language, "te");
  s.track.onmute();
  assert.equal(s.events.at(-1), "disconnected");
  assert.equal(s.track.stops, 1);
});

test("hidden page, device loss, stalled transcription and network loss discard unfinished requests", async t => {
  const s = harness(t);
  for (const reason of ["hidden", "track", "offline", "stall", "failed"]) {
    await s.ready();
    await s.phrase();
    s.peer.commit("unfinished");
    if (reason === "hidden") {
      document.hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      document.hidden = false;
    } else if (reason === "track") s.track.onended();
    else if (reason === "offline") window.dispatchEvent(new Event("offline"));
    else if (reason === "stall") for (let i = 0; i < 13; i++) await s.sample(0, 1000);
    else s.peer.emit("conversation.item.input_audio_transcription.failed");
    s.peer.final("unfinished", "do not submit");
    assert.equal(s.peer.closed, true);
    assert.equal(s.events.at(-1), reason === "hidden" ? "stopped" : reason === "failed" ? "unavailable" : "disconnected");
  }
  assert.equal(s.track.stops, 5);
});

test("idle closes the microphone unless a reply is in progress, with a separate hard cutoff", async t => {
  const s = harness(t);
  await s.ready();
  s.busy = true;
  for (let i = 0; i < 50; i++) await s.sample(0, 1000);
  assert.equal(s.events.at(-1), "ready");
  s.busy = false;
  for (let i = 0; i < 45; i++) await s.sample(0, 1000);
  assert.equal(s.events.at(-1), "idle");
  await s.ready();
  s.expire();
  assert.equal(s.events.at(-1), "timeout");
  assert.equal(s.track.stops, 2);
});
