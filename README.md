# Cloudtop

Cloudtop is a lightweight monitoring dashboard for small fleets. A central Node.js service serves a browser dashboard, collects reports from host agents, and can poll network devices over SNMP. It is intended for trusted, small deployments where operators can provide HTTPS and network access around the service.

**Deployment security:** Cloudtop is intended for private, trusted infrastructure networks. Do not expose the dashboard, administrative interface or agent reporting API directly to the public internet. Use private networking, a VPN or an access-controlled reverse proxy. Require HTTPS for remote access and restrict access to authorized users and reporting agents.

Cloudtop provides basic dashboard authentication, separate administrative credentials and individual agent reporting tokens. These are not a substitute for network-level access controls.

## Features and architecture

- The dashboard process collects local host metrics and serves the static dashboard and JSON API.
- Node.js or Python agents collect metrics from monitored hosts and send JSON reports to the dashboard.
- Optional SNMP polling adds network device traffic graphs.
- Report state and SNMP history live in process memory. A restart clears them; the next report and poll repopulate the view. There is no database or historical archive.

## Supported platforms and requirements

Use Node.js 24 or newer for the dashboard and Node.js agent. Python agent support targets Linux and FreeBSD and requires Python 3 and `psutil`. SNMP polling requires Net-SNMP command line tools (`snmpget`; `snmpwalk` for the walk endpoint). Production systemd units call the host's `/usr/bin/node`; they do not require nvm.

## Quick start

