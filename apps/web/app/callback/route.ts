import { handleAuth } from "@workos-inc/authkit-nextjs"
import { PostgresSpace } from "@caidlc/space"
import { displayName, membership } from "@/lib/auth"
import { pool } from "@/lib/db"

/**
 * WorkOS redirects here after sign-in. Recording the sign-in claims any invite for that email.
 * CAIDLC_BOOTSTRAP_ADMIN_EMAIL becomes platform admin and Owner of the default space, so the
 * first person can get in before anyone can invite them.
 */
export const GET = handleAuth({
  onSuccess: async ({ user }) => {
    const store = await membership()
    const bootstrapEmail = process.env.CAIDLC_BOOTSTRAP_ADMIN_EMAIL
    const bootstrap = bootstrapEmail
      ? { email: bootstrapEmail, spaceId: (await new PostgresSpace(pool()).ensureDefault()).id }
      : undefined
    await store.signIn({ id: user.id, email: user.email, name: displayName(user) }, bootstrap)
  },
})
