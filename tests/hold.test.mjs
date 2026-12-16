import assert from "node:assert/strict";
import test from "node:test";
import { createHold } from "../src/voice/use-hold.ts";
import { createDictation } from "../src/voice/dictation.ts";

function setup(t, supplied) {
  const calls = [];
  const held = [];
  const cancelOnRelease = [];
  const actions = supplied ?? {
    start: () => calls.push("start"), cancel: () => calls.push("cancel"), stop: () => calls.push("stop"),
  };
  globalThis.Element = class {
    constructor(tag) { this.tag = tag; this.isConnected = true; }
    closest(selectors) { return selectors.split(",").includes(this.tag) ? this : null; }
    setPointerCapture(id) { this.pointer = id; }
    getBoundingClientRect() { return { left: 50, right: 250, top: 100, bottom: 148 }; }
  };
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  const { bind, configure, attach } = createHold(actions, (value, outside) => {
    held.push(value);
    cancelOnRelease.push(outside);
  });
  const detach = attach();
  t.after(() => {
    detach();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.Element;
  });
  const button = new Element("[data-screenless-hold]");
  function fire(type, options) {
    const event = Object.assign(new Event(type, { cancelable: true }), { clientX: 150, clientY: 124 }, options);
    window.dispatchEvent(event);
    return event;
  }
  const key = (type, key = " ", tag = "body", props = {}) =>
    fire(type, { key, composedPath: () => [new Element(tag)], ...props });
  const press = (pointerId, options = {}) =>
    bind.onPointerDown({ pointerId, isPrimary: true, pointerType: "mouse", width: 1, height: 1,
      currentTarget: button, button: 0, preventDefault() {}, ...options });
  const move = (pointerId, clientX, clientY) => fire("pointermove", { pointerId, clientX, clientY });
  return { button, calls, held, cancelOnRelease, key, fire, press, move, detach, configure, actions };
}

test("Space owns a single gesture even when repeated, retargeted, or mixed with pointer use", t => {
  const { calls, held, key, press, fire } = setup(t);
  assert.ok(key("keydown").defaultPrevented);
  assert.ok(key("keydown", " ", "body", { repeat: true }).defaultPrevented);
  press(4);
  fire("pointerup", { pointerId: 4 });
  key("keyup", "Shift");
  assert.deepEqual(calls, ["start"]);
  assert.ok(key("keyup", " ", "button").defaultPrevented);
  key("keyup");
  assert.deepEqual(calls, ["start", "stop"]);
  assert.deepEqual(held, [true, false]);
});

test("native controls, editing, OS shortcuts and composition retain keyboard input", t => {
  const { key, calls } = setup(t);
  for (const tag of ["button", "textarea", "input", "a[href]", "[role=switch]", "[role=slider]",
    "select", "summary", "[contenteditable]:not([contenteditable=false])"]) {
    assert.equal(key("keydown", " ", tag).defaultPrevented, false);
  }
  for (const flag of ["metaKey", "ctrlKey", "shiftKey", "altKey", "isComposing", "repeat"]) {
    assert.equal(key("keydown", " ", "body", { [flag]: true }).defaultPrevented, false);
  }
  key("keydown", "Enter");
  assert.deepEqual(calls, []);
  key("keydown", "Enter", "[data-screenless-hold]");
  key("keyup", "Enter");
  key("keydown", " ", "h2");
  key("keyup");
  assert.deepEqual(calls, ["start", "stop", "start", "stop"]);
});

test("different key identifiers on down and release still finish the same hold", t => {
  const { key, calls } = setup(t);
  key("keydown", "Spacebar");
  key("keyup", "Unidentified", "body", { code: "Space" });
  key("keydown", "Enter", "[data-screenless-hold]");
  key("keyup", "Unidentified", "body", { code: "NumpadEnter" });
  assert.deepEqual(calls, ["start", "stop", "start", "stop"]);
});

