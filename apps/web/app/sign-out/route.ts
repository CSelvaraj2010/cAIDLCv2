import { signOut } from "@workos-inc/authkit-nextjs"

/** Ends the WorkOS session and returns to the app's home page (the dashboard's sign-out redirect). */
export async function GET() {
  await signOut()
}
