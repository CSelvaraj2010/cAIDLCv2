import Link from "next/link"
import { FolderIcon, GitForkIcon, LockIcon } from "lucide-react"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@workspace/ui/components/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@workspace/ui/components/empty"
import { ScrollArea } from "@workspace/ui/components/scroll-area"
import { Separator } from "@workspace/ui/components/separator"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table"
import { BlockTypeSelect } from "@/components/block-type-select"
import { ForkButton, ForkEditor } from "@/components/composer/block-actions"
import { WorkflowEditor } from "@/components/composer/workflow-editor"
import { DeleteWorkflowButton, NewWorkflowForm } from "@/components/composer/workflow-list"
import { NewBlockForm, StageEditor } from "@/components/composer/stage-editor"
import { ViewTabs } from "@/components/view-tabs"
import { loadComposer, type ComposerModel } from "@/lib/composer"
import { modelQuery, ownerParam, versionParam, withQuery } from "@/lib/query"
import { requireTenantAdmin } from "@/lib/tenant"

export const dynamic = "force-dynamic"

type Search = Record<string, string | string[] | undefined>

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

function OwnerBadge({ owner, version, scratch = false }: { owner: string; version: number; scratch?: boolean }) {
  return owner !== "SYSTEM" ? (
    <Badge variant="secondary" className="gap-1">
      {scratch ? <>own v{version}</> : <><GitForkIcon /> fork v{version}</>}
    </Badge>
  ) : (
    <Badge variant="outline" className="gap-1">
      <LockIcon /> SYSTEM v{version}
    </Badge>
  )
}

function BlockPanel({ model, query }: { model: ComposerModel; query: string }) {
  // The stage editor's pickers come from the model (slice 49).
  const body = model.body
  const close = withQuery(query, { id: null, version: null, owner: null, ...(model.view === "library" ? {} : { type: null }) })
  if (!body) {
    return model.bodyMissing ? (
      <Status title="Block not in the catalog" description="That owner, type, id, and version has no stored body." />
    ) : null
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="truncate">{body.id}</CardTitle>
        <CardDescription>
          {body.owner === "SYSTEM" ? "SYSTEM" : body.scratch ? "This tenant's" : "Fork"} {body.type} version {body.version}
          {body.owner !== "SYSTEM" && body.basedOn ? `, from SYSTEM v${body.basedOn}` : ""}
          {body.scratch ? ", created from scratch" : ""}
        </CardDescription>
        <CardAction>
          <OwnerBadge owner={body.owner} version={body.version} scratch={body.scratch} />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="truncate font-mono text-xs text-muted-foreground">{body.sourcePath}</p>
        {body.owner !== "SYSTEM" && body.basedOn && body.systemVersion && body.systemVersion > body.basedOn ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            SYSTEM has moved on to v{body.systemVersion}. Revert to take its body.
          </p>
        ) : null}
        {body.stage ? (
          <>
            <StageEditor
              key={`stage:${body.id}:${body.version}`}
              id={body.id}
              version={body.version}
              fields={body.stage.fields}
              prompt={body.stage.prompt}
              phases={model.draft.phases}
              agents={model.agents}
              artifacts={model.artifacts}
              stages={model.stages.map((stage) => stage.id)}
              scopes={model.draft.scopeIds}
              sensors={model.sensors}
            />
            <details className="rounded-lg border p-2">
              <summary className="cursor-pointer text-xs font-medium">Source{body.systemVersion !== null ? " and revert" : ""}</summary>
              <div className="mt-2">
                <ForkEditor key={`${body.id}:${body.version}`} type={body.type} id={body.id} version={body.version} text={body.text} canRevert={body.systemVersion !== null} />
              </div>
            </details>
          </>
        ) : body.editableFork ? (
          <ForkEditor key={`${body.id}:${body.version}`} type={body.type} id={body.id} version={body.version} text={body.text} canRevert={body.systemVersion !== null} />
        ) : (
          <ScrollArea className="h-96 rounded-lg border">
            <pre className="p-4 font-mono text-xs break-words whitespace-pre-wrap">{body.text}</pre>
          </ScrollArea>
        )}
        {body.forkable ? <ForkButton type={body.type} id={body.id} /> : null}
        {body.owner === "SYSTEM" && body.forkVersion ? (
          <p className="text-xs text-muted-foreground">
            SYSTEM blocks are read only. This block has a fork,{" "}
            <Link className="underline underline-offset-4" href={withQuery(query, { owner: "fork", version: String(body.forkVersion) })}>
              version {body.forkVersion}
            </Link>
            , which this tenant&apos;s workflows use.
          </p>
        ) : null}
        {body.owner === "SYSTEM" && !body.forkable && !body.forkVersion ? <p className="text-xs text-muted-foreground">SYSTEM blocks are read only.</p> : null}
      </CardContent>
      <CardFooter>
        <Button variant="link" nativeButton={false} render={<Link href={close} />}>
          Close
        </Button>
      </CardFooter>
    </Card>
  )
}

