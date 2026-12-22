# Changelog

Changes to Cloudtop are recorded here. Versions use SemVer; release tags are documented in [docs/releasing.md](docs/releasing.md).

## Unreleased

- Add optional agent key administration at `/admin/` with separate administrator credentials, CSRF protection and audit logging: list, register, rotate and revoke agents without restarting.
- Persist credential changes atomically in the existing registry format, with an opt-in `compose.admin.yaml` override and a fail-closed registry migration for container installations.
- Require the agent registry file to be owned by the dashboard service account.
- Show individual filesystem capacity and utilization while retaining aggregate disk usage; add normalized swap utilization and disabled/unavailable states.
- Adopt the BSD 3-Clause License and declare `BSD-3-Clause` in package metadata.
- Add a native GitHub Actions release workflow for validated, versioned Linux/AMD64 GHCR images.
- Add GHCR installation, upgrade, rollback, provenance and release recovery instructions.

## 1.0.1

- Fix the container image returning HTTP 404 for the authenticated dashboard by installing static assets under `/app/public`.
- Extend the container smoke test to require the authenticated dashboard page.
