import { authkit, handleAuthkitHeaders } from "@workos-inc/authkit-nextjs"
import { NextResponse, type NextRequest } from "next/server"

/**
 * Every page needs a signed-in person, except sign-in itself and the setup page.
 * Without WorkOS settings the app fails closed to /setup, unless CAIDLC_AUTH=off (local development).
 * The proxy reads apps/web/.env.local; see apps/web/README.md.
 */
const open = ["/callback", "/setup", "/sign-in"]

function workosConfigured(): boolean {
  return Boolean(
    process.env.WORKOS_CLIENT_ID &&
      process.env.WORKOS_API_KEY &&
      process.env.WORKOS_COOKIE_PASSWORD &&
      process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI,
  )
}

export default async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname
  if (process.env.CAIDLC_AUTH === "off") {
    return NextResponse.next()
  }
  if (!workosConfigured()) {
    if (path === "/setup") return NextResponse.next()
    if (path.startsWith("/api/")) {
      return NextResponse.json({ error: "Sign-in is not configured" }, { status: 503 })
    }
    return NextResponse.redirect(new URL("/setup", request.url))
  }
  const { session, headers, authorizationUrl } = await authkit(request)
  if (!session.user && !open.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    if (path.startsWith("/api/")) {
      return NextResponse.json({ error: "Sign in first" }, { status: 401 })
    }
    return handleAuthkitHeaders(request, headers, { redirect: authorizationUrl })
  }
  return handleAuthkitHeaders(request, headers)
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
}
