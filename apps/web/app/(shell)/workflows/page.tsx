import { redirect } from "next/navigation"

/** The Composer moved under Platform; keep its query (view, block) on the way. */
export default async function WorkflowsRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, item)
  }
  const text = params.toString()
  redirect(text ? `/platform/workflows?${text}` : "/platform/workflows")
}
