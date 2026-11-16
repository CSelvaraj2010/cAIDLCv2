"use client"

import { useRouter } from "next/navigation"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select"
import { withQuery } from "@/lib/query"

export function ScopeSelect({
  scopeId,
  scopeIds,
  query,
}: {
  scopeId: string
  scopeIds: string[]
  query: string
}) {
  const router = useRouter()
  const items = scopeIds.map((id) => ({ label: id, value: id }))
  return (
    <Select
      items={items}
      value={scopeId}
      onValueChange={(value) => {
        if (typeof value !== "string" || value.length === 0) {
          return
        }
        router.push(withQuery(query, { scope: value }))
      }}
    >
      <SelectTrigger aria-label="Scope">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>Scope</SelectLabel>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
