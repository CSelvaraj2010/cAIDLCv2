import { toolchainsOf } from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import {
  removeToolchainImageAction,
  saveToolchainImageAction,
  setDefaultToolchainAction,
} from "@/app/(shell)/platform/settings/actions"
import { ActionButton } from "@/components/platform/action-button"
import { PlatformFrame } from "@/components/platform/platform-frame"
import { ActionForm } from "@/components/settings/action-form"
import { platformStore, requirePlatformAdmin, STANDARD_IMAGE } from "@/lib/platform"
import { spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

/** Published toolchain images: the images a space's stages may run in. */
export default async function PlatformEnvironmentsPage() {
  await requirePlatformAdmin()
  const settings = await (await platformStore()).get()
  const toolchains = toolchainsOf(settings, STANDARD_IMAGE)
  const spaces = await (await spaceStore()).overview()
  const usedBy = (id: string) =>
    spaces.filter((space) => (space.toolchain && toolchains.some((item) => item.id === space.toolchain) ? space.toolchain : settings.defaultToolchain) === id)
  return (
    <PlatformFrame tab="environments">
      <p className="text-xs text-muted-foreground">
        Each space picks one in Space settings &gt; Environment; a space that picks none runs the default. Build an image FROM{" "}
        <code>{STANDARD_IMAGE}</code> so the CLIs and stage scripts are there, then add the tools your stacks need. The worker&apos;s
        Docker must be able to pull it. A run keeps the image it started in; withdrawing a toolchain moves its spaces to the default.
      </p>
      <ul className="divide-y rounded-md border">
        {toolchains.map((toolchain) => {
          const isDefault = toolchain.id === settings.defaultToolchain
          const spacesUsing = usedBy(toolchain.id)
          return (
            <li key={toolchain.id} className="flex flex-wrap items-start gap-3 p-3">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{toolchain.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{toolchain.id}</span>
                  {isDefault ? <span className="rounded bg-brand/15 px-1.5 text-[10px] font-semibold text-brand">default</span> : null}
                  {toolchain.id === "standard" ? <span className="text-[10px] text-muted-foreground">built in</span> : null}
                </div>
                <code className="block text-xs">{toolchain.image}</code>
                {toolchain.description ? <p className="text-xs text-muted-foreground">{toolchain.description}</p> : null}
                <p className="text-xs text-muted-foreground">
                  {spacesUsing.length === 0 ? "No space runs it." : `Runs ${spacesUsing.map((space) => space.name).join(", ")}.`}
                </p>
              </div>
              <div className="flex gap-2">
                {!isDefault ? <ActionButton action={setDefaultToolchainAction.bind(null, toolchain.id)} label="Make default" /> : null}
                {toolchain.id !== "standard" ? (
                  <ActionButton action={removeToolchainImageAction.bind(null, toolchain.id)} label="Withdraw" variant="ghost" ariaLabel={`Withdraw ${toolchain.name}`} />
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
      <section className="space-y-2">
        <h2 className="font-semibold">Publish a toolchain</h2>
        <p className="text-xs text-muted-foreground">Publishing an id that exists replaces it.</p>
        <ActionForm action={saveToolchainImageAction} className="grid max-w-2xl gap-2 sm:grid-cols-2">
          <input name="id" placeholder="id, like java-21" required className="h-9 rounded-md border bg-background px-2 font-mono text-xs" aria-label="Toolchain id" />
          <input name="name" placeholder="Name, like Java 21" required className="h-9 rounded-md border bg-background px-2" aria-label="Toolchain name" />
          <input
            name="image"
            placeholder="registry.example.com/team/stage-java:21"
            required
            className="h-9 rounded-md border bg-background px-2 font-mono text-xs sm:col-span-2"
            aria-label="Image reference"
          />
          <input name="description" placeholder="What it adds (optional)" className="h-9 rounded-md border bg-background px-2 sm:col-span-2" aria-label="Description" />
          <div className="sm:col-span-2">
            <Button type="submit">Publish</Button>
          </div>
        </ActionForm>
      </section>
    </PlatformFrame>
  )
}
