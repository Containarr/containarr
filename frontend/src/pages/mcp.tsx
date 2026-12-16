import { useState } from "react"
import { Check, Copy, Eye, EyeOff, Trash2 } from "lucide-react"
import { DeleteConfirmDialog } from "@/components/delete-confirm-dialog"
import { PageHeader } from "@/components/page-header"
import { ErrorState } from "@/components/resource-states"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { useApi } from "@/hooks/use-api"
import { apiRequest } from "@/lib/api"

const areas = ["Apps", "Containers", "Storage", "Proxies", "Firewall", "Backups", "Events", "Traffic", "Settings"]

type McpClient = {
  id: string
  name: string
  dynamic: boolean
  authMethod: string
  scope: string
  redirectUris: string[]
  createdAt: string
  authorizedAt: string | null
  authorizedScope: string | null
}

export function McpPage() {
  const mcp = useApi<{ url: string; clients: McpClient[] }>("/api/v1/mcp", { pollInterval: 5000 })
  const [deleting, setDeleting] = useState<McpClient | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null)

  if (mcp.status === "error") return <ErrorState message={mcp.error} onRetry={mcp.reload} />

  return (
    <section className="max-w-3xl">
      <PageHeader title="MCP" description="Connect AI assistants to Containarr using the Model Context Protocol." />
      {mcp.status === "success" ? (
        <>
          <Card className="mt-8">
            <CardContent className="space-y-2 pt-5">
              <h2 className="text-sm font-medium">Server URL</h2>
              <CopyValue label="server URL" value={mcp.data.url} />
              <p className="text-sm text-muted-foreground">Paste this URL into your MCP client and review the requested permissions in your browser. Clients that support OAuth registration appear here automatically.</p>
            </CardContent>
          </Card>

          <h2 className="mb-4 mt-8 font-semibold">OAuth clients</h2>
          {error && !deleting && <p role="alert" className="mb-4 text-sm text-destructive">{error}</p>}
          <Card className="divide-y">
            {!mcp.data.clients.length && <p className="p-5 text-sm text-muted-foreground">No clients registered yet.</p>}
            {mcp.data.clients.map(client => {
              const scopes = (client.authorizedScope ?? client.scope).split(" ")
              const access = areas.flatMap(label => {
                const id = label.toLowerCase()
                if (id === "apps" && (scopes.includes("create_apps") || scopes.includes("edit_apps"))) {
                  return [
                    scopes.includes("apps") && "Manage apps",
                    scopes.includes("create_apps") && "Create apps",
                    scopes.includes("edit_apps") && "Edit and delete apps",
                  ].filter(Boolean)
                }
                if (id === "firewall" && scopes.includes("delete_firewall")) {
                  return scopes.includes("firewall") ? "Manage and delete firewall policies" : "Delete firewall policies"
                }
                if (id === "settings" && scopes.includes("install_updates")) return "Check domains and install Containarr updates"
                if (id === "settings" && scopes.includes("settings")) return "Check domains and look for updates"
                if (scopes.includes(id) || (scopes.includes("manage") && ["apps", "proxies", "backups"].includes(id))) {
                  return `Manage ${id}`
                }
                if (scopes.includes(`view_${id}`) || (["apps", "proxies", "backups", "settings"].includes(id) && (scopes.includes("read") || scopes.includes("manage")))) {
                  return `View ${id}`
                }
                return []
              }).join(", ")
              return (
                <article key={client.id} className="min-w-0 space-y-4 p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="break-all font-medium"><bdi>{client.name}</bdi></h3>
                        <Badge variant="outline">{client.authorizedAt ? `Last connected ${new Date(client.authorizedAt).toLocaleDateString()}` : "Not connected yet"}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {client.dynamic ? "Automatically registered" : "Manually registered"} on {new Date(client.createdAt).toLocaleDateString()}
                        {" · "}{access}
                      </p>
                    </div>
                    <Button variant="ghost" className="size-9 shrink-0 p-0 text-muted-foreground hover:text-destructive"
                      title="Delete client" aria-label={`Delete ${client.name}`}
                      onClick={() => { setError(null); setDeleting(client) }}>
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  <dl className="grid min-w-0 gap-2 text-sm sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <dt className="text-muted-foreground">Client ID</dt>
                    <dd><CopyValue label="client ID" value={client.id} /></dd>
                    <dt className="text-muted-foreground">Client secret</dt>
                    <dd className="flex min-w-0 items-center gap-1">
                      {client.authMethod === "none" ? <span>None (public client)</span> : (
                        <>
                          {secret?.id === client.id
                            ? <CopyValue label="client secret" value={secret.value} />
                            : <span className="font-mono tracking-wider">••••••••••••</span>}
                          <Button variant="ghost" className="size-8 shrink-0 p-0" disabled={busy}
                            aria-label={secret?.id === client.id ? "Hide client secret" : "Show client secret"}
                            onClick={async () => {
                              if (secret?.id === client.id) return setSecret(null)
                              setError(null)
                              setBusy(true)
                              try {
                                const data = await apiRequest<{ secret: string }>(`/api/v1/mcp/clients/${client.id}/secret`, { method: "POST" })
                                setSecret({ id: client.id, value: data.secret })
                              } catch (error) {
                                setError(error instanceof Error ? error.message : "Unable to load secret.")
                              } finally {
                                setBusy(false)
                              }
                            }}>
                            {secret?.id === client.id ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                          </Button>
                        </>
                      )}
                    </dd>
                    {client.redirectUris.length > 0 && (
                      <>
                        <dt className="text-muted-foreground">{client.redirectUris.length > 1 ? "Callback URLs" : "Callback URL"}</dt>
                        <dd className="break-all font-mono text-xs">{client.redirectUris.map((uri, index) => <div key={index}><bdi>{uri}</bdi></div>)}</dd>
                      </>
                    )}
                  </dl>
                </article>
              )
            })}
          </Card>
          <DeleteConfirmDialog hideCloseButton open={Boolean(deleting)} title="Delete OAuth client?"
            description={`Deleting ${deleting?.name} immediately revokes its access. It will need to register again.`}
            deleting={busy} error={error} onCancel={() => { setDeleting(null); setError(null) }}
            onConfirm={async () => {
              if (!deleting) return
              setBusy(true)
              setError(null)
              try {
                await apiRequest(`/api/v1/mcp/clients/${deleting.id}`, { method: "DELETE" })
                setSecret(null)
                setDeleting(null)
                mcp.reload()
              } catch (error) {
                setError(error instanceof Error ? error.message : "Unable to delete client.")
              } finally {
                setBusy(false)
              }
            }} />
        </>
      ) : <p className="mt-8 text-sm text-muted-foreground">Loading MCP settings…</p>}
    </section>
  )
}

function CopyValue({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button type="button" className="flex min-w-0 items-center gap-2 rounded text-left font-mono text-xs hover:underline"
      aria-label={`Copy ${label}`} title={copied ? "Copied" : `Copy ${label}`}
      onClick={async event => {
        const element = event.currentTarget
        try {
          await navigator.clipboard.writeText(value)
        } catch {
          const range = document.createRange()
          range.selectNodeContents(element.firstElementChild!)
          window.getSelection()?.removeAllRanges()
          window.getSelection()?.addRange(range)
          if (!document.execCommand("copy")) return
        }
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      }}>
      <span className="break-all">{value}</span>
      {copied ? <Check className="size-3.5 shrink-0" /> : <Copy className="size-3.5 shrink-0 text-muted-foreground" />}
    </button>
  )
}