function LibraryBoard({ model, query }: { model: ComposerModel; query: string }) {
  return (
    <div className="flex flex-col gap-4">
      <BlockTypeSelect blockType={model.blockType} blockTypes={model.counts.map((count) => count.type)} query={query} />
      <NewBlockForm type={model.blockType} scopes={model.draft.scopeIds} />
      {model.listings.length === 0 ? (
        <Status title={`No ${model.blockType} blocks`} description="The catalog has no block of that type." />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="capitalize">{model.blockType}</CardTitle>
            <CardDescription>
              {model.listings.length} blocks as the default workflow resolves them: a fork shadows its SYSTEM block.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Id</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Source</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {model.listings.map((block) => {
                  const selected = model.selection?.type === block.type && model.selection.id === block.id
                  return (
                    <TableRow key={block.id} data-state={selected ? "selected" : undefined}>
                      <TableCell>
                        <Link
                          href={withQuery(query, { view: "library", type: block.type, id: block.id, version: String(block.version), owner: ownerParam(block.owner) })}
                          className="underline-offset-4 hover:underline"
                          aria-current={selected ? "page" : undefined}
                        >
                          {block.id}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <OwnerBadge owner={block.owner} version={block.version} scratch={block.owner !== "SYSTEM" && block.basedOn === null} />
                      </TableCell>
                      <TableCell className="max-w-64 truncate font-mono text-xs text-muted-foreground">{block.sourcePath}</TableCell>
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

/** The tenant's workflows and SYSTEM's (slice 48, as the sample's workflow list): open, start blank, fork, delete. */
function WorkflowList({ model }: { model: ComposerModel }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Workflows</CardTitle>
        <CardDescription>
          SYSTEM aidlc-v2 is read only; saving it makes this tenant&apos;s own versions of it. Start a workflow blank or fork one
          to build another. Spaces choose which workflow their new intents run in Space settings.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Workflow</TableHead>
              <TableHead>Latest</TableHead>
              <TableHead>Origin</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {model.workflows.map((row) => {
              const current = row.workflowId === model.workflowId
              return (
                <TableRow key={row.workflowId} data-state={current ? "selected" : undefined}>
                  <TableCell>
                    <Link
                      href={withQuery("", { workflow: row.workflowId === "aidlc-v2" ? null : row.workflowId })}
                      aria-current={current ? "page" : undefined}
                      className="font-mono text-sm underline-offset-4 hover:underline"
                    >
                      {row.workflowId}
                    </Link>
                    {row.system ? (
                      <Badge variant="outline" className="ml-2 gap-1">
                        <LockIcon /> SYSTEM
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-sm">
                    v{row.latest} · {row.versions} version{row.versions === 1 ? "" : "s"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{row.origin}</TableCell>
                  <TableCell className="text-right">{row.system ? null : <DeleteWorkflowButton workflowId={row.workflowId} />}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        <NewWorkflowForm sources={model.forkSources} />
      </CardContent>
    </Card>
  )
}

function Ready({ model }: { model: ComposerModel }) {
  const at = model.editable ? null : versionParam(model.viewing)
  const query = modelQuery({ ...model, at })
  const panel = <BlockPanel model={model} query={query} />
  const open = model.body !== null || model.bodyMissing
  return (
    <div className="flex flex-col gap-6">
      <WorkflowList model={model} />
      <Card>
        <CardHeader>
          <CardTitle>{model.workflowId}</CardTitle>
          <CardDescription>
            Viewing {model.viewing.label}
            {model.viewing.latest ? " (latest)" : ""}. {model.viewing.detail}.
          </CardDescription>
          <CardAction>
            {model.editable ? (
              <Badge>Editing</Badge>
            ) : (
              <Badge variant="outline">
                <LockIcon /> Read only
              </Badge>
            )}
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {!model.editable ? (
            <p className="text-sm text-muted-foreground">
              Saves start from {model.base.owner === "SYSTEM" ? "SYSTEM" : "saved"} v{model.base.version}.{" "}
              <Link className="underline underline-offset-4" href={withQuery(query, { at: null })}>
                Edit that version
              </Link>
              .
            </p>
          ) : null}
          <nav aria-label="Workflow versions" className="flex flex-wrap gap-1.5">
            {model.versions.map((version) => {
              const current = version.owner === model.viewing.owner && version.version === model.viewing.version
              const isBase = version.owner === model.base.owner && version.version === model.base.version
              return (
                <Badge
                  key={`${version.owner}:${version.version}`}
                  variant={current ? "default" : "outline"}
                  title={version.detail}
                  render={<Link href={withQuery(query, { at: isBase ? null : versionParam(version) })} aria-current={current ? "page" : undefined} />}
                >
                  {version.label}
                  {isBase ? " · edit base" : ""}
                </Badge>
              )
            })}
          </nav>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          {model.counts.map((count) => (
            <Badge
              key={count.type}
              variant={model.view === "library" && model.blockType === count.type ? "default" : "secondary"}
              render={<Link href={withQuery(query, { view: "library", type: count.type, id: null, version: null, owner: null })} />}
            >
              {count.type} {count.count}
            </Badge>
          ))}
        </CardFooter>
      </Card>
      <ViewTabs view={model.view} query={query} />
      {model.view === "library" ? (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_36rem]">
          <LibraryBoard model={model} query={query} />
          {open ? panel : <Status title="No block open" description="Open a row to read its body, fork it, or edit a fork." />}
        </div>
      ) : (
        <div className={open ? "grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_28rem]" : "flex flex-col"}>
          <div className="min-w-0">
            <WorkflowEditor
              key={`${model.viewing.owner}:${model.viewing.version}`}
              workflowId={model.workflowId}
              base={model.base}
              editable={model.editable}
              initial={model.draft}
              stages={model.stages}
              artifacts={model.artifacts}
              rules={model.rules}
              scopeGating={model.scopeGating}
              scopeId={model.scopeId}
              query={query}
            />
          </div>
          {open ? panel : null}
        </div>
      )}
    </div>
  )
}

export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  // The Composer edits the current space's tenant's workflows; its admins (and operators) open it (ADR 0010).
  const { tenant } = await requireTenantAdmin()
  const result = await loadComposer(await searchParams, tenant.id)
  return (
    <main className="flex w-full flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-medium tracking-tight">Composer</h1>
        <p className="text-sm text-muted-foreground">
          {tenant.name}&apos;s workflows. Arrange stages in phase lanes, set EXECUTE or SKIP per scope, and fork blocks to change
          them. Each save is a new version of this tenant&apos;s own; SYSTEM blocks and versions never change, other tenants never see
          these, and a run keeps the version it started on.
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
