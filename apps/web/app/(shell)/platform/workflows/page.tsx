import { membershipLabel } from "@caidlc/core"
import Link from "next/link"
import { redirect } from "next/navigation"
import { FolderIcon } from "lucide-react"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty"
import { ScrollArea } from "@workspace/ui/components/scroll-area"
import { Separator } from "@workspace/ui/components/separator"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table"
import { BlockTypeSelect } from "@/components/block-type-select"
import { ScopeSelect } from "@/components/scope-select"
import { ViewTabs } from "@/components/view-tabs"
import { loadComposer, type ComposerModel, type PlacementRow } from "@/lib/composer"
import { modelQuery, withQuery } from "@/lib/query"
import { requireViewer } from "@/lib/auth"
import { phaseTone } from "@/lib/phase"
import { cn } from "@workspace/ui/lib/utils"

export const dynamic = "force-dynamic"

type Search = Record<string, string | string[] | undefined>

function membershipVariant(membership: PlacementRow["membership"]): "default" | "outline" | "destructive" {
  if (membership === "EXECUTE") {
    return "default"
  }
  if (membership === "SKIP") {
    return "outline"
  }
  return "destructive"
}

function sameBlock(
  selection: ComposerModel["selection"],
  block: { owner: string; type: string; id: string; version: number },
): boolean {
  return (
    selection !== null &&
    selection.owner === block.owner &&
    selection.type === block.type &&
    selection.id === block.id &&
    selection.version === block.version
  )
}

function Status({ title, description }: { title: string; description: string }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FolderIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

function BlockPanel({ model, query }: { model: ComposerModel; query: string }) {
  if (model.body) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="truncate">{model.body.id}</CardTitle>
          <CardDescription>
            {model.body.owner} {model.body.type} version {model.body.version}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-4">
            <p className="truncate font-mono text-xs text-muted-foreground">{model.body.sourcePath}</p>
            <ScrollArea className="h-96 rounded-lg border">
              <pre className="p-4 font-mono text-xs whitespace-pre-wrap break-words">{model.body.text}</pre>
            </ScrollArea>
          </div>
        </CardContent>
        <CardFooter>
          <Button
            variant="link"
            nativeButton={false}
            render={
              <Link
                href={withQuery(query, {
                  id: null,
                  version: null,
                  owner: null,
                  ...(model.view === "library" ? {} : { type: null }),
                })}
              />
            }
          >
            Close
          </Button>
        </CardFooter>
      </Card>
    )
  }
  if (model.bodyMissing) {
    return <Status title="Block not in the catalog" description="That owner, type, id, and version has no stored body." />
  }
  return (
    <Status
      title="No block open"
      description="Open a stage or a library row. The body stays in the catalog until then."
    />
  )
}

