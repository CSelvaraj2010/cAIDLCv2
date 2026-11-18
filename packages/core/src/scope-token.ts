import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * A short-lived grant to one live channel, as the sample's HMAC-signed scope token.
 * The web app signs one after it checks membership; the realtime server only verifies.
 * Format: base64url(JSON claims) "." base64url(HMAC-SHA256 of that first part).
 */
export const SCOPE_TOKEN_SECONDS = 600;

/** An intent's live channel, or a draft's co-editing document (slice 17). */
export const channelSchema = z
  .string()
  .regex(/^intent:[A-Za-z0-9_:-]{1,128}$|^draft:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

export const scopeClaimsSchema = z.object({
  /** Who the token was issued to: a member id, or "operator" before membership lands. */
  sub: z.string().min(1).max(200),
  channel: channelSchema,
  /** The member's display name, for presence. */
  name: z.string().min(1).max(100).optional(),
  /** Expiry, seconds since the epoch. */
  exp: z.number().int().positive(),
});

export type ScopeClaims = z.infer<typeof scopeClaimsSchema>;

function sign(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("base64url");
}

function assertSecret(secret: string): void {
  if (secret.length < 32) {
    throw new Error("The scope token secret must be at least 32 characters");
  }
}

export function signScopeToken(
  input: { sub: string; channel: string; name?: string; ttlSeconds?: number; now?: number },
  secret: string,
): string {
  assertSecret(secret);
  const now = Math.floor((input.now ?? Date.now()) / 1000);
  const claims = scopeClaimsSchema.parse({
    sub: input.sub,
    channel: input.channel,
    ...(input.name ? { name: input.name.slice(0, 100) } : {}),
    exp: now + (input.ttlSeconds ?? SCOPE_TOKEN_SECONDS),
  });
  const body = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

/** The claims of a valid, unexpired token, or undefined. */
export function verifyScopeToken(token: string, secret: string, now = Date.now()): ScopeClaims | undefined {
  assertSecret(secret);
  const parts = token.split(".");
  if (parts.length !== 2) return undefined;
  const [body, signature] = parts as [string, string];
  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  const claims = scopeClaimsSchema.safeParse(parsed);
  if (!claims.success) return undefined;
  if (claims.data.exp * 1000 <= now) return undefined;
  return claims.data;
}
