import test from "node:test";
import assert from "node:assert/strict";
import { createFeedback } from "../src/sounds/feedback.ts";

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  t.mock.method(performance, "now", () => Date.now());
  const contexts = [];
  class Node {
    connect(output) { return this.output = output; }
  }
  class Context {
    constructor() { contexts.push(this); }
    state = "running";
    notes = [];
    get currentTime() { return Date.now() / 1000; }
    async close() { this.state = "closed"; }
    createOscillator() {
      const node = Object.assign(new Node(), {
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        start(time) { this.startAt = time; },
        stop(time) { this.stopAt = time; },
      });
      this.notes.push(node);
      return node;
    }
    createGain() {
      const points = [];
      const add = (value, time) => points.push({ value, time });
      return Object.assign(new Node(), {
        points, gain: { setValueAtTime: add, linearRampToValueAtTime: add, exponentialRampToValueAtTime: add, setTargetAtTime: add },
      });
    }
  }
  const globals = { window: new EventTarget(), document: new EventTarget(), AudioContext: Context };
  let detach;
  t.after(() => detach?.());
  for (const [key, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => saved ? Object.defineProperty(globalThis, key, saved) : delete globalThis[key]);
  }
  const feedback = createFeedback();
  detach = feedback.attach();
  return { contexts, play: feedback.play };
}

test("only opting in previews a cue, and a hidden tab never plays feedback", t => {
  const { contexts, play } = setup(t);
  play("hold", false);
  play("send", false, true);
  play("on", false);
  assert.equal(contexts.length, 0);
  play("on", false, true);
  assert.ok(contexts[0].notes.length);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(contexts[0].state, "closed");
  play("ready", true);
  assert.equal(contexts.length, 1);
});

test("cues have fast, bounded envelopes and share the gesture's audio context through a long request", t => {
  const { contexts, play } = setup(t);
  for (const action of ["hold", "send", "ready", "open", "close", "on", "off", "start", "stop", "cancel", "error"]) {
    const count = contexts[0]?.notes.length ?? 0;
    play(action, true);
    const { notes, currentTime } = contexts[0];
    const layers = notes.slice(count);
    assert.ok(layers.length);
    assert.equal(layers[0].startAt, currentTime);
    assert.ok(layers.reduce((sum, note) => sum + Math.max(...note.output.points.map(p => p.value)), 0) < .05);
    for (const note of layers) {
      assert.ok(note.stopAt - currentTime < (action === "hold" ? .04 : .22));
      const points = note.output.points;
      assert.deepEqual(points[0], { value: 0, time: note.startAt });
      assert.deepEqual(points.at(-1), { value: 0, time: note.stopAt });
      assert.ok(points.every((point, i) => !i || point.time > points[i-1].time));
    }
    t.mock.timers.tick(action === "hold" || action === "send" ? 30000 : 500);
  }
  assert.equal(contexts.length, 1);
  t.mock.timers.tick(5000);
  assert.equal(contexts[0].state, "closed");
});

test("an interrupted reply fades on the next hold and duplicate events do not stack", t => {
  const { contexts, play } = setup(t);
  play("ready", true);
  const { notes } = contexts[0];
  const count = notes.length;
  t.mock.timers.tick(15);
  play("ready", true);
  assert.equal(notes.length, count);
  play("hold", true);
  assert.equal(notes[0].output.output.points.at(-1).value, 0);
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(contexts[0].state, "closed");
});

test("a delayed or blocked device never replays an old cue into active dictation", async t => {
  const { contexts, play } = setup(t);
  play("open", true);
  const audio = contexts[0];
  audio.state = "suspended";
  const pending = Promise.withResolvers();
  audio.resume = () => pending.promise;
  const count = audio.notes.length;
  play("hold", true);
  t.mock.timers.tick(250);
  audio.state = "running";
  pending.resolve();
  await pending.promise;
  assert.equal(audio.notes.length, count);
  audio.state = "suspended";
  audio.resume = async () => { throw Error("blocked"); };
  play("send", true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(audio.state, "closed");
  play("hold", true);
  assert.ok(contexts[1].notes.length);
});
