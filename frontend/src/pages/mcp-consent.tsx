import { useState } from "react"
import { Activity, Bell, Container, Database, DatabaseBackup, LayoutGrid, LoaderCircle, Settings, ShieldCheck, Waypoints } from "lucide-react"

import { AuthLogo } from "@/components/auth-logo"
import { ErrorState } from "@/components/resource-states"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Select } from "@/components/ui/select"
import { useApi } from "@/hooks/use-api"

type ConsentRequest = { name: string; redirectUri: string; scopes: string[] }

export function McpConsentPage({ username }: { username: string }) {
  const path = `/oauth/authorize${window.location.search}`
  const request = useApi<ConsentRequest>(path)
  const [choices, setChoices] = useState<Record<string, string>>({})

  if (request.status === "error") return <ErrorState message={request.error} onRetry={request.reload} />
  if (request.status === "loading") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-muted/25">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" aria-label="Loading permissions" />
      </main>
    )
  }

  const { name, redirectUri, scopes } = request.data
  const permissions = [
    {
      id: "apps", label: "Apps", icon: LayoutGrid,
      view: "View app settings, resource usage and store templates.",
      manage: [
        scopes.includes("apps") && "Restart, recreate and update apps or retry certificates.",
        scopes.includes("create_apps") && "Create apps.",
        scopes.includes("edit_apps") && "Edit or delete apps and their volumes.",
        (scopes.includes("create_apps") || scopes.includes("edit_apps")) && "Privileged apps can access host files and expose services publicly.",
      ].filter(Boolean).join(" "),
    },
    {
      id: "containers", label: "Containers", icon: Container,
      view: "View containers, import previews, usage and potentially sensitive logs.",
      manage: "Control Docker containers and remove stopped containers. Import requires app creation access. Logs may contain secrets.",
    },
    {
      id: "storage", label: "Storage", icon: Database,
      view: "View volumes, sizes, images and networks.",
      manage: "Inspect Docker storage and remove unused images and networks.",
    },
    {
      id: "proxies", label: "Proxies", icon: Waypoints,
      view: "View proxies, upstream hosts and certificate status.",
      manage: "Manage proxies and retry certificates. Changes can expose services publicly.",
    },
    {
      id: "firewall", label: "Firewall", icon: ShieldCheck,
      view: "View firewall policies and allowed IP addresses.",
      manage: [
        scopes.includes("firewall") && "Create or edit IP allowlists, including admin access.",
        scopes.includes("delete_firewall") && "Delete policies, making affected services public.",
      ].filter(Boolean).join(" "),
    },
    {
      id: "backups", label: "Backups", icon: DatabaseBackup,
      view: "View backup schedule, status, retention and selected volumes.",
      manage: "View backup status and run backups with your saved settings.",
    },
    {
      id: "events", label: "Events", icon: Bell,
      view: "View recent app and Containarr events.",
    },
    {
      id: "traffic", label: "Traffic", icon: Activity,
      view: "View request metadata, response times and traffic totals.",
    },
    {
      id: "settings", label: "Settings", icon: Settings,
      view: "View domains, the Containarr version and update status.",
      manage: scopes.includes("install_updates")
        ? "Check domains and install updates. Installation restarts Containarr."
        : "Check domains and look for Containarr updates.",
    },
  ].map(area => {
    const viewScope = `view_${area.id}`
    const canView = scopes.includes(viewScope)
    const manageScopes = scopes.filter(scope => scope === area.id
      || (area.id === "apps" && ["create_apps", "edit_apps"].includes(scope))
      || (area.id === "firewall" && scope === "delete_firewall")
      || (area.id === "settings" && scope === "install_updates"))
    const level = choices[area.id] ?? (manageScopes.length ? "manage" : "view")
    return { ...area, viewScope, canView, manageScopes, level }
  }).filter(area => area.canView || area.manageScopes.length)

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/25 p-4 sm:p-5">
      <Card className="relative mt-14 w-full max-w-2xl shadow-lg">
        <AuthLogo className="absolute top-0 left-1/2 -translate-x-1/2 -translate-y-1/2" />
        <CardHeader className="px-5 pt-18 text-center sm:px-6">
          <h1 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">
            <bdi>{name}</bdi> would like to access Containarr
          </h1>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">Signed in as {username}</p>
        </CardHeader>
        <CardContent className="px-4 pb-5 pt-5 sm:px-6 sm:pb-6">
          <form method="post" action={path} className="space-y-5 text-sm">
            <fieldset className="min-w-0 rounded-xl border">
              <legend className="sr-only">Requested permissions</legend>
              <div className="divide-y">
                {permissions.map(({ id, label, icon: Icon, view, manage, canView, viewScope, manageScopes, level }) => (
                  <div key={id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-3 py-3 sm:gap-x-4 sm:px-4">
                    <label className="flex items-center gap-2 font-semibold" htmlFor={id}>
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      {label}
                    </label>
                    <Select
                      id={id}
                      aria-describedby={`${id}-description`}
                      value={level}
                      onChange={event => setChoices({ ...choices, [id]: event.target.value })}
                      className="w-28 cursor-pointer sm:row-span-2"
                    >
                      {manageScopes.length > 0 && <option value="manage">Manage</option>}
                      {canView && <option value="view">View</option>}
                      <option value="none">None</option>
                    </Select>
                    <p id={`${id}-description`} className="col-span-2 text-xs leading-relaxed text-muted-foreground sm:col-span-1 sm:pl-6">
                      {level === "manage" ? manage : level === "view" ? view : "No access."}
                    </p>
                    {canView && level !== "none" && <input type="hidden" name="scope" value={viewScope} />}
                    {level === "manage" && manageScopes.map(scope => <input key={scope} type="hidden" name="scope" value={scope} />)}
                  </div>
                ))}
              </div>
            </fieldset>
            <div className="space-y-1.5">
              <p className="text-muted-foreground">Continue only if you trust this callback URL.</p>
              <p className="break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs"><bdi>{redirectUri}</bdi></p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Button type="submit" name="decision" value="deny" variant="outline">Deny</Button>
              <Button type="submit" name="decision" value="allow" disabled={permissions.every(area => area.level === "none")}>Allow</Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </main>
  )
}
