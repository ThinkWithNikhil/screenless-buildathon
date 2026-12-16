import assert from "node:assert/strict";
import test from "node:test";
import { createTimerStore } from "../src/timers/store.ts";

function browser(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  const storage = new Map();
  let audioAttempts = 0;
  const closers = [];
  t.after(() => closers.forEach(close => close()));
  const globals = {
    document: Object.assign(new EventTarget(), { hidden: false }),
    window: new EventTarget(),
    AudioContext: class {
      constructor() {
        audioAttempts++;
        throw new Error("No audio on the test device");
      }
    },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : delete globalThis[key]);
  }
  const open = (owner = "local") => {
    const store = createTimerStore(owner);
    const close = store.subscribe(() => {});
    closers.push(close);
    return { ...store.actions, read: store.getSnapshot, close };
  };
  return { open, storage, chimes: () => audioAttempts };
}

test("two timers keep independent deadlines and exact pause time through reload", t => {
  const { open, chimes } = browser(t);
  const first = open();
  assert.ok(first.start(" Steep tea ", 10));
  const tea = first.read().items[0];
  assert.equal(tea.name, "Steep tea");
  assert.equal(tea.deadline, 20000);
  t.mock.timers.tick(1250);
  assert.ok(first.start("Bread", 60));
  assert.ok(first.pause(tea.id));
  first.close();

  t.mock.timers.tick(5000);
  const restored = open();
  const [bread, paused] = restored.read().items;
  assert.equal(bread.remainingSeconds, 55);
  assert.equal(bread.deadline, 71250);
  assert.equal(paused.status, "paused");
  assert.equal(paused.remainingSeconds, 9);
  assert.equal(paused.deadline, null);
  assert.ok(restored.resume(tea.id));
  assert.equal(restored.read().items[1].deadline, 25000);
  assert.ok(restored.cancel(bread.id));
  t.mock.timers.tick(8750);
  assert.equal(restored.read().items.length, 1);
  assert.equal(restored.read().items[0].status, "finished");
  assert.equal(restored.read().items[0].remainingSeconds, 0);
  assert.match(restored.read().alert, /Steep tea finished/);
  restored.dismissAlert();
  assert.equal(restored.read().alert, null);
  restored.close();

  const afterFinish = open();
  assert.equal(afterFinish.read().alert, null);
  assert.equal(chimes(), 1);
  assert.ok(afterFinish.restart(tea.id));
  assert.equal(afterFinish.read().items[0].remainingSeconds, 10);
  assert.equal(afterFinish.read().items[0].status, "running");
  assert.ok(afterFinish.cancel(tea.id));
  assert.deepEqual(open().read().items, []);
});

test("expired timers are marked missed on return and never replayed", t => {
  const { open, chimes } = browser(t);
  const timers = open();
  timers.start("Brew", 2);
  timers.start("Stretch", 5);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(3500);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(timers.read().items[1].status, "missed");
  assert.equal(timers.read().items[0].status, "running");
  assert.match(timers.read().alert, /Brew ended while/);
  timers.close();
  t.mock.timers.tick(5000);
  const restored = open();
  assert.match(restored.read().alert, /Stretch ended while/);
  assert.doesNotMatch(restored.read().alert, /Brew/);
  assert.equal(open().read().alert, null);
  assert.equal(chimes(), 0);
});

test("timers stay scoped to the owner and stale tabs cannot undo cancellation", t => {
  const { open } = browser(t);
  const first = open();
  const second = open();
  first.start("Walk", 9);
  const { id } = first.read().items[0];
  assert.deepEqual(open("other owner").read().items, []);
  assert.ok(second.cancel(id));
  assert.equal(first.pause(id), false);
  assert.match(first.read().error, /changed/);
  assert.deepEqual(first.read().items, []);
});

test("a failed write leaves earlier timers active and never plays an unverified chime", t => {
  const { open, chimes } = browser(t);
  const timers = open();
  timers.start("Tea", 2);
  localStorage.setItem = () => { throw new Error("quota"); };
  assert.equal(timers.start("Toast", 7), false);
  t.mock.timers.tick(1000);
  assert.equal(timers.read().items[0].remainingSeconds, 1);
  t.mock.timers.tick(1000);
  assert.equal(timers.read().items[0].status, "finished");
  assert.match(timers.read().alert, /Tea finished/);
  assert.match(timers.read().error, /save/);
  assert.equal(timers.read().items.length, 1);
  assert.equal(chimes(), 0);
});

test("invalid inputs and storage failures do not report success or overwrite work", t => {
  const { open, storage } = browser(t);
  const timers = open();
  for (const seconds of [0, -1, Infinity, NaN, 0.1, 360000, "1"]) {
    assert.equal(timers.start("Test", seconds), false);
  }
  assert.equal(timers.start("a".repeat(81), 2), false);
  assert.equal(timers.start(undefined, 2), false);
  assert.equal(storage.size, 0);
  assert.ok(timers.start("", 359999));
  const key = [...storage.keys()][0];
  const saved = storage.get(key);
  const setItem = localStorage.setItem;
  localStorage.setItem = () => { throw new Error("quota"); };
  assert.equal(timers.start("New", 10), false);
  assert.match(timers.read().error, /save/);
  assert.equal(storage.get(key), saved);
  localStorage.setItem = setItem;
  storage.set(key, "invalid");
  assert.equal(timers.start("New", 10), false);
  assert.match(timers.read().error, /read/);
  assert.equal(storage.get(key), "invalid");
  localStorage.getItem = () => { throw new Error("denied"); };
  assert.equal(timers.start("New", 10), false);
  assert.match(timers.read().error, /storage/);
});
