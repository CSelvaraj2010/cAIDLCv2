import { authMode } from "@/lib/auth"
import { redirect } from "next/navigation"

export const dynamic = "force-dynamic"

/** Shown while sign-in is not configured. The app does not open without it. */
export default function SetupPage() {
  if (authMode() !== "unconfigured") redirect("/")
  return (
    <main className="mx-auto max-w-2xl space-y-4 p-6 text-sm">
      <h1 className="text-xl font-semibold">Sign-in is not configured</h1>
      <p>
        cAIDLCv2 signs people in with WorkOS AuthKit. Set these in <code>apps/web/.env.local</code>, then restart the
        web app:
      </p>
      <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
        {`WORKOS_CLIENT_ID=client_...
WORKOS_API_KEY=sk_...
WORKOS_COOKIE_PASSWORD=<32+ random characters>
NEXT_PUBLIC_WORKOS_REDIRECT_URI=http://localhost:3000/callback
CAIDLC_BOOTSTRAP_ADMIN_EMAIL=<your email, made Owner on first sign-in>`}
      </pre>
      <p>
        In the WorkOS dashboard, add <code>http://localhost:3000/callback</code> as a redirect URI and{" "}
        <code>http://localhost:3000/sign-in</code> as the initiate login URI.
      </p>
      <p className="text-muted-foreground">
        For development on one machine only, <code>CAIDLC_AUTH=off</code> runs as a local operator with every role.
      </p>
    </main>
  )
}
