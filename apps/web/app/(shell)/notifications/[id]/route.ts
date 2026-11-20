import { NextResponse } from "next/server"
import { viewer } from "@/lib/auth"
import { notifications } from "@/lib/notifications"

export const dynamic = "force-dynamic"

/** Opening a notification reads it and goes where it points. Only its own person can open it. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  const person = await viewer()
  if (!person || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.redirect(new URL("/notifications", request.url))
  const opened = await (await notifications()).markRead(person.id, id)
  return NextResponse.redirect(new URL(opened?.href ?? "/notifications", request.url))
}
