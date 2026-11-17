import { getSignInUrl } from "@workos-inc/authkit-nextjs"
import { redirect } from "next/navigation"

/** The WorkOS "Initiate login URI": sends the browser to AuthKit's hosted sign-in. */
export async function GET() {
  redirect(await getSignInUrl())
}
