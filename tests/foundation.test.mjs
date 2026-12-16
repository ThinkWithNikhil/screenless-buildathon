import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import { generateSystemPrompt, mergeStatements } from "@openuidev/lang-core";
import { identity, verifyIdentity } from "../src/server/access.ts";
import { readInput } from "../src/server/input.ts";
import spec from "../src/generated/spec.json" with { type: "json" };

test("only the owner with a signed, current application assertion is admitted", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const issuer = "https://test.cloudflareaccess.com";
  const owner = "owner@example.test";
  const check = async (claims = {}, key = publicKey, allowed = owner) => {
    const jwt = await new SignJWT({
      type: "app", email: owner, sub: "u1", iss: issuer, aud: ["app1"],
      exp: Math.floor(Date.now() / 1000) + 30, ...claims,
    }).setIssuedAt().setProtectedHeader({ alg: "RS256" }).sign(privateKey);
    return verifyIdentity(jwt, issuer, "app1", allowed, async () => key);
  };
  assert.equal(await check(), "u1");
  assert.equal(await check({ email: "other@example.test" }), null);
  assert.equal(await check({ email: "other@example.test", sub: "u2" }, publicKey, [owner,"other@example.test"]), "u2");
  assert.equal(await check({ email: "third@example.test" }, publicKey, [owner,"other@example.test"]), null);
  assert.equal(await check({ type: "org" }), null);
  for (const claims of [{ aud: "other" }, { iss: "other" }, { exp: 1 }, { sub: undefined }]) {
    await assert.rejects(check(claims));
  }
  await assert.rejects(check({}, (await generateKeyPair("RS256")).publicKey));
  assert.equal(await identity(new Headers({ "cf-access-authenticated-user-email": owner })), null);
});

test("discard client history and metadata and enforce chat bounds", async () => {
  const read = (content, type = "human", threadId = "conv_123") => readInput(new Request("https://example.test", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ threadId, messages: [{ type: "system" }, { type, content, userId: "ignored" }] }),
  }));
  assert.deepEqual(await read("hello"), { threadId: "conv_123", question: "hello" });
  assert.equal(await read("hello", "system"), 400);
  assert.equal(await read("hello", "human", "../other"), 400);
  assert.equal(await read("x".repeat(16001)), 400);
  assert.equal(await read("x".repeat(262145)), 413);
});

test("OpenUI patches preserve siblings and Cloud strips editMode", () => {
  const base = 'root = Card([a, b])\na = Text("Hi")\nb = Text("Stay")';
  assert.equal(mergeStatements(base, 'a = Text("New")'), base.replace("Hi", "New"));
  const { promptOptions, ...library } = spec;
  const prompt = (cloud, editMode) => generateSystemPrompt({
    cloud, library, promptOptions: { ...promptOptions, editMode },
  });
  assert.equal(prompt(true, false), prompt(true, true));
  assert.notEqual(prompt(false, false), prompt(false, true));
});

test("Home context is short and accepted only for a new space", async () => {
  const read = (homeReference, threadId = "__screenless_new__") => readInput(new Request("https://example.test", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ threadId, homeReference, messages: [{ type: "human", content: "Help me prepare" }] }),
  }));
  assert.equal((await read("Review in 8 min")).homeReference, "Review in 8 min");
  assert.equal(await read("Review", "existing_1"), 400);
  for (const value of [null, 10, {}, " ", "x".repeat(641)]) assert.equal(await read(value), 400);
});
