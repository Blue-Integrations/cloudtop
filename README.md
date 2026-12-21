# Cloudtop

Cloudtop is a lightweight monitoring dashboard for small fleets. A central Node.js service serves a browser dashboard, collects reports from host agents, and can poll network devices over SNMP. It is intended for trusted, small deployments where operators can provide HTTPS and network access around the service.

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
npm start
```

Open `http://127.0.0.1:3000`. For an agent to report to this instance, configure `DASHBOARD_URL` to `http://<DASHBOARD_HOST>:3000/api/report` and a `SERVER_NAME`.

## Dashboard installation and configuration

Install the repository on the dashboard host, select Node 24 with nvm for development or provision a supported system Node runtime for production, then run `npm ci` and `npm start`. The default port is `3000`; `PORT` overrides it. The server listens on `0.0.0.0`.

Configuration is loaded from the first existing file in this order: `<checkout>/config/env`, `<checkout>/config/snmp.env`, `/etc/cloudtop-monitor/env`. Files accept simple `KEY=value` lines and comments beginning with `#`; already-set process environment variables win. Only one file is read. Copy `config/env.example` to one of the supported locations and restrict its permissions because it can contain secrets. Service manager environment values take precedence over file values.

Dashboard variables:

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | HTTP listening port. |
| `MONITOR_USER` | Required* | unset | Username for the shared dashboard/agent Basic auth credential. |
| `MONITOR_PASS` | Required* | unset | Password for the shared dashboard/agent Basic auth credential. |
| `ALLOW_UNAUTHENTICATED` | No | `false` | Must be exactly `true` to permit unauthenticated operation; use only on isolated development networks. |
| `MAX_REPORT_IDENTITIES` | No | `1000` | Maximum distinct in-memory reporting names; accepted range is 1–10000. |
| `REPORT_EXPIRY_MS` | No | `86400000` | Remove identities after 24 hours without a report; accepted range is 10 minutes–30 days so stale status remains visible. |
| `LOCAL_SERVER_NAME` | No | unset | Adds this dashboard host to the reported server list. |
| `SNMP_TARGETS` | No | empty | Comma-separated SNMP target definitions; see [SNMP monitoring](docs/snmp.md). |

`MONITOR_USER` and `MONITOR_PASS` are required together unless `ALLOW_UNAUTHENTICATED=true` is explicitly set.

## Host agents

Agents report once and exit by default. Set `INTERVAL_SEC` to a positive number to keep an agent running and report on that interval. Set `SERVER_NAME` to the displayed host name; otherwise the platform host name is used. `DASHBOARD_URL` defaults to `http://127.0.0.1:3000/api/report`.

### Node.js agent

The Node agent uses the root project dependencies. On an agent host, install the project dependencies with `npm ci` under Node 24, then run:

```sh
SERVER_NAME=<HOST_NAME> DASHBOARD_URL=https://<DASHBOARD_HOST>/api/report node agent.js
```

### Python agent

Install Python 3 and `psutil` (either from the OS package manager or in a virtual environment):

```sh
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r requirements-agent.txt
SERVER_NAME=<HOST_NAME> DASHBOARD_URL=https://<DASHBOARD_HOST>/api/report python3 agent.py
```

Agent variables are `SERVER_NAME` (host name fallback), `DASHBOARD_URL` (local report URL fallback), `INTERVAL_SEC` (default `0`, one report), `DASHBOARD_USER` and `DASHBOARD_PASS` (optional shared Basic auth credentials). Keep agent and dashboard credentials aligned when Basic auth is enabled.

## Services and production deployment

See [Linux systemd and FreeBSD rc.d installation](docs/services.md) for platform-specific service steps. Put the dashboard behind a TLS reverse proxy for remote access. Basic authentication is not encrypted by itself; do not expose it over plain HTTP. See [security considerations](docs/security-review.md) for current trust model limitations.

## Authentication and security

Authentication is required at startup unless both `MONITOR_USER` and `MONITOR_PASS` are set or `ALLOW_UNAUTHENTICATED=true` is explicitly selected. Basic auth protects the dashboard, health endpoint and all APIs. Existing unauthenticated installs must set credentials in a protected service environment file or deliberately opt out; agents must use matching `DASHBOARD_USER` and `DASHBOARD_PASS` when auth is on. Basic auth does not encrypt traffic: remote use requires HTTPS at a reverse proxy and trusted proxy-to-app networking. See the [security review](docs/security-review.md) for resolved findings and remaining limitations.

## SNMP monitoring

SNMP is optional and configured on the dashboard host through `SNMP_TARGETS`. Community values are omitted from API output and subprocess diagnostics, but are still passed as subprocess arguments (visible to privileged/local process inspection) and SNMPv2c sends them unencrypted on the network. Use a restricted read-only community and trusted network. See [SNMP monitoring and troubleshooting](docs/snmp.md).

## Troubleshooting

- `npm ci` rejects the runtime: run `nvm install` and `nvm use` in the checkout, then verify `node --version` is 24 or newer.
- An agent report fails: check `DASHBOARD_URL`, DNS/firewall access, dashboard authentication settings and service logs.
- Dashboard has no hosts: confirm the agent uses the `/api/report` endpoint and a stable `SERVER_NAME`; data is not retained after a dashboard restart.
- SNMP devices show down or zero traffic: check interface index, read-only community and UDP reachability using [the SNMP guide](docs/snmp.md).

## Development, checks and contributions

Use the Node version selected by `.nvmrc` (`24`), install exactly from the lockfile with `npm ci`, and run `npm run check`. Python agent syntax can be checked with `python3 -m py_compile agent.py`. CI runs the same checks on Node 24. Please keep changes focused, update relevant documentation, and include regression coverage for behavior changes. The project has no declared license; ask the owner before adding one.

See [API reference](docs/api.md) for routes and response behavior.

See [metric definitions](docs/metrics.md) for memory, CPU, disk and network semantics and unit comparisons.
