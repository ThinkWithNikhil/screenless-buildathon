import test from "node:test";
import assert from "node:assert/strict";
import { createDictation } from "../src/voice/dictation.ts";
import { recorderFor } from "../src/voice/recording.ts";

const settle = () => new Promise(resolve => setImmediate(resolve));

function rig(t, { type = "audio/webm;codecs=opus", native = false, permission, upload,
  muted = false, permissions } = {}) {
  const commands = [], requests = [], devices = [], tracks = [], sessions = [];
  const win = Object.assign(new EventTarget(), { isSecureContext: true });
  if (native) win.webkitSpeechRecognition = class {
    constructor() { sessions.push(this); }
    start() {}
    abort() {}
  };
  win.MediaRecorder = class {
    static isTypeSupported(mime) { return mime === type; }
    constructor(media, options) { devices.push(this); this.mimeType = options.mimeType; }
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; }
    chunk(content) { this.ondataavailable?.({ data: new Blob([content], { type }) }); }
  };
  let time = 100;
  function media() {
    const track = { readyState: "live", muted, stop() { this.readyState = "ended"; } };
    tracks.push(track);
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  }
  let access = 0;
  const env = {
    window: win, document: Object.assign(new EventTarget(), { hidden: false }),
    performance: { now: () => time },
    navigator: { language: "en-GB", permissions, mediaDevices: { getUserMedia: async constraints => {
      access++;
      assert.deepEqual(constraints, { audio: true });
      if (permission) await permission;
      return media();
    } } },
    fetch: async (url, init) => {
      requests.push({ url, ...init });
      return upload ? upload() : Response.json({ text: "  Open settings  " });
    },
  };
  const restores = [];
  for (const [key, value] of Object.entries(env)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restores.push(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    });
  }
  let status;
  const voice = createDictation(next => status = next, recorderFor("owner"));
  const detach = voice.attach(text => commands.push(text));
  t.after(() => { detach(); for (const restore of restores) restore(); });
  const hold = async () => {
    voice.start("en-IN");
    await settle();
    time += 910;
  };
  return { voice, hold, tracks, devices, sessions, requests, commands, detach, state: () => status, access: () => access };
}

for (const type of ["audio/mp4", "audio/ogg;codecs=opus", "audio/webm;codecs=opus"]) {
  test("one completed " + type + " hold closes the input before sending all chunks", async t => {
    const { voice, hold, tracks, devices, access, commands, requests, state } = rig(t, { type });
    assert.equal(access(), 0);
    assert.ok(state().supported);
    await hold();
    assert.equal(state().status, "listening");
    voice.start();
    assert.equal(access(), 1);
    const [device] = devices;
    device.chunk("first");
    voice.stop();
    voice.stop();
    assert.equal(state().status, "finishing");
    assert.equal(tracks[0].readyState, "ended");
    assert.equal(requests.length, 0);
    device.chunk("last");
    device.onstop();
    await settle();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/api/voice/transcribe");
    assert.equal(requests[0].headers["X-Screenless-Owner"], "owner");
    assert.equal(requests[0].headers["X-Screenless-Language"], "en");
    assert.equal(requests[0].body.type, type.split(";")[0]);
    assert.equal(await requests[0].body.text(), "firstlast");
    assert.deepEqual(commands, ["Open settings"]);
    assert.equal(state().status, "idle");
  });
}

test("permission prompts never revive a cancelled hold", async t => {
  const { promise, resolve } = Promise.withResolvers();
  const { voice, state, tracks, devices, requests } = rig(t, { permission: promise });
  voice.start();
  window.dispatchEvent(new Event("blur"));
  assert.match(state().error, /hold again/i);
  resolve();
  await settle();
  assert.equal(tracks[0].readyState, "ended");
  assert.equal(devices.length, 0);
  assert.equal(requests.length, 0);
});

test("the stop button aborts the upload and ignores a late transcript", async t => {
  const { promise, resolve } = Promise.withResolvers();
  const { voice, hold, devices, requests, commands, state } = rig(t, { upload: () => promise });
  await hold();
  voice.stop();
  devices[0].chunk("recorded");
  devices[0].onstop();
  assert.equal(requests[0].signal.aborted, false);
  voice.cancel();
  assert.equal(requests[0].signal.aborted, true);
  resolve(Response.json({ text: "Do not run" }));
  await settle();
  assert.deepEqual(commands, []);
  assert.equal(state().status, "idle");
});

test("a browser speech constructor cannot override the authenticated recorder", async t => {
  const { voice, sessions, access, hold, state, requests } = rig(t, { native: true });
  await hold();
  assert.equal(state().status, "listening");
  assert.equal(sessions.length, 0);
  assert.equal(access(), 1);
  voice.cancel();
  assert.equal(requests.length, 0);
});

