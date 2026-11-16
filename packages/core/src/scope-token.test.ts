import assert from "node:assert/strict";
import { test } from "node:test";
import { signScopeToken, verifyScopeToken } from "./scope-token.js";

const secret = "s".repeat(40);
const now = Date.UTC(2026, 10, 16, 12, 0, 0);

test("a signed token verifies until it expires, for its own channel", () => {
  const token = signScopeToken({ sub: "operator", channel: "intent:run_abc", now }, secret);
  assert.deepEqual(verifyScopeToken(token, secret, now + 1000), {
    sub: "operator",
    channel: "intent:run_abc",
    exp: Math.floor(now / 1000) + 600,
  });
  assert.equal(verifyScopeToken(token, secret, now + 600_000), undefined, "expired at ten minutes");
});

test("a tampered, re-signed, or malformed token is refused", () => {
  const token = signScopeToken({ sub: "operator", channel: "intent:run_abc", now }, secret);
  const [body, sig] = token.split(".") as [string, string];
  const forged = Buffer.from(JSON.stringify({ sub: "operator", channel: "intent:run_other", exp: 9e9 })).toString("base64url");
  assert.equal(verifyScopeToken(`${forged}.${sig}`, secret, now), undefined);
  assert.equal(verifyScopeToken(token, "t".repeat(40), now), undefined);
  assert.equal(verifyScopeToken(`${body}`, secret, now), undefined);
  assert.equal(verifyScopeToken("a.b.c", secret, now), undefined);
});

test("channels are limited to intents, and short secrets are refused", () => {
  assert.throws(() => signScopeToken({ sub: "x", channel: "space:all", now }, secret));
  assert.throws(() => signScopeToken({ sub: "x", channel: "intent:run_abc", now }, "short"), /32/);
});
