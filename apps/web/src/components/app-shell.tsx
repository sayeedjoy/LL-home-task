import type { ReactNode } from "react"
import { Link, Outlet } from "react-router"
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react"

import { useTheme } from "@/components/theme-provider"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

function Wordmark() {
  return (
    <Link
      to="/"
      className="flex items-center gap-2.5 rounded-md text-sm font-semibold tracking-tight outline-offset-4"
    >
      <svg viewBox="0 0 32 32" aria-hidden="true" className="size-6">
        <rect width="32" height="32" rx="7" className="fill-foreground" />
        <rect
          x="7"
          y="14"
          width="18"
          height="6"
          rx="1.5"
          className="fill-highlight"
        />
        <path
          d="M8 9h16M8 24h11"
          strokeWidth="2.5"
          strokeLinecap="round"
          className="stroke-background"
        />
      </svg>
      Extraction review
    </Link>
  )
}

function ThemeSwitch() {
  const { theme, setTheme } = useTheme()
  return (
    <ToggleGroup
      value={[theme]}
      onValueChange={(next) => {
        const value = next[0]
        if (value === "light" || value === "dark" || value === "system")
          setTheme(value)
      }}
      size="sm"
      aria-label="Color theme"
    >
      <ToggleGroupItem value="light" aria-label="Light theme">
        <SunIcon />
      </ToggleGroupItem>
      <ToggleGroupItem value="system" aria-label="Match system theme">
        <MonitorIcon />
      </ToggleGroupItem>
      <ToggleGroupItem value="dark" aria-label="Dark theme">
        <MoonIcon />
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

export function AppShell() {
  return (
    <div className="flex min-h-svh flex-col">
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex h-14 w-full max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <Wordmark />
          <ThemeSwitch />
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-7xl min-w-0 flex-1 flex-col px-4 py-8 sm:px-6 sm:py-10">
        <Outlet />
      </main>
    </div>
  )
}

export function PageHeader({
  title,
  eyebrow,
  media,
  description,
  meta,
  actions,
  children,
}: {
  title: ReactNode
  /** A short label above the title, e.g. the document type. */
  eyebrow?: ReactNode
  /** A tile or icon beside the title block. */
  media?: ReactNode
  description?: ReactNode
  /** Facts about the subject (version, model, dates), aligned with the title. */
  meta?: ReactNode
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-4">
      {children}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          {media}
          <div className="flex min-w-0 flex-col gap-1">
            {eyebrow ? (
              <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {eyebrow}
              </p>
            ) : null}
            <h1 className="text-2xl font-semibold tracking-tight text-balance break-words sm:text-3xl">
              {title}
            </h1>
            {description ? (
              <p className="max-w-prose text-sm text-pretty text-muted-foreground">
                {description}
              </p>
            ) : null}
            {meta ? <div className="mt-2.5">{meta}</div> : null}
          </div>
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {actions}
          </div>
        ) : null}
      </div>
    </div>
  )
}
