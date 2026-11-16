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

export function BlockTypeSelect({
  blockType,
  blockTypes,
  query,
}: {
  blockType: string
  blockTypes: string[]
  query: string
}) {
  const router = useRouter()
  const items = blockTypes.map((type) => ({ label: type, value: type }))
  return (
    <Select
      items={items}
      value={blockType}
      onValueChange={(value) => {
        if (typeof value !== "string" || value.length === 0) {
          return
        }
        router.push(
          withQuery(query, {
            view: "library",
            type: value,
            id: null,
            version: null,
            owner: null,
          }),
        )
      }}
    >
      <SelectTrigger aria-label="Block type">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>Block type</SelectLabel>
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
