import test from "node:test";
import assert from "node:assert/strict";
import { createPlayer } from "../src/sounds/player.ts";
import { createSynth } from "../src/sounds/synth.ts";

function setup(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const data = new Map();
  const contexts = [];
  const dispose = [];
  t.after(() => dispose.forEach(close => close()));
  class Audio {
    constructor() { contexts.push(this); }
    state = "running";
    async resume() {}
    async close() { this.state = "closed"; }
    setVolume(level) { this.volume = level; }
    setDeadline(time) { this.endsAt = time; }
    select(track) { this.track = track; }
  }
  const globals = {
    AudioContext: Audio, document: new EventTarget(), window: new EventTarget(),
    localStorage: {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => prior ? Object.defineProperty(globalThis, name, prior) : delete globalThis[name]);
  }
  function open(owner = "test") {
    const store = createPlayer(owner, audio => audio);
    const close = store.subscribe(() => {});
    dispose.push(close);
    return { ...store.actions, read: store.getSnapshot, close };
  }
  return { contexts, open, Audio, data };
}

test("preferences survive reload without restoring playback or leaking to a second owner", async t => {
  const { contexts, open, data } = setup(t);
  const first = open();
  first.select("forest");
  first.setStopAfter(15);
  first.setVolume(0.32);
  assert.equal(contexts.length, 0);
  await first.toggle();
  assert.equal(contexts[0].track, "forest");
  assert.equal(contexts[0].volume, 0.32);
  assert.equal(contexts[0].endsAt, 901000);
  first.close();
  assert.equal(contexts[0].state, "closed");
  const restored = open();
  assert.deepEqual(restored.read(), {
    busy: false, playing: false, endsAt: null, error: null, track: "forest", volume: 0.32, stopAfter: 15,
  });
  assert.equal(open("other").read().track, "ocean");
  data.set([...data.keys()][0], '{"track":"rain","volume":4,"stopAfter":14}');
  assert.equal(open().read().track, "ocean");
  assert.equal(contexts.length, 1);
});

test("switching tracks keeps the sleep deadline and the audio context", async t => {
  const { open, contexts } = setup(t);
  const player = open();
  await player.toggle();
  player.setStopAfter(1);
  t.mock.timers.tick(10000);
  player.select("rain");
  assert.equal(contexts[0].track, "rain");
  assert.equal(player.read().endsAt, 61000);
  assert.equal(contexts.length, 1);
  player.setStopAfter(0);
  t.mock.timers.tick(60000);
  assert.equal(player.read().playing, true);
  player.setStopAfter(1);
  t.mock.timers.tick(60000);
  assert.equal(contexts[0].state, "closed");
  assert.equal(player.read().playing, false);
});

test("denial and a cancelled startup never leave sound running", async t => {
  const { Audio, open, contexts } = setup(t);
  const player = open();
  Audio.prototype.resume = async () => { throw Error("blocked"); };
  await player.toggle();
  assert.match(player.read().error, /permissions/);
  assert.equal(contexts[0].state, "closed");
  const late = Promise.withResolvers();
  Audio.prototype.resume = () => late.promise;
  const pending = player.toggle();
  assert.equal(player.read().busy, true);
  window.dispatchEvent(new Event("pagehide"));
  late.resolve();
  await pending;
  assert.equal(contexts[1].state, "closed");
  assert.equal(player.read().playing, false);
  assert.equal(player.read().busy, false);
});

test("startup timeout, device interruption and blocked storage leave playback recoverable", async t => {
  const { open, Audio, contexts } = setup(t);
  const player = open();
  const late = Promise.withResolvers();
  Audio.prototype.resume = () => late.promise;
  const pending = player.toggle();
  t.mock.timers.tick(6000);
  assert.equal(contexts[0].state, "closed");
  assert.equal(player.read().busy, false);
  Audio.prototype.resume = async () => {};
  await player.toggle();
  late.resolve();
  await pending;
  assert.equal(player.read().playing, true);
  localStorage.setItem = () => { throw Error("quota"); };
  player.setVolume(0);
  assert.equal(contexts[1].volume, 0);
  assert.match(player.read().error, /saved/);
  contexts[1].state = "suspended";
  contexts[1].onstatechange();
  assert.equal(contexts[1].state, "closed");
  assert.equal(player.read().playing, false);
  assert.match(player.read().error, /interrupted/);
});

test("synthesis produces stereo samples and releases every layer after crossfades", t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const sources = [];
  const gains = [];
  const source = () => {
    const node = { connect: node => node, start() {}, stop(time) { this.stopAt = time; }, frequency: {} };
    sources.push(node);
    return node;
  };
  const audio = {
    currentTime: 4, state: "running",
    createBuffer(channels, length, rate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { duration: length / rate, getChannelData: i => data[i] };
    },
    createBufferSource: source, createOscillator: source,
    createBiquadFilter: () => ({ Q: {}, frequency: {}, connect: node => node }),
    createGain() {
      const gain = {
        setTargetAtTime() {}, cancelScheduledValues() {}, setValueAtTime() {},
        linearRampToValueAtTime(value, time) { this.ramp = [value, time]; },
      };
      gains.push(gain);
      return { gain, connect: node => node };
    },
    async close() { this.state = "closed"; },
  };
  const synth = createSynth(audio);
  synth.setDeadline(61000);
  assert.deepEqual(gains[1].ramp, [0, 64]);
  for (const track of ["ocean", "rain", "forest"]) {
    synth.select(track);
    const buffer = sources.filter(s => s.buffer).at(-1).buffer;
    for (const channel of [0, 1]) {
      const samples = buffer.getChannelData(channel);
      assert.ok(samples.some(n => Math.abs(n) > 0.001));
      assert.ok(samples.every(n => Math.abs(n) <= 1));
    }
  }
  synth.close();
  assert.ok(sources.every(source => source.stopAt === 4.25));
  t.mock.timers.tick(250);
  assert.equal(audio.state, "closed");
});
