import { redirect } from "next/navigation"

/** The Composer moved under Tenant (ADR 0010); keep its query on the way. */
export default async function PlatformWorkflowsMoved({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, item)
  }
  const text = params.toString()
  redirect(text ? `/tenant/workflows?${text}` : "/tenant/workflows")
}
