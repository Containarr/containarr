# v0.64.0

* Added a white Restart button on app details and a Restart action in both app menus. Restart recreates the container with the saved settings.
* Fixed a name conflict that could remove another Docker container when recreating or deleting an app.
* Added MCP permissions for containers, storage, events, and traffic, including container import, logs, resource usage, and Docker cleanup.
* Added MCP tools to inspect, edit, recreate, and delete apps, inspect proxies, retry certificates, delete firewall policies, and check domains and backup settings.
* Added an MCP server at `/mcp` with automatic OAuth client registration and Containarr sign-in to monitor containers, manage apps and proxies, and run backups.
* Added Settings → MCP to copy the server URL, view client IDs and secrets, and revoke clients.
* Added local MCP access through localhost and 127.0.0.1 for clients on the same computer.
* Changed MCP authorization to use the standard login screen when needed, then show the client's requested permissions on a separate page.
* Changed MCP authorization to show Manage, View, or None for each requested area. Manage is selected by default when requested.
* Added MCP permissions for viewing and editing firewall policies and checking for Containarr updates.
* Added MCP tools to search the app store, fetch editable templates, and create apps from templates or custom Docker settings with a separate permission.
* Changed the MCP settings icon to sparkles.
* Removed the close icon from the OAuth client deletion dialog.
* Removed manual MCP client registration from Settings. Clients register automatically through OAuth.
* Fixed a startup loop in Codex after an MCP client was deleted. Codex can now prompt for sign-in again.
* Added sidebar icons and a Settings gear to the MCP permission dialog.
* Added Containarr update installation to MCP when you grant Settings management and the client requests installation access.
* Added MCP tools to create, edit, and delete reverse proxies. The proxy list now shows upstream hosts and ports.

# v0.63.0

* Changed the Admin URL field to appear disabled.
* Added a Docker command and FAQ for resetting the Admin firewall policy to Public after a lockout.
* Changed Admin settings to right-align Save below a divider and omit the saved confirmation message.
* Changed the Admin firewall selector to use the app editor dropdown with policy icons.
* Changed the Admin page domain description to link to Domain settings.
* Added an Admin page with the admin URL and a firewall policy enforced by Traefik.

# v0.62.0

* Changed the Docker build and runtime to Node.js 24.22.1, the latest LTS release.

# v0.61.0

* Fixed the mobile backup form placing Port and Keep Backups inputs beside their labels, and added a backups suffix.
* Changed SFTP backups to remember server host keys automatically, removing the fingerprint field.
* Changed S3 region to an optional override with automatic detection for AWS, Backblaze B2, and Cloudflare R2.
* Added Git, S3, and SFTP backup strategies with destination settings and automatic retention for S3 and SFTP backups.

# v0.60.0

* Fixed failed backup pushes contaminating later attempts by recreating and removing the local Git checkout for every backup.

# v0.59.0

* Added a sortable Backups page table with linked app icons, live selected-volume sizes, warnings above 100 MB with backup-time and Git LFS limit guidance, and per-volume exclusion controls.
* Changed backup volume guidance to appear with the Backed Up Volumes table.
* Fixed the large-volume warning tooltip using an overly wide monospace layout.
* Changed volume archives to use Git LFS while keeping the database and manifest in normal Git.

# v0.58.0

* Changed the Events table to show a maximum of 10 rows per page.
* Added Analytics → Traffic to view the latest 100,000 HTTP requests from Traefik, with persistent logs and a Clear Logs button.
* Changed Traffic logs to exclude Containarr API requests made by the web UI.

# v0.57.0

* Fixed app updates to show "Updating..." inside the disabled Check for Updates button instead of a separate update button.

# v0.56.0

* Fixed the app update button disappearing during an update; it now stays visible, greyed out, and shows "Updating..." until the update finishes.

# v0.55.0

* Added an admin password reset command for Docker exec, with instructions in the README FAQ.

# v0.54.0

* Added project website links beside app categories in the New App registry browser, with an icon indicating they open in a new tab.
* Changed the New App screenshot to show project website links.

# v0.53.0

* Removed automatic backups after configuration changes. Saving backup settings now starts a new interval without running a backup.
* Removed the interval-reset explanation from the Backups page.
* Changed app volumes to a sortable table showing host path, container path, on-demand size calculation, and permissions.
* Added a sortable Include in Backup column to app volumes showing each volume’s saved backup selection.
* Changed app environment variables and devices to matching sortable tables showing names and values, or host paths, container paths, and device permissions.

# v0.52.0

* Added /24 firewall suggestions alongside /16 suggestions for local networks.
* Changed firewall IP ranges to appear in tooltips on hover or keyboard focus.

# v0.51.0

* Added a sortable Memory column to the Containers table, with live usage and an unavailable indicator when memory statistics cannot be read.

# v0.50.0

* Added per-volume “Include in Backup” icon toggles with tooltips and green enabled states when adding or editing apps, with selected user data archived alongside the database.
* Added automatic backups every 6 hours by default, with a configurable interval that persists across restarts. Configuration changes always trigger a backup.

# v0.49.0

* Changed app image update controls to show the status beneath Auto-update and display "Updating..." on the button while applying an update.

# v0.48.0

* Added click-to-upload and drag-and-drop editing on the app page icon, with hover overlays and automatic saving.

# v0.47.0

* Changed the app page to hide image update controls for local image IDs.

# v0.46.0

* Changed host and device file browsing to use a lightweight directory listing instead of starting Node.js for each request.
* Changed New/Edit app path fields to open the file browser only from the folder icon, with a hover state.

# v0.45.0

* Fixed invalid Docker image references being saved and image request or download errors crashing Containarr.
* Changed desktop screenshots to show the current interface and newly added features.

# v0.44.0

* Changed the Add to Home Screen icon to use the iOS logo and padding with a transparent background.
* Changed the changelog to keep staged entries under Next until release.

# v0.43.0

* Added `npm run serve:frontend` to start the frontend development server from the project root with network access enabled.
* Added swipe gestures to open and close the navigation drawer in the iOS Home Screen app when the hamburger menu is visible.

# v0.42.0

* Changed apps with automatic updates enabled to skip update-available notifications.
* Fixed app notifications to open the app’s page and Containarr update notifications to open the Updates page.

# v0.41.0

* Changed the Changelog heading to sit outside the scrollable panel and match the Events page section titles, removing the nested card.

# v0.40.0

* Added an always-visible, scrollable changelog below the update card on the Updates page.
* Added the CONTAINARR_CHANGELOG_URL environment variable to configure the public Markdown changelog URL.

# v0.39.0

* Added an Events page with app and Containarr update history, webhooks, and push notifications.
