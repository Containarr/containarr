import { useEffect, useRef, useState } from "react"
import Ansi from "ansi-to-react"
import {
  ArrowLeft,
  ArrowUpRight,
  Box,
  CircleAlert,
  Container,
  Download,
  FileUp,
  LoaderCircle,
  Network,
  Pencil,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
  Usb,
  X,
} from "lucide-react"
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom"

import { AppLogo } from "@/components/app-logo"
import { CertificateDetail } from "@/components/certificate-badge"
import { DeleteConfirmDialog } from "@/components/delete-confirm-dialog"
import { EditAppDialog } from "@/components/install-app-dialog"
import { ErrorState } from "@/components/resource-states"
import { SortableTableHeader, type SortDirection } from "@/components/sortable-table-header"
import { StatusBadge } from "@/components/status-badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useApi } from "@/hooks/use-api"
import { apiRequest } from "@/lib/api"
import { getTlsMenuLabel } from "@/lib/tls"
import { getPublicAppUrl } from "@/lib/apps"
import type { AppResource, PolicyResource } from "@/lib/types"

export function AppDetailsPage() {
  const { appId = "" } = useParams()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [iconLoading, setIconLoading] = useState(false)
  const [iconError, setIconError] = useState<string | null>(null)
  const [iconDragging, setIconDragging] = useState(false)
  const iconInput = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState(false)
  const [recreatePrompt, setRecreatePrompt] = useState<AppResource | null>(null)
  const [restarting, setRestarting] = useState(false)
  const [togglingDisabled, setTogglingDisabled] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [volumeSizes, setVolumeSizes] = useState<Record<string, {
    pending: boolean
    size?: number
    error?: string
  }>>({})
  const [volumeSort, setVolumeSort] = useState<{
    key: "hostPath" | "containerPath" | "size" | "permissions" | "includeInBackup"
    direction: SortDirection
  }>({ key: "hostPath", direction: "asc" })
  const [environmentSort, setEnvironmentSort] = useState<{
    key: "name" | "value"
    direction: SortDirection
  }>({ key: "name", direction: "asc" })
  const [deviceSort, setDeviceSort] = useState<{
    key: "hostPath" | "containerPath" | "permissions"
    direction: SortDirection
  }>({ key: "hostPath", direction: "asc" })
  const app = useApi<AppResource>(`/api/v1/app/${appId}`, {
    pollInterval: 1000,
  })
  const domainRequest = useApi<{ domain: string }>("/api/v1/ddns/domain")
  const policies = useApi<Record<string, PolicyResource>>("/api/v1/firewall/policy")

  useEffect(() => {
    if (searchParams.get("edit") === "1" || searchParams.get("policyId")) {
      setEditing(true)
    }
  }, [searchParams])

  if (app.status === "loading") return <DetailsSkeleton />
  if (app.status === "error") {
    return <ErrorState message={app.error} onRetry={app.reload} />
  }

  const resource = app.data
  const sortedEnvironment = Object.entries(resource.dockerEnvironment)
    .map(([name, value]) => ({ name, value }))
    .sort((left, right) => {
      const comparison = left[environmentSort.key].localeCompare(right[environmentSort.key], undefined, { numeric: true, sensitivity: "base" })
      return environmentSort.direction === "asc" ? comparison : -comparison
    })
  const sortedDevices = resource.dockerDevices.map((device, index) => {
    const [hostPath, containerPath = hostPath, mode = "rwm"] = device.split(":")
    const permissions = [
      mode.includes("r") ? "Read" : "",
      mode.includes("w") ? "Write" : "",
      mode.includes("m") ? "Create Device" : "",
    ].filter(Boolean).join(", ") || "None"
    return { device, index, hostPath, containerPath, permissions }
  }).sort((left, right) => {
    const comparison = left[deviceSort.key].localeCompare(right[deviceSort.key], undefined, { numeric: true, sensitivity: "base" })
    return deviceSort.direction === "asc" ? comparison : -comparison
  })
  const sortedVolumes = resource.dockerVolumes.map((volume, index) => {
    const [source, target, mode = "rw"] = volume.split(":")
    const options = mode.split(",")
    const key = JSON.stringify([resource.id, volume])
    return {
      volume,
      index,
      source,
      target,
      key,
      hostPath: target ? source : "—",
      containerPath: target || source,
      size: volumeSizes[key]?.size,
      includeInBackup: resource.backupVolumes.includes(volume),
      permissions: options.includes("ro") || options.includes("r") ? "Read"
        : options.includes("wo") || options.includes("w") ? "Write" : "Read & Write",
    }
  }).sort((left, right) => {
    let comparison
    if (volumeSort.key === "size") {
      // Keep uncalculated sizes last in either direction.
      if (left.size === undefined) return right.size === undefined ? 0 : 1
      if (right.size === undefined) return -1
      comparison = left.size - right.size
    } else if (volumeSort.key === "includeInBackup") {
      comparison = Number(left.includeInBackup) - Number(right.includeInBackup)
    } else {
      comparison = left[volumeSort.key].localeCompare(right[volumeSort.key], undefined, { numeric: true, sensitivity: "base" })
    }
    return volumeSort.direction === "asc" ? comparison : -comparison
  })
  const domain =
    domainRequest.status === "success" ? domainRequest.data.domain : null
  const publicUrl = getPublicAppUrl(resource, domain)
  const state = resource.state
  const normalizedState = state?.toLowerCase() ?? ""
  const live = normalizedState === "running"
  const statusState =
    resource.containerError
    && (!normalizedState || ["dead", "exited", "restarting"].includes(normalizedState))
      ? "error"
      : resource.disabled
        ? "disabled"
        : resource.certificate.status === "error"
          ? "error"
          : ["provisioning", "renewing"].includes(resource.certificate.status)
            ? "provisioning"
            : live
              ? "running"
              : "starting"
  const statusLabel =
    statusState === "error"
      ? "Error"
      : resource.disabled
        ? "Disabled"
        : statusState === "provisioning"
          ? "Provisioning Certificate"
          : statusState === "running"
            ? "Live"
            : "Starting"

  async function uploadIcon(files: FileList | null) {
    if (iconLoading || !files?.length) return
    setIconError(null)
    if (files.length !== 1) {
      setIconError("Choose one image for the app icon.")
      return
    }
    const file = files[0]
    if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) {
      setIconError("Choose a PNG, JPEG, WebP, or GIF image.")
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setIconError("Choose an image smaller than 5 MB.")
      return
    }
    setIconLoading(true)
    const url = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      if (!image.naturalWidth || !image.naturalHeight
        || image.naturalWidth * image.naturalHeight > 16_000_000) {
        throw new Error("Choose an image with no more than 16 million pixels.")
      }
      const scale = Math.min(1, 256 / image.naturalWidth, 256 / image.naturalHeight)
      const canvas = document.createElement("canvas")
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const context = canvas.getContext("2d")
      if (!context) throw new Error("Unable to prepare the icon.")
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      await apiRequest(`/api/v1/app/${resource.id}/logo`, {
        method: "PUT",
        body: JSON.stringify({ logo: canvas.toDataURL("image/png") }),
      })
      app.reload()
    } catch (uploadError) {
      setIconError(uploadError instanceof Error ? uploadError.message : "Unable to update the icon. Try another image.")
    } finally {
      URL.revokeObjectURL(url)
      setIconLoading(false)
    }
  }

  async function deleteApp() {
    setDeleting(true)
    setDeleteError(null)
    try {
      await apiRequest(`/api/v1/app/${resource.id}`, { method: "DELETE" })
      navigate("/apps", { replace: true })
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Delete failed.")
      setDeleting(false)
    }
  }

  async function restart() {
    setRestarting(true)
    setActionError(null)
    try {
      await apiRequest(`/api/v1/app/${resource.id}/recreate`, { method: "POST" })
      app.reload()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Restart failed.")
    } finally {
      setRestarting(false)
    }
  }

  async function toggleDisabled() {
    setTogglingDisabled(true)
    setActionError(null)
    try {
      await apiRequest(`/api/v1/app/${resource.id}/disabled`, {
        method: "PUT",
        body: JSON.stringify({ disabled: !resource.disabled }),
      })
      app.reload()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Action failed.")
    } finally {
      setTogglingDisabled(false)
    }
  }

  return (
    <section>
      <Link
        to="/apps"
        className="mb-6 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        Apps
      </Link>

      <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-start">
        <div className="flex min-w-0 items-center gap-4">
          <input
            ref={iconInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            aria-label="Upload app icon"
            hidden
            disabled={iconLoading}
            onChange={(event) => {
              void uploadIcon(event.target.files)
              event.target.value = ""
            }}
          />
          <button
            type="button"
            aria-label="Change app icon"
            aria-busy={iconLoading}
            disabled={iconLoading}
            onClick={() => iconInput.current?.click()}
            onDragStart={(event) => event.preventDefault()}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return
              event.preventDefault()
              if (!iconLoading) {
                event.dataTransfer.dropEffect = "copy"
                setIconDragging(true)
              }
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setIconDragging(false)
              }
            }}
            onDrop={(event) => {
              event.preventDefault()
              setIconDragging(false)
              void uploadIcon(event.dataTransfer.files)
            }}
            className="group relative block size-14 shrink-0 cursor-pointer overflow-hidden rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait"
          >
            <AppLogo
              appId={resource.hasLogo ? resource.id : undefined}
              logoVersion={resource.logoVersion}
              alt={`${resource.name || "App"} logo`}
              className="size-14"
            />
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 flex items-center justify-center bg-black/60 text-white transition-opacity ${
                iconDragging || iconLoading
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
              }`}
            >
              {iconLoading ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : iconDragging ? (
                <FileUp className="size-4" />
              ) : (
                <Pencil className="size-4" />
              )}
            </span>
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="truncate text-2xl font-semibold tracking-tight">
                {resource.name || "Unnamed app"}
              </h1>
              <StatusBadge state={statusState} label={statusLabel} />
            </div>
            {publicUrl && (
              <a
                href={publicUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-flex max-w-full items-center gap-1 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                <span className="truncate">{publicUrl}</span>
                <ArrowUpRight className="size-3.5 shrink-0" />
              </a>
            )}
          </div>
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              className="border bg-white text-black hover:bg-white/90"
              title="Recreate the container with the saved app settings"
              disabled={resource.disabled || restarting || togglingDisabled || deleting}
              onClick={() => void restart()}
            >
              {restarting ? (
                <LoaderCircle className="mr-2 size-4 animate-spin" />
              ) : (
                <RefreshCw className="mr-2 size-4" />
              )}
              Restart
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={togglingDisabled || restarting}
              onClick={() => void toggleDisabled()}
            >
              {togglingDisabled ? (
                <LoaderCircle className="mr-2 size-4 animate-spin" />
              ) : resource.disabled ? (
                <Power className="mr-2 size-4" />
              ) : (
                <PowerOff className="mr-2 size-4" />
              )}
              {resource.disabled ? "Enable" : "Disable"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={restarting}
              onClick={() => setEditing(true)}
            >
              <Pencil className="mr-2 size-4" />
              Edit
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting || restarting}
              onClick={() => {
                setDeleteError(null)
                setConfirmingDelete(true)
              }}
            >
              {deleting ? (
                <LoaderCircle className="mr-2 size-4 animate-spin" />
              ) : (
                <Trash2 className="mr-2 size-4" />
              )}
              Delete
            </Button>
          </div>
          {actionError && <p className="text-xs text-red-600">{actionError}</p>}
        </div>
      </div>

      {iconError && <p role="alert" className="mt-3 text-sm text-red-600">{iconError}</p>}

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Settings2 className="size-4 text-muted-foreground" />
              Configuration
            </CardTitle>
          </CardHeader>
          <CardContent className="mt-5 grid gap-x-8 gap-y-5 sm:grid-cols-2">
            <Detail label="Subdomain" value={resource.subdomain || "—"} />
            <Detail label="TLS" value={getTlsMenuLabel(resource.tls)} />
            <Detail
              label="Firewall Policy"
              value={
                policies.status === "success"
                  ? policies.data[resource.policyId]?.name ?? "Unknown"
                  : "…"
              }
            />
            <CertificateDetail
              certificate={resource.certificate}
              onRetry={async () => {
                await apiRequest(`/api/v1/app/${resource.id}/certificate/retry`, {
                  method: "POST",
                })
                app.reload()
              }}
            />
            <Detail label="Container Port" value={resource.port ?? "—"} mono />
            <Detail
              label="Network"
              value={resource.dockerNetworkMode === "host"
                ? "Host"
                : resource.dockerNetworks[0]?.name
                  ? `Bridged — ${resource.dockerNetworks[0].name}`
                  : "Bridged — Default"}
            />
            <Detail label="User ID" value={resource.dockerUserId ?? "Default"} mono />
            <Detail label="Group ID" value={resource.dockerGroupId ?? "Default"} mono />
            <Detail label="Privileged" value={resource.dockerPrivileged ? "Yes" : "No"} />
          </CardContent>
        </Card>

        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Container className="size-4 text-muted-foreground" />
              Container
            </CardTitle>
          </CardHeader>
          <CardContent className="mt-5 space-y-5">
            <Detail label="State" value={statusLabel} />
            <Detail
              label="Container ID"
              value={resource.containerId || "Not created"}
              to={resource.containerId ? `/containers/${resource.containerId}` : undefined}
              mono
              truncate
            />
            <div className="min-w-0">
              <p className="text-xs font-medium text-muted-foreground">
                Internal URLs
              </p>
              <div className="mt-1 space-y-1 break-words font-mono text-xs">
                {resource.url ? <p>{resource.url}</p> : null}
                {resource.dockerNetworkMode === "bridge" && resource.dockerNetworks.length > 0 && resource.subdomain && resource.port
                  ? <p>{`http://${resource.subdomain}:${resource.port}`}</p>
                  : null}
                {!resource.url && !(resource.dockerNetworkMode === "bridge" && resource.dockerNetworks.length > 0 && resource.subdomain && resource.port) ? <p>—</p> : null}
              </div>
            </div>
            <Detail label="Image" value={resource.dockerImage} mono />
            {!/^(?:sha256:[a-f0-9]{64}|[a-f0-9]{12,64})$/.test(resource.dockerImage) && (
              <ImageUpdateControls app={resource} onReload={app.reload} />
            )}
          </CardContent>
        </Card>
      </div>

      {resource.containerError && (
        <Card className="mt-4 overflow-hidden border-red-500/30 shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-red-700 dark:text-red-300">
              <CircleAlert className="size-4" />
              Last Container Error
            </CardTitle>
          </CardHeader>
          <CardContent className="mt-5">
            <p className="text-sm text-muted-foreground">
              {resource.containerError.message
                ? resource.containerError.message
                : `Exited with code ${resource.containerError.exitCode} on ${new Intl.DateTimeFormat(undefined, {
                    dateStyle: "medium",
                    timeStyle: "medium",
                  }).format(new Date(resource.containerError.finishedAt))}.`}
            </p>
            {resource.containerError.logs ? (
              <pre className="mt-4 max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-100">
                <Ansi>{resource.containerError.logs}</Ansi>
              </pre>
            ) : !resource.containerError.message ? (
              <p className="mt-4 text-sm text-muted-foreground">
                The container did not write any logs before it exited.
              </p>
            ) : null}
          </CardContent>
        </Card>
      )}

      <div className="mt-4 grid gap-4">
        <Card className="min-w-0 shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Box className="size-4 text-muted-foreground" />
              Environment
            </CardTitle>
          </CardHeader>
          <CardContent className="mt-5">
            {sortedEnvironment.length === 0 ? (
              <p className="text-sm text-muted-foreground">No environment variables configured.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-left text-sm">
                  <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      {([["name", "Name"], ["value", "Value"]] as const).map(([key, label]) => (
                        <SortableTableHeader
                          key={key}
                          label={label}
                          active={environmentSort.key === key}
                          direction={environmentSort.direction}
                          onClick={() => setEnvironmentSort((current) => ({
                            key,
                            direction: current.key === key && current.direction === "asc" ? "desc" : "asc",
                          }))}
                        />
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {sortedEnvironment.map(({ name, value }) => (
                      <tr key={name}>
                        <td className="min-w-40 max-w-96 break-all px-4 py-3 font-mono text-xs">{name}</td>
                        <td className="min-w-48 max-w-96 whitespace-pre-wrap break-all px-4 py-3 font-mono text-xs">{value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
        <Card className="min-w-0 shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Network className="size-4 text-muted-foreground" />
              Volumes
            </CardTitle>
          </CardHeader>
          <CardContent className="mt-5">
            {resource.dockerVolumes.length === 0 ? (
              <p className="text-sm text-muted-foreground">No volumes configured.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-left text-sm">
                  <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      {([
                        ["hostPath", "Host Path"],
                        ["containerPath", "Container Path"],
                        ["size", "Size"],
                        ["permissions", "Permissions"],
                        ["includeInBackup", "Include in Backup"],
                      ] as const).map(([key, label]) => (
                        <SortableTableHeader
                          key={key}
                          label={label}
                          active={volumeSort.key === key}
                          direction={volumeSort.direction}
                          onClick={() => setVolumeSort((current) => ({
                            key,
                            direction: current.key === key && current.direction === "asc" ? "desc" : "asc",
                          }))}
                        />
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {sortedVolumes.map(({ volume, index, source, target, key, hostPath, containerPath, size, permissions, includeInBackup }) => {
                      const calculation = volumeSizes[key]
                      const unit = size === undefined || size < 1024
                        ? 0 : Math.min(Math.floor(Math.log(size) / Math.log(1024)), 4)
                      return (
                        <tr key={`${key}-${index}`}>
                          <td className="min-w-48 max-w-96 break-all px-4 py-3 font-mono text-xs">{hostPath}</td>
                          <td className="min-w-40 max-w-96 break-all px-4 py-3 font-mono text-xs">{containerPath}</td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2 whitespace-nowrap">
                              {size !== undefined && (
                                <span title={`${size.toLocaleString()} bytes`}>
                                  {unit === 0 ? `${size} B` : `${(size / 1024 ** unit).toFixed(unit > 1 ? 1 : 0)} ${["B", "KB", "MB", "GB", "TB"][unit]}`}
                                </span>
                              )}
                              <Button
                                type="button"
                                variant="outline"
                                className="h-8 text-xs"
                                disabled={!target || calculation?.pending}
                                aria-label={`Calculate size of ${source}`}
                                onClick={async () => {
                                  setVolumeSizes((current) => ({ ...current, [key]: { ...current[key], pending: true, error: undefined } }))
                                  try {
                                    const result = await apiRequest<{ size: number }>(`/api/v1/app/${resource.id}/volume/size`, {
                                      method: "POST",
                                      body: JSON.stringify({ volume }),
                                    })
                                    setVolumeSizes((current) => ({ ...current, [key]: { pending: false, size: result.size } }))
                                  } catch (error) {
                                    setVolumeSizes((current) => ({
                                      ...current,
                                      [key]: { pending: false, error: error instanceof Error ? error.message : "Unable to calculate volume size." },
                                    }))
                                  }
                                }}
                              >
                                {calculation?.pending && <LoaderCircle className="mr-1.5 size-3.5 animate-spin" />}
                                {calculation?.pending ? "Calculating…" : "Calculate"}
                              </Button>
                            </div>
                            {calculation?.error && <p role="alert" className="mt-2 max-w-64 break-words text-xs text-red-600 dark:text-red-400">{calculation.error}</p>}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            {permissions}
                          </td>
                          <td className={`whitespace-nowrap px-4 py-3 ${includeInBackup ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}`}>
                            {includeInBackup ? "Yes" : "No"}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
        <Card className="min-w-0 shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Usb className="size-4 text-muted-foreground" />
              Devices
            </CardTitle>
          </CardHeader>
          <CardContent className="mt-5">
            {sortedDevices.length === 0 ? (
              <p className="text-sm text-muted-foreground">No devices configured.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-left text-sm">
                  <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      {([
                        ["hostPath", "Host Path"],
                        ["containerPath", "Container Path"],
                        ["permissions", "Permissions"],
                      ] as const).map(([key, label]) => (
                        <SortableTableHeader
                          key={key}
                          label={label}
                          active={deviceSort.key === key}
                          direction={deviceSort.direction}
                          onClick={() => setDeviceSort((current) => ({
                            key,
                            direction: current.key === key && current.direction === "asc" ? "desc" : "asc",
                          }))}
                        />
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {sortedDevices.map(({ device, index, hostPath, containerPath, permissions }) => (
                      <tr key={`${device}-${index}`}>
                        <td className="min-w-48 max-w-96 break-all px-4 py-3 font-mono text-xs">{hostPath}</td>
                        <td className="min-w-40 max-w-96 break-all px-4 py-3 font-mono text-xs">{containerPath}</td>
                        <td className="whitespace-nowrap px-4 py-3">{permissions}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <EditAppDialog
        open={editing}
        app={{
          ...resource,
          policyId: searchParams.get("policyId") ?? resource.policyId,
        }}
        onClose={() => {
          setEditing(false)
          if (searchParams.has("edit") || searchParams.has("policyId")) {
            setSearchParams({}, { replace: true })
          }
        }}
        onSaved={(saved, dockerPropertiesChanged) => {
          setEditing(false)
          if (searchParams.has("edit") || searchParams.has("policyId")) {
            setSearchParams({}, { replace: true })
          }
          app.reload()
          if (
            dockerPropertiesChanged
            && !saved.disabled
            && saved.containerId
          ) {
            setRecreatePrompt(saved)
          }
        }}
      />
      {recreatePrompt && (
        <RecreateAppDialog
          app={recreatePrompt}
          onClose={() => setRecreatePrompt(null)}
          onComplete={() => {
            setRecreatePrompt(null)
            app.reload()
          }}
        />
      )}
      <DeleteConfirmDialog
        open={confirmingDelete}
        title={`Delete ${resource.name || "app"}?`}
        description="This also removes its container. This action cannot be undone."
        deleting={deleting}
        error={deleteError}
        onCancel={() => {
          setConfirmingDelete(false)
          setDeleteError(null)
        }}
        onConfirm={() => void deleteApp()}
      />
    </section>
  )
}

function ImageUpdateControls({
  app,
  onReload,
}: {
  app: AppResource
  onReload: () => void
}) {
  const [autoUpdate, setAutoUpdate] = useState(app.autoUpdate)
  const [pending, setPending] = useState<"setting" | "checking" | "updating" | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => setAutoUpdate(app.autoUpdate), [app.autoUpdate])

  async function changeAutoUpdate(enabled: boolean) {
    setAutoUpdate(enabled)
    setPending("setting")
    setError(null)
    try {
      await apiRequest(`/api/v1/app/${app.id}/auto-update`, {
        method: "PUT",
        body: JSON.stringify({ enabled }),
      })
      onReload()
    } catch (requestError) {
      setAutoUpdate(!enabled)
      setError(getRequestError(requestError))
    } finally {
      setPending(null)
    }
  }

  async function checkForUpdates(apply = false) {
    setPending(apply ? "updating" : "checking")
    setError(null)
    try {
      await apiRequest(
        `/api/v1/app/${app.id}/update/${apply ? "apply" : "check"}`,
        { method: "POST" }
      )
      onReload()
    } catch (requestError) {
      setError(getRequestError(requestError))
    } finally {
      setPending(null)
    }
  }

  const updating = pending === "updating" || app.imageUpdate.status === "updating"
  const checking = pending === "checking" || app.imageUpdate.status === "checking"
  const busy = pending !== null || checking || updating
  const status = updating
    ? "Updating app…"
    : checking
      ? "Checking for updates…"
      : getImageUpdateStatus(app)

  return (
    <div className="border-t pt-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <label className="flex cursor-pointer items-start gap-2.5">
          <input
            type="checkbox"
            checked={autoUpdate}
            disabled={busy}
            onChange={(event) => void changeAutoUpdate(event.target.checked)}
            className="mt-0.5 size-4 rounded border"
          />
          <span>
            <span className="block text-sm font-medium">Auto-update</span>
            <span
              className={`mt-0.5 block text-xs ${
                error || app.imageUpdate.status === "error"
                  ? "text-red-600 dark:text-red-400"
                  : "text-muted-foreground"
              }`}
            >
              {error || status}
            </span>
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          {!updating && app.imageUpdate.status === "available" && !app.autoUpdate && (
            <Button
              type="button"
              onClick={() => void checkForUpdates(true)}
              disabled={busy}
              className="h-8 disabled:bg-muted disabled:text-muted-foreground"
            >
              <Download className="mr-1.5 size-3.5" />
              Update now
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => void checkForUpdates()}
            disabled={busy}
            className="h-8"
          >
            <RefreshCw
              className={`mr-1.5 size-3.5 ${checking || updating ? "animate-spin" : ""}`}
            />
            {updating ? "Updating..." : checking ? "Checking..." : "Check for Updates"}
          </Button>
        </div>
      </div>
    </div>
  )
}

function getImageUpdateStatus(app: AppResource) {
  const update = app.imageUpdate
  if (update.status === "checking") return "Checking for updates…"
  if (update.status === "updating") return "Updating app…"
  if (update.status === "available") return "An image update is available."
  if (update.status === "error") return update.error || "Update check failed."
  if (update.status === "not_checked") return "Not checked yet."

  const checkedAt = update.checkedAt
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(update.checkedAt))
    : null
  return checkedAt ? `Up to date. Checked ${checkedAt}.` : "Up to date."
}

function getRequestError(error: unknown) {
  return error instanceof Error ? error.message : "Request failed."
}

function RecreateAppDialog({
  app,
  onClose,
  onComplete,
}: {
  app: AppResource
  onClose: () => void
  onComplete: () => void
}) {
  const [recreating, setRecreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !recreating) onClose()
    }

    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onClose, recreating])

  async function recreate() {
    setRecreating(true)
    setError(null)
    try {
      await apiRequest(`/api/v1/app/${app.id}/recreate`, { method: "POST" })
      onComplete()
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "The app could not be restarted."
      )
      setRecreating(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-5"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !recreating) onClose()
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="recreate-app-title"
        aria-describedby="recreate-app-description"
        className="min-w-0 w-full max-w-md rounded-2xl border bg-background p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="recreate-app-title" className="break-words text-lg font-semibold">
              Restart {app.name || "app"}?
            </h2>
            <p
              id="recreate-app-description"
              className="mt-2 text-sm leading-relaxed text-muted-foreground"
            >
              The Docker settings were saved. Restart the app now to apply them?
              The container will be recreated and the app will be unavailable
              briefly.
            </p>
          </div>
          <button
            type="button"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onClose}
            disabled={recreating}
            aria-label="Close dialog"
          >
            <X className="size-4" />
          </button>
        </div>

        {error && <p className="mt-4 text-sm text-red-600">{error}</p>}

        <div className="mt-6 flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={recreating}
          >
            Not now
          </Button>
          <Button
            type="button"
            onClick={() => void recreate()}
            disabled={recreating}
          >
            {recreating ? (
              <LoaderCircle className="mr-2 size-4 animate-spin" />
            ) : (
              <RotateCcw className="mr-2 size-4" />
            )}
            Restart
          </Button>
        </div>
      </div>
    </div>
  )
}

function Detail({
  label,
  mono = false,
  to,
  truncate = false,
  value,
}: {
  label: string
  mono?: boolean
  to?: string
  truncate?: boolean
  value: string | number
}) {
  const valueClassName = `mt-1 break-words text-sm ${
    mono ? "font-mono text-xs" : "font-medium"
  } ${truncate ? "block max-w-full truncate" : ""}`

  return (
    <div className="min-w-0">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {to ? (
        <Link
          to={to}
          title={truncate ? String(value) : undefined}
          className={`${valueClassName} inline-block ${truncate ? "" : "underline-offset-4"} hover:underline`}
        >
          {value}
        </Link>
      ) : (
        <p className={valueClassName}>{value}</p>
      )}
    </div>
  )
}

function DetailsSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-5 w-20" />
      <div className="flex items-center gap-4">
        <Skeleton className="size-16 rounded-2xl" />
        <div className="space-y-2">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-3 w-64" />
        </div>
      </div>
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  )
}