Install nvm using its [official instructions](https://github.com/nvm-sh/nvm#installing-and-updating), then install dependencies and start the dashboard:

```sh
git clone <REPOSITORY_URL>
cd <CHECKOUT_DIRECTORY>
nvm install
nvm use
node --version
npm --version
npm ci
mkdir -p config
cp config/env.example config/env
chmod 600 config/env
printf '[]\n' > config/agents.json
chmod 600 config/agents.json
# Edit config/env: set MONITOR_USER, MONITOR_PASS, and AGENT_CREDENTIALS_FILE=config/agents.json
npm start
```

The empty registry disables agent reports. For a protected dashboard with agents, follow the agent provisioning section to replace it with per-agent token hashes before starting. Open `http://127.0.0.1:3000` and authenticate with the configured dashboard Basic credentials.

## Dashboard installation and configuration

### Container deployment

Build locally with `docker build -t cloudtop:local .`. The Debian 13 compatible Node 24 image includes Net-SNMP (`snmpget`, `snmpwalk`) and `tini`; the application runs as UID/GID 10001. Distroless was evaluated but is not used because supported SNMP functionality requires the distribution Net-SNMP utilities; assembling their runtime dependencies separately would add maintenance risk for this small service. Compose defaults to building `cloudtop:local` locally.

For a local reverse proxy or trusted ingress, copy the examples and protect them:

```sh
mkdir -p deploy/config
cp config/env.example deploy/config/env
printf '[]\n' > deploy/config/agents.json
chmod 600 deploy/config/env deploy/config/agents.json
```

Edit `deploy/config/env` to set dashboard `MONITOR_USER` and `MONITOR_PASS`. The env file and registry must be owned by UID/GID 10001:10001 and have mode 0600 so the container user can read them. Start the local image with:

```sh
sudo chown 10001:10001 deploy/config/env deploy/config/agents.json
sudo chmod 600 deploy/config/env deploy/config/agents.json
docker compose up -d
```

The release workflow is designed to publish versioned Linux/AMD64 images to `ghcr.io/blue-integrations/cloudtop`. No GHCR image or GitHub Release is available from this work yet. After an operator publishes a release, use its exact version in `CLOUDTOP_IMAGE`; set `CLOUDTOP_PULL_POLICY=always` so Compose pulls the published image instead of building the checkout:

```sh
printf 'CLOUDTOP_IMAGE=ghcr.io/blue-integrations/cloudtop:1.2.3\nCLOUDTOP_PULL_POLICY=always\n' >> .env
chmod 600 .env
docker compose pull
docker compose up -d
```

Replace `1.2.3` with an actually published version. See [docs/releasing.md](docs/releasing.md) for release commands, tags, verification and rollback.

Compose mounts the env file read-only at the server-supported `/etc/cloudtop-monitor/env` path. The registry is mounted read-only at `/run/cloudtop/agents.json`; leave it as `[]` for dashboard-only mode. To manage agent keys from the browser, see [Agent key administration](docs/admin.md). The registry must be a regular file with no group or other permissions. For remote agents, provision separate identities and SHA-256 token hashes using the existing agent provisioning instructions; each agent token is bound to exactly one report identity.

The default Compose port binds only to `127.0.0.1:3000`; expose it through a local or trusted reverse proxy configured for HTTPS. Do not publish the dashboard directly to the public internet over HTTP. SNMP is optional: add `SNMP_TARGETS=...` to the mounted env file and ensure the container network can reach intended devices. Communities must be read-only and SNMPv2c sends them unencrypted.

Compose enables a read-only root filesystem, drops all capabilities, disables privilege escalation, and provides a small `/tmp` tmpfs. Its health check reads the mounted dashboard credentials using the same precedence as the server and calls `/api/health` with Basic authentication; credentials are not placed in command arguments or health-check output. `docker compose logs -f` follows logs; `docker compose pull && docker compose up -d` upgrades after updating the image reference. Keep the prior image tag/digest to roll back with `docker compose up -d` after restoring that reference. Dashboard reports and SNMP history are in memory and reset on restart. Container host metrics describe the container environment, so keep host agents independently installed on monitored hosts.

The image is built from a versioned, digest-pinned Node 24 Debian slim base and installs production dependencies with `npm ci`; Docker build context excludes local configuration, credentials, dependencies, tests and development artifacts. CI and the release workflow check AMD64 runtime behavior using the same container smoke harness. Releases publish Linux/AMD64 images.

Install the repository on the dashboard host, select Node 24 with nvm for development or provision a supported system Node runtime for production, then run `npm ci` and `npm start`. The default port is `3000`; `PORT` overrides it. The server listens on `0.0.0.0`.

Configuration is loaded from the first existing file in this order: `<checkout>/config/env`, `<checkout>/config/snmp.env`, `/etc/cloudtop-monitor/env`. Files accept simple `KEY=value` lines and comments beginning with `#`; already-set process environment variables win. Only one file is read. Copy `config/env.example` to one of the supported locations and restrict its permissions because it can contain secrets. Service manager environment values take precedence over file values.

Dashboard variables:

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | HTTP listening port. |
| `MONITOR_USER` | Required* | unset | Username for dashboard Basic authentication. |
| `MONITOR_PASS` | Required* | unset | Password for dashboard Basic authentication. |
| `AGENT_CREDENTIALS_FILE` | Yes | unset | Owner-only JSON registry, max 256 KiB/1000 entries, of per-agent identity and SHA-256 token hashes; `[]` disables reports. |
| `ALLOW_UNAUTHENTICATED` | No | `false` | Must be exactly `true` to permit unauthenticated dashboard access; agent reports still require Bearer credentials. Never affects `/admin`. |
| `MONITOR_ADMIN_USER` | No** | unset | Administrator username for [agent key administration](docs/admin.md). |
| `MONITOR_ADMIN_PASS` | No** | unset | Administrator password, at least 16 characters. |
| `MAX_REPORT_IDENTITIES` | No | `1000` | Maximum distinct in-memory reporting names; accepted range is 1–10000. |
| `REPORT_EXPIRY_MS` | No | `86400000` | Remove identities after 24 hours without a report; accepted range is 10 minutes–30 days so stale status remains visible. |
| `LOCAL_SERVER_NAME` | No | unset | Adds this dashboard host to the reported server list. |
| `SNMP_TARGETS` | No | empty | Comma-separated SNMP target definitions; see [SNMP monitoring](docs/snmp.md). |

`MONITOR_USER` and `MONITOR_PASS` are required together unless `ALLOW_UNAUTHENTICATED=true` is explicitly set. `AGENT_CREDENTIALS_FILE` is always required, including for dashboard-only installations (use an empty JSON array to explicitly disable agent reporting). Invalid, ambiguous or group/world-readable registry files, or files not owned by the dashboard account, prevent startup.

** Set both administrator variables or neither. Both must differ from the dashboard values, and the username cannot contain a colon.

## Agent key administration

Optionally, an administrator with separate credentials can list, register, rotate and revoke agent keys at `/admin/` without restarting the dashboard. It is disabled unless `MONITOR_ADMIN_USER` and `MONITOR_ADMIN_PASS` are set. See [docs/admin.md](docs/admin.md) for setup, operations, migration, persistence, backup and rollback. Container installations must follow its migration steps before using `compose.admin.yaml`.

## Host agents

Agents report once and exit by default. Set `INTERVAL_SEC` to a positive number to keep an agent running and report on that interval. Set `SERVER_NAME` to the displayed host name; otherwise the platform host name is used. `DASHBOARD_URL` defaults to `http://127.0.0.1:3000/api/report`.

### Node.js agent

The Node agent uses the root project dependencies. On an agent host, install the project dependencies with `npm ci` under Node 24, then run:

```sh
set -a
. /etc/cloudtop-agent/credentials
set +a
node agent.js
```

### Python agent

Install Python 3 and `psutil` (either from the OS package manager or in a virtual environment):

```sh
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r requirements-agent.txt
set -a
. /etc/cloudtop-agent/credentials
set +a
python3 agent.py
```

Agent variables are `SERVER_NAME` (host name fallback), `DASHBOARD_URL` (local report URL fallback), `INTERVAL_SEC` (default `0`, one report), and the per-agent `DASHBOARD_AGENT_TOKEN`. The server registry binds each token to exactly one `SERVER_NAME`. Agent tokens use Bearer auth only and cannot read dashboard or SNMP endpoints.

### Provision two agents and rotate one credential

On the dashboard host, generate a separate random token per identity and put only its SHA-256 hash in the protected registry. These commands use Node's built-in crypto on Linux or FreeBSD:

Each token below is generated from 32 cryptographically random bytes (256 bits) and encoded as base64url. `hash_agent_token` hashes the token's exact UTF-8 bytes, matching the server's SHA-256 calculation.

```sh
# Run as the dashboard service owner with write access to /etc/cloudtop-monitor.
umask 077
WEB_TOKEN=$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))")
PYTHON_TOKEN=$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))")
hash_agent_token() {
  printf '%s' "$1" | node -e "let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c).on('end',()=>process.stdout.write(require('node:crypto').createHash('sha256').update(s).digest('hex')))"
}
WEB_HASH=$(hash_agent_token "$WEB_TOKEN")
PYTHON_HASH=$(hash_agent_token "$PYTHON_TOKEN")
cat >/etc/cloudtop-monitor/agents.json <<EOF
[
  {"identity":"web-01","tokenHash":"$WEB_HASH"},
  {"identity":"firewall-01","tokenHash":"$PYTHON_HASH"}
]
EOF
chmod 600 /etc/cloudtop-monitor/agents.json
```

Set `AGENT_CREDENTIALS_FILE=/etc/cloudtop-monitor/agents.json` in the dashboard's protected environment. On each agent host, set its own `SERVER_NAME`, `DASHBOARD_URL` and corresponding `DASHBOARD_AGENT_TOKEN` in a protected service environment file. The identity must exactly match the registry entry. Do not put raw tokens in the registry or source control.

To rotate `web-01`, generate a new random token, replace only its `tokenHash`, update only that agent's `DASHBOARD_AGENT_TOKEN`, then restart the dashboard and that agent. The old token stops working when the dashboard reloads the registry. To revoke the agent, remove its registry entry and restart the dashboard. Manual registry edits take effect only after a dashboard restart; [agent key administration](docs/admin.md) applies changes immediately.

## Services and production deployment

See [Linux systemd and FreeBSD rc.d installation](docs/services.md) for platform-specific service steps. Put the dashboard behind a TLS reverse proxy for remote access. Basic authentication is not encrypted by itself; do not expose it over plain HTTP. See [security considerations](docs/security-review.md) for current trust model limitations.

## Authentication and security

Dashboard Basic auth protects dashboard, health, API and SNMP routes. The optional `/admin` routes use separate administrator credentials. `POST /api/report` instead requires a registered per-agent Bearer token and enforces its bound identity. Dashboard credentials cannot submit reports, and agent tokens cannot read dashboard data. `ALLOW_UNAUTHENTICATED=true` opens dashboard routes only; report ingestion remains authenticated. Existing shared-credential deployments must provision the registry and one token per agent, then coordinate the dashboard and agent upgrade. During cutover, unconverted agents receive HTTP 401; there is no Basic-auth reporting fallback. Basic auth does not encrypt traffic: remote use requires HTTPS at a reverse proxy and trusted proxy-to-app networking. See the [security review](docs/security-review.md) for remaining limitations.

## SNMP monitoring

SNMP is optional and configured on the dashboard host through `SNMP_TARGETS`. Community values are omitted from API output and subprocess diagnostics, but are still passed as subprocess arguments (visible to privileged/local process inspection) and SNMPv2c sends them unencrypted on the network. Use a restricted read-only community and trusted network. See [SNMP monitoring and troubleshooting](docs/snmp.md).

## Troubleshooting

- `npm ci` rejects the runtime: run `nvm install` and `nvm use` in the checkout, then verify `node --version` is 24 or newer.
- An agent report fails: check `DASHBOARD_URL`, DNS/firewall access, dashboard authentication settings and service logs.
- Dashboard has no hosts: confirm the agent uses the `/api/report` endpoint and a stable `SERVER_NAME`; data is not retained after a dashboard restart.
- SNMP devices show down or zero traffic: check interface index, read-only community and UDP reachability using [the SNMP guide](docs/snmp.md).

## Development, checks and contributions

Use the Node version selected by `.nvmrc` (`24`), install exactly from the lockfile with `npm ci`, and run `npm run check`. Python agent syntax can be checked with `python3 -m py_compile agent.py`. CI runs the same checks on Node 24. Please keep changes focused, update relevant documentation, and include regression coverage for behavior changes.

## License

Cloudtop is licensed under the BSD 3-Clause License. See [LICENSE](LICENSE) for the full license text. Copyright (c) 2026 Andrew Lemstrom.

See [API reference](docs/api.md) for routes and response behavior.

See [metric definitions](docs/metrics.md) for memory, CPU, per-filesystem and aggregate disk, swap, and network semantics and unit comparisons. Host cards show per-filesystem used/total capacity with utilization warnings, and swap used/total when enabled.