test("a disconnected device, empty audio and oversized chunks cannot submit", async t => {
  const { voice, hold, devices, tracks, state, requests } = rig(t);
  await hold();
  tracks[0].onended();
  assert.match(state().error, /device/);
  await hold();
  voice.stop();
  devices[1].onstop();
  assert.match(state().error, /hear/);
  await hold();
  devices[2].chunk(new Uint8Array(2 * 1024 * 1024 + 1));
  assert.match(state().error, /shorter/);
  assert.equal(requests.length, 0);
  assert.ok(tracks.every(t => t.readyState === "ended"));
});

test("permission changes clear stale denial and discard an interrupted recording without reopening", async t => {
  const status = Object.assign(new EventTarget(), { state: "prompt" });
  const permissions = { query: async () => status };
  const { hold, voice, tracks, requests, access, state, detach } = rig(t, { permissions });
  await hold();
  status.state = "denied";
  status.dispatchEvent(new Event("change"));
  assert.match(state().error, /allow microphone/i);
  assert.equal(tracks[0].readyState, "ended");
  status.state = "granted";
  status.dispatchEvent(new Event("change"));
  assert.equal(state().error, null);
  assert.equal(access(), 1);
  voice.stop();
  assert.equal(requests.length, 0);
  await hold();
  assert.equal(state().status, "listening");
  detach();
  assert.equal(tracks[1].readyState, "ended");
  status.state = "denied";
  status.dispatchEvent(new Event("change"));
  assert.equal(state().error, null);
});

test("a browser without microphone permission queries can still record", async t => {
  const { hold, state } = rig(t, { permissions: { query() { throw new TypeError("unsupported"); } } });
  await hold();
  assert.equal(state().status, "listening");
});

test("an initially muted route waits for live audio and respects cancellation", async t => {
  const { hold, voice, tracks, devices, state, requests } = rig(t, { muted: true });
  await hold();
  assert.equal(state().status, "starting");
  assert.equal(devices.length, 0);
  const late = tracks[0].onunmute;
  voice.stop();
  assert.equal(tracks[0].readyState, "ended");
  tracks[0].muted = false;
  late();
  assert.equal(devices.length, 0);
  await hold();
  tracks[1].muted = false;
  tracks[1].onunmute();
  assert.equal(devices.length, 1);
  assert.equal(state().status, "listening");
  assert.equal(requests.length, 0);
});

test("mobile audio interruptions and late mute events never upload a partial command", async t => {
  const { hold, voice, tracks, devices, state, requests } = rig(t);
  for (const interruption of ["mute", "pause", "late", "disabled"]) {
    await hold();
    const track = tracks.at(-1);
    const device = devices.at(-1);
    const lateStop = device.onstop;
    device.chunk("partial");
    if (interruption === "mute") track.onmute();
    if (interruption === "pause") device.onpause();
    if (interruption === "late") track.muted = true;
    if (interruption === "disabled") track.enabled = false;
    voice.stop();
    lateStop();
    assert.equal(track.readyState, "ended");
    assert.equal(state().status, "idle");
    assert.match(state().error, /interrupted/);
  }
  assert.equal(requests.length, 0);
});

test("encoder negotiation reuses a single microphone after a positive but inaccurate format probe", async t => {
  const { hold, voice, devices, tracks, access, requests, commands } = rig(t, { type: "video/mp4" });
  window.MediaRecorder = class extends window.MediaRecorder {
    static isTypeSupported(type) { return type === "audio/webm" || type === "video/mp4"; }
    start() {
      if (this.mimeType === "audio/webm") throw new DOMException("unsupported codec", "NotSupportedError");
      super.start();
    }
  };
  await hold();
  assert.equal(access(), 1);
  assert.equal(devices.length, 2);
  assert.equal(devices[0].onstop, null);
  devices[1].chunk("test audio");
  voice.stop();
  devices[1].onstop();
  await settle();
  assert.equal(tracks[0].readyState, "ended");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.type, "audio/mp4");
  assert.deepEqual(commands, ["Open settings"]);
});

test("encoder permission rejection never falls through to another encoder", async t => {
  const { hold, devices, tracks, state, access } = rig(t);
  window.MediaRecorder = class extends window.MediaRecorder {
    static isTypeSupported() { return true; }
    start() { throw new DOMException("denied", "SecurityError"); }
  };
  await hold();
  assert.equal(access(), 1);
  assert.equal(devices.length, 1);
  assert.match(state().error, /allow microphone/i);
  assert.equal(tracks[0].readyState, "ended");
});

test("a broken format probe can use the native recorder, and duplicate stops only upload once", async t => {
  const { hold, devices, voice, requests, commands } = rig(t);
  window.MediaRecorder = class extends window.MediaRecorder {
    static isTypeSupported() { throw new TypeError("unsupported probe"); }
    constructor(media) { super(media, { mimeType: "audio/webm" }); }
  };
  await hold();
  devices[0].chunk("audio");
  voice.stop();
  devices[0].onstop();
  devices[0].onstop();
  await settle();
  assert.equal(requests.length, 1);
  assert.deepEqual(commands, ["Open settings"]);
});
