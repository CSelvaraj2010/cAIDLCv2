"use client"

import { useRouter } from "next/navigation"
import { Tabs, TabsList, TabsTrigger } from "@workspace/ui/components/tabs"
import { withQuery } from "@/lib/query"

export function ViewTabs({
  view,
  query,
}: {
  view: "composition" | "library"
  query: string
}) {
  const router = useRouter()
  return (
    <Tabs
      value={view}
      onValueChange={(value) => {
        if (value !== "composition" && value !== "library") {
          return
        }
        router.push(withQuery(query, { view: value === "composition" ? null : "library" }))
      }}
    >
      <TabsList>
        <TabsTrigger value="composition">Composition</TabsTrigger>
        <TabsTrigger value="library">Library</TabsTrigger>
      </TabsList>
    </Tabs>
  )
}
