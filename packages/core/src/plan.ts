import { createHash } from "node:crypto";
import { z } from "zod";

/** The methodology core that a run pins. The engine that compiles it stays in that repository. */
export const PLAN_REPOSITORY = "https://github.com/awslabs/aidlc-workflows";

export const planFileSchema = z.object({
  path: z.string().min(1),
  body: z.string(),
});

export type PlanFile = z.infer<typeof planFileSchema>;

/** Content hash of one block body. The catalog stores the body once under this digest. */
export function bodyDigest(body: string): string {
  return `sha256:${createHash("sha256").update(body, "utf8").digest("hex")}`;
}

/** Digest of the loaded plan bytes. Path order does not change the result. */
export function planDigest(files: readonly PlanFile[]): string {
  const hash = createHash("sha256");
  const sorted = [...files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  for (const file of sorted) {
    hash.update(file.path, "utf8");
    hash.update("\0");
    hash.update(String(Buffer.byteLength(file.body, "utf8")));
    hash.update("\0");
    hash.update(file.body, "utf8");
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

export const planPinSchema = z
  .object({
    repository: z.literal(PLAN_REPOSITORY),
    commit: z.string().regex(/^[0-9a-f]{40}$/),
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    files: z.array(planFileSchema).min(1),
  })
  .superRefine((pin, ctx) => {
    const paths = new Set<string>();
    for (const [index, file] of pin.files.entries()) {
      if (paths.has(file.path)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate plan path ${file.path}`,
          path: ["files", index, "path"],
        });
      }
      paths.add(file.path);
    }
    if (planDigest(pin.files) !== pin.digest) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Plan digest does not match the loaded files",
        path: ["digest"],
      });
    }
  });

export type PlanPin = z.infer<typeof planPinSchema>;