test("Escape, blur, page hide, disabled state, tab switches and unmount all discard a hold", t => {
  const { key, fire, calls, detach, configure, actions } = setup(t);
  const cancel = action => {
    key("keydown");
    action();
    key("keyup");
    assert.deepEqual(calls.splice(0), ["start", "cancel"]);
  };
  cancel(() => assert.ok(key("keydown", "Escape").defaultPrevented));
  cancel(() => fire("blur"));
  cancel(() => fire("pagehide"));
  cancel(() => {
    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  key("keydown");
  assert.deepEqual(calls, []);
  document.hidden = false;
  cancel(() => configure({ ...actions, disabled: true }));
  key("keydown");
  assert.deepEqual(calls, []);
  configure(actions);
  cancel(detach);
  key("keydown");
  assert.deepEqual(calls, []);
});

test("only release of the captured primary pointer submits and capture loss cancels", t => {
  const { press, button, fire, calls } = setup(t);
  press(5, { button: 2 });
  press(6, { isPrimary: false });
  press(6, { currentTarget: { setPointerCapture() { throw Error("gone"); } } });
  assert.deepEqual(calls, []);
  press(7);
  press(8);
  assert.equal(button.pointer, 7);
  fire("pointerup", { pointerId: 8 });
  assert.deepEqual(calls, ["start"]);
  fire("pointerup", { pointerId: 7 });
  fire("lostpointercapture", { pointerId: 7 });
  assert.deepEqual(calls.splice(0), ["start", "stop"]);
  for (const type of ["pointercancel", "lostpointercapture", "pointerup"]) {
    press(9);
    if (type === "pointerup") button.isConnected = false;
    fire(type, { pointerId: 9 });
    fire("pointerup", { pointerId: 9 });
    assert.deepEqual(calls.splice(0), ["start", "cancel"]);
  }
});

test("a thumb can move off the original control to cancel or slide back to send", t => {
  const { button, calls, held, cancelOnRelease, press, move, fire } = setup(t);
  press(1, { pointerType: "touch", width: 26, height: 16 });
  button.getBoundingClientRect = () => { throw Error("The label changed during capture"); };
  move(2, 300, 300);
  move(1, 37, 90);
  assert.deepEqual(cancelOnRelease, [false]);
  move(1, 37, 89);
  move(1, 30, 50);
  assert.deepEqual(cancelOnRelease, [false, true]);
  assert.deepEqual(calls, ["start"]);
  move(1, 65, 110);
  fire("pointerup", { pointerId: 1, clientX: 65, clientY: 110 });
  assert.deepEqual(calls, ["start", "stop"]);
  assert.deepEqual(held, [true, true, true, false]);
  assert.deepEqual(cancelOnRelease, [false, true, false, false]);
});

test("touch survives missing or unsupported capture, but stale presses never open the mic", t => {
  const { button, calls, press, fire, move, cancelOnRelease } = setup(t);
  button.setPointerCapture = undefined;
  press(4, { pointerType: "touch", width: undefined, height: undefined });
  move(4, 125, 60);
  assert.equal(cancelOnRelease.at(-1), true);
  fire("pointerup", { pointerId: 4, clientX: 150, clientY: 99 });
  assert.deepEqual(calls.splice(0), ["start", "stop"]);
  button.setPointerCapture = () => { throw new DOMException("Unavailable", "NotSupportedError"); };
  press(5, { pointerType: "touch" });
  fire("pointercancel", { pointerId: 5 });
  fire("pointerup", { pointerId: 5 });
  assert.deepEqual(calls.splice(0), ["start", "cancel"]);
  button.setPointerCapture = () => { throw new DOMException("Ended", "NotFoundError"); };
  press(6);
  button.isConnected = false;
  press(7);
  assert.deepEqual(calls, []);
});

test("uncaptured mouse exits and missed releases abort once, without submitting trailing speech", t => {
  const { button, calls, press, fire } = setup(t);
  button.setPointerCapture = undefined;
  const mouse = { pointerId: 1, pointerType: "mouse" };
  press(1);
  fire("pointerout", { ...mouse, relatedTarget: new Element("body") });
  assert.deepEqual(calls, ["start"]);
  fire("pointerout", { ...mouse, relatedTarget: null });
  fire("pointerup", mouse);
  press(1);
  fire("pointermove", { ...mouse, buttons: 0 });
  fire("pointerup", mouse);
  assert.deepEqual(calls, ["start", "cancel", "start", "cancel"]);
});

test("transferring implicit capture from a child keeps the button's hold alive", t => {
  const { button, calls, press, fire } = setup(t);
  button.hasPointerCapture = id => button.pointer === id;
  press(3, { pointerType: "touch" });
  const loss = Object.assign(new Event("lostpointercapture"), { pointerId: 3 });
  Object.defineProperty(loss, "target", { value: new Element("span") });
  window.dispatchEvent(loss);
  assert.deepEqual(calls, ["start"]);
  fire("pointerup", { pointerId: 3 });
  assert.deepEqual(calls, ["start", "stop"]);
});

test("release location decides even if the final pointer move was skipped", t => {
  const { calls, press, move, fire, cancelOnRelease } = setup(t);
  press(1);
  fire("pointerup", { pointerId: 1, clientX: 253 });
  press(2);
  move(2, 105, 65);
  fire("pointerup", { pointerId: 2, clientY: 149 });
  assert.deepEqual(calls, ["start", "cancel", "start", "stop"]);
  assert.equal(cancelOnRelease.at(-1), false);
});

test("release outside and interrupted holds clear the cancellation hint before the next shortcut", t => {
  const { calls, press, move, fire, key, cancelOnRelease } = setup(t);
  for (const type of ["pointerup", "lostpointercapture", "blur"]) {
    press(1, { pointerType: "touch" });
    move(1, 150, 55);
    assert.equal(cancelOnRelease.at(-1), true);
    fire(type, { pointerId: 1, clientY: 55 });
    fire("pointerup", { pointerId: 1 });
    assert.equal(cancelOnRelease.at(-1), false);
    assert.deepEqual(calls.splice(0), ["start", "cancel"]);
  }
  key("keydown");
  move(1, 150, 20);
  assert.equal(cancelOnRelease.at(-1), false);
  key("keyup");
  assert.deepEqual(calls, ["start", "stop"]);
});

test("press-to-talk submits the final transcript on release and discards cancelled trailing speech", t => {
  const inputs = [], sent = [];
  const voice = createDictation(() => {}, {
    supported: () => true,
    start(_lang, events) {
      inputs.push(events);
      events.listening();
      return { stop() {}, cancel() {} };
    },
  });
  const { key, fire, press, move } = setup(t, voice);
  const detach = voice.attach(text => sent.push(text));
  key("keydown");

  assert.deepEqual(sent, []);
  key("keyup");
  inputs[0].finish("First", null);
  key("keydown");
  key("keyup");
  fire("blur");
  inputs[1].finish("Second", null);
  press(4, { pointerType: "touch" });
  move(4, 150, 40);
  fire("pointerup", { pointerId: 4, clientY: 40 });
  inputs[2].finish("Third", null);
  assert.deepEqual(sent, ["First"]);
  detach();
});