function CompositionBoard({ model, query }: { model: ComposerModel; query: string }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ScopeSelect scopeId={model.scopeId} scopeIds={model.scopeIds} query={query} />
        <p className="text-sm text-muted-foreground">
          {model.executeCount} execute, {model.skipCount} skip
        </p>
      </div>
      {model.phases.map((phase) => {
        const execute = phase.placements.filter((row) => row.membership === "EXECUTE").length
        const skip = phase.placements.filter((row) => row.membership === "SKIP").length
        return (
          <Card key={phase.phaseId} className={cn("border-t-4", phaseTone(phase.phaseId).top)}>
            <CardHeader>
              <CardTitle className={cn("flex items-center gap-2 capitalize", phaseTone(phase.phaseId).text)}>
                <span className={cn("size-2.5 rounded-full", phaseTone(phase.phaseId).dot)} aria-hidden />
                {phase.phaseId}
              </CardTitle>
              <CardDescription>
                {execute} execute, {skip} skip
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Stage</TableHead>
                    <TableHead>Position</TableHead>
                    <TableHead>Membership</TableHead>
                    <TableHead>Version</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {phase.placements.map((row) => {
                    const selected = sameBlock(model.selection, {
                      owner: row.blockOwner,
                      type: "stage",
                      id: row.stageId,
                      version: row.blockVersion,
                    })
                    return (
                      <TableRow key={row.stageId} data-state={selected ? "selected" : undefined}>
                        <TableCell>
                          <Link
                            href={withQuery(query, {
                              type: "stage",
                              id: row.stageId,
                              version: String(row.blockVersion),
                              owner: row.blockOwner,
                            })}
                            className="underline-offset-4 hover:underline"
                            aria-current={selected ? "page" : undefined}
                          >
                            {row.stageId}
                          </Link>
                        </TableCell>
                        <TableCell>{row.position}</TableCell>
                        <TableCell>
                          <Badge variant={membershipVariant(row.membership)}>
                            {membershipLabel(row.membership)}
                          </Badge>
                        </TableCell>
                        <TableCell>{row.blockVersion}</TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}

function LibraryBoard({ model, query }: { model: ComposerModel; query: string }) {
  return (
    <div className="flex flex-col gap-4">
      <BlockTypeSelect blockType={model.blockType} blockTypes={model.counts.map((count) => count.type)} query={query} />
      {model.listings.length === 0 ? (
        <Status title={`No ${model.blockType} blocks`} description="This owner has no latest block of that type." />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="capitalize">{model.blockType}</CardTitle>
            <CardDescription>
              {model.listings.length} latest blocks. Open a row to read its body.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Id</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead>Source</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {model.listings.map((block) => {
                  const selected = sameBlock(model.selection, {
                    owner: "SYSTEM",
                    type: block.type,
                    id: block.id,
                    version: block.version,
                  })
                  return (
                    <TableRow key={block.id} data-state={selected ? "selected" : undefined}>
                      <TableCell>
                        <Link
                          href={withQuery(query, {
                            view: "library",
                            type: block.type,
                            id: block.id,
                            version: String(block.version),
                            owner: "SYSTEM",
                          })}
                          className="underline-offset-4 hover:underline"
                          aria-current={selected ? "page" : undefined}
                        >
                          {block.id}
                        </Link>
                      </TableCell>
                      <TableCell>{block.version}</TableCell>
                      <TableCell className="max-w-64 truncate font-mono text-xs text-muted-foreground">
                        {block.sourcePath}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

function Ready({ model }: { model: ComposerModel }) {
  const query = modelQuery(model)
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{model.workflowId}</CardTitle>
          <CardDescription>
            SYSTEM version {model.version}
            {model.latest ? ", latest" : ""}. Commit {model.commit}.
          </CardDescription>
          <CardAction>
            <Badge variant="outline">Read only</Badge>
          </CardAction>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-2">
            {model.counts.map((count) => (
              <Badge
                key={count.type}
                variant={model.view === "library" && model.blockType === count.type ? "default" : "secondary"}
                render={
                  <Link
                    href={withQuery(query, {
                      view: "library",
                      type: count.type,
                      id: null,
                      version: null,
                      owner: null,
                    })}
                  />
                }
              >
                {count.type} {count.count}
              </Badge>
            ))}
          </div>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          {model.ruleRefs.map((rule) => (
            <Badge
              key={`${rule.layer}:${rule.ruleId}`}
              variant="outline"
              render={
                <Link
                  href={withQuery(query, {
                    type: "rule",
                    id: rule.ruleId,
                    version: null,
                    owner: "SYSTEM",
                  })}
                />
              }
            >
              {rule.layer} {rule.ruleId}
            </Badge>
          ))}
        </CardFooter>
      </Card>
      <ViewTabs view={model.view} query={query} />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        {model.view === "library" ? (
          <LibraryBoard model={model} query={query} />
        ) : (
          <CompositionBoard model={model} query={query} />
        )}
        <BlockPanel model={model} query={query} />
      </div>
    </div>
  )
}

export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const viewerPerson = await requireViewer()
  if (!viewerPerson.platformAdmin) redirect("/")
  const params = await searchParams
  const result = await loadComposer(params)
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-medium tracking-tight">Composer</h1>
        <p className="text-sm text-muted-foreground">
          Read-only view of the pinned SYSTEM workflow. Placements stay in phase order.
        </p>
      </header>
      <Separator />
      {result.status === "ready" ? (
        <Ready model={result.model} />
      ) : result.status === "empty" ? (
        <Status title={result.title} description={result.description} />
      ) : (
        <Status title="Catalog unavailable" description={result.message} />
      )}
    </main>
  )
}
