# Changelog

Changes to Cloudtop are recorded here. Versions use SemVer; release tags are documented in [docs/releasing.md](docs/releasing.md).

## Unreleased

## 1.1.0

### Action required before upgrading (all deployments)

**The agent registry file (`AGENT_CREDENTIALS_FILE`) must now be owned by the account that runs the dashboard, or the dashboard will not start.** This applies to native and container installations, whether or not administration is enabled. It must still have no group or other permissions.

- Native: check the owner with `ls -ln <REGISTRY_FILE>`. The supplied systemd unit runs as root.
- Container: the owner must be UID 10001.

### Changes

- Add optional agent key administration at `/admin/`, disabled by default, with separate administrator credentials, CSRF protection and audit logging: list, register, rotate and revoke agents without restarting.
- Persist credential changes atomically in the existing registry format, with an opt-in `compose.admin.yaml` override and a fail-closed registry migration for container installations.
- Show individual filesystem capacity and utilization alongside aggregate disk usage, which now excludes pseudo filesystems and duplicate or zero-capacity rows.
- Add normalized swap utilization with disabled and unavailable states.
- Improve dashboard presentation of metrics and long hostnames.

### Upgrade

1. Record the current image tag or digest (or Git tag), back up the registry, and check its ownership.
2. Upgrade the dashboard: see [image installation and upgrade](docs/releasing.md#image-installation-and-upgrade).
3. Upgrade agents to get the new filesystem and swap figures. Python agents now need `python_metrics.py` beside `agent.py`.
4. To enable administration, follow [agent key administration](docs/admin.md); container installations must run its [migration](docs/admin.md#migration) first.

Cloudtop remains intended for private, trusted networks. Do not expose the dashboard, administrative interface or reporting API directly to the public internet, and require HTTPS for remote access.

### Rollback

Restore the previous image tag or digest. If administration was enabled, read [rollback](docs/admin.md#rollback) first: keep the current checkout and `compose.admin.yaml`, because removing the override without following those steps leaves no agent tokens accepted.

## 1.0.1

- Fix the container image returning HTTP 404 for the authenticated dashboard by installing static assets under `/app/public`.
- Extend the container smoke test to require the authenticated dashboard page.

## 1.0.0

First stable release, preceded by `v1.0.0-rc.1`.

- Require dashboard authentication and a separate token per reporting agent; validate and bound incoming reports. Shared agent credentials are no longer accepted.
- Modernize the Node.js 24 runtime and correct reported metrics.
- Add a hardened container deployment.
- Adopt the BSD 3-Clause License and declare `BSD-3-Clause` in package metadata.
- Add a native GitHub Actions release workflow for validated, versioned Linux/AMD64 GHCR images.
- Add GHCR installation, upgrade, rollback, provenance and release recovery instructions.
