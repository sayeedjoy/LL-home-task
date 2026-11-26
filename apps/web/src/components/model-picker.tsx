import { useState } from "react"
import type { CatalogModel, ModelCatalog, ModelChoice } from "@app/shared"
import { ChevronsUpDownIcon, FlaskConicalIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { formatCost } from "@/lib/format"
import { useModels } from "@/lib/queries"
import { cn } from "@/lib/utils"

/**
 * models.dev logos are monochrome SVGs drawn in black. Rendering them as a CSS
 * mask over `currentColor` makes them follow the theme; an <img> would not.
 */
export function ProviderLogo({
  id,
  url,
  className,
}: {
  id: string
  url: string
  className?: string
}) {
  if (id === "fixture") {
    return <FlaskConicalIcon aria-hidden="true" className={cn("size-4 shrink-0", className)} />
  }
  return (
    <span
      aria-hidden="true"
      className={cn("logo-mask inline-block size-4 shrink-0", className)}
      style={{ maskImage: `url("${url}")`, WebkitMaskImage: `url("${url}")` }}
    />
  )
}

function keyOf(choice: { provider: string; model?: string; id?: string }) {
  return `${choice.provider}::${choice.model ?? choice.id}`
}

function findModel(catalog: ModelCatalog | undefined, choice: ModelChoice | undefined) {
  if (!catalog) return undefined
  const target = choice?.provider && choice.model ? choice : catalog.defaults
  return catalog.models.find((m) => m.provider === target.provider && m.id === target.model)
}

function CostLabel({ model }: { model: CatalogModel }) {
  if (model.provider === "fixture") return <span>offline</span>
  return (
    <span className="tabular-nums">
      {formatCost(model.costIn)}/{formatCost(model.costOut)} per M
    </span>
  )
}

/**
 * Searchable model combobox grouped by provider. `value` undefined means "use
 * the server default"; the trigger then shows the default model.
 */
export function ModelPicker({
  value,
  onChange,
  id,
}: {
  value: ModelChoice | undefined
  onChange: (choice: ModelChoice) => void
  id?: string
}) {
  const [open, setOpen] = useState(false)
  const { data: catalog, isPending, isError } = useModels()

  if (isPending) return <Skeleton className="h-8 w-full" />
  if (isError || !catalog) {
    return (
      <p className="text-sm text-muted-foreground">
        The model list is unavailable. The server default will be used.
      </p>
    )
  }

  const selected = findModel(catalog, value)
  const selectedKey = selected ? keyOf(selected) : undefined
  const isDefault =
    selected?.provider === catalog.defaults.provider && selected.id === catalog.defaults.model

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            id={id}
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className="w-full justify-between font-normal"
          />
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          {selected ? (
            <>
              <ProviderLogo id={selected.lab} url={selected.logoUrl} />
              <span className="truncate">{selected.name}</span>
              {isDefault ? <span className="text-xs text-muted-foreground">default</span> : null}
            </>
          ) : (
            <span className="text-muted-foreground">Choose a model</span>
          )}
        </span>
        <ChevronsUpDownIcon data-icon="inline-end" className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent className="w-(--anchor-width) min-w-80 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search models" />
          <CommandList className="max-h-80">
            <CommandEmpty>No model matches that search.</CommandEmpty>
            {catalog.providers.map((provider) => {
              const models = catalog.models.filter((m) => m.provider === provider.id)
              if (models.length === 0) return null
              return (
                <CommandGroup
                  key={provider.id}
                  heading={
                    <span className="flex items-center gap-2">
                      <ProviderLogo id={provider.id} url={provider.logoUrl} className="size-3.5" />
                      {provider.name}
                      {!provider.configured && provider.keyEnv ? (
                        <span className="ml-auto font-normal">set {provider.keyEnv}</span>
                      ) : null}
                    </span>
                  }
                >
                  {models.map((model) => {
                    const key = keyOf(model)
                    return (
                      <CommandItem
                        key={key}
                        value={key}
                        keywords={[model.name, model.id, model.lab, provider.name]}
                        disabled={!provider.configured}
                        data-checked={key === selectedKey}
                        onSelect={() => {
                          onChange({ provider: model.provider, model: model.id })
                          setOpen(false)
                        }}
                      >
                        <ProviderLogo id={model.lab} url={model.logoUrl} />
                        <span className="min-w-0 flex-1 truncate">{model.name}</span>
                        <span className="text-xs text-muted-foreground">
                          <CostLabel model={model} />
                        </span>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
