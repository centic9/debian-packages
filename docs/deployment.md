# Deployment

Build the application with `npm ci && npm run build`, then copy the repository
to `/opt/debian-packages` on a host with Node.js 22 or newer, `git`, `dpkg`,
`reprepro`, and the debcraft and sbuild runtime dependencies installed.

Create a dedicated `debian-package-build` user and an environment file at
`/etc/debian-package-build-system.env`. At minimum, set `DATA_DIR`,
`GITHUB_TOKEN` (when GitHub Actions execution is enabled), and
`GITHUB_REPOSITORY`. Set `REPREPRO_SIGN_WITH` to the GPG key ID used to sign
published repository metadata; it is empty by default. Workspaces are retained
by default for debugging; set
`KEEP_WORKSPACES=false` when automatic cleanup is preferred. Keep the file
readable only by the service user.

Install the two unit files from `deploy/`, run `systemctl daemon-reload`, and
enable/start both `debian-package-build-system.service` and
`debian-package-build-system-worker.service`. The worker performs local queue
processing, periodic GitHub Actions synchronization, and queued reprepro
publications.

Use `deploy/nginx.conf` as a starting point for the protected reverse proxy.
The example exposes the application below `/debian-packages/`; replace the
hostname, TLS settings, and password file with site-specific values.

Back up the complete SQLite database, logs, artifacts, workspaces, and
reprepro repositories with `DATA_DIR=/var/lib/debian-package-build-system
scripts/backup.sh /path/to/backup.tar.gz`. Stop the application and worker
before restoring with `scripts/restore.sh`; verify ownership and restart the
services afterward.
