# Start Cloudtop at boot (systemd)

## Dashboard (central server)

Before starting the dashboard, prepare `/etc/cloudtop-monitor/env` with dashboard credentials and the registry path:

Create protected configuration directories first if needed:

```sh
sudo install -d -m 0700 /etc/cloudtop-monitor /etc/cloudtop-agent
```

```ini
MONITOR_USER=<DASHBOARD_USERNAME>
MONITOR_PASS=<DASHBOARD_PASSWORD>
AGENT_CREDENTIALS_FILE=/etc/cloudtop-monitor/agents.json
```

Create `/etc/cloudtop-monitor/agents.json` as an owner-only JSON array with one record per agent:

```json
[
  {"identity":"web-01","tokenHash":"<64 lowercase SHA-256 hex characters>"}
]
```

Keep both files owner-readable only (`chmod 600`) and owned by the account running the dashboard. The supplied systemd service runs as root by default; if you add `User=`, assign ownership and directory traversal permission to that account. The registry stores hashes, not raw tokens. See the README provisioning example for random token generation and hashing. Use `[]` if agent reporting is intentionally disabled. Old Basic-auth agents cannot report after migration.

Install and start the dashboard:

```sh
sudo install -m 0644 systemd/cloudtop-dashboard.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cloudtop-dashboard.service
sudo systemctl status cloudtop-dashboard.service
```

The dashboard reads `/etc/cloudtop-monitor/env` itself. Registry edits, credential rotation and revocation take effect after restarting the dashboard.

## Agent (on each monitored server)

The supplied unit reads `/etc/cloudtop-agent/credentials`. Create a separate file on each agent host with a token bound to that host identity:

```ini
SERVER_NAME=web-01
DASHBOARD_URL=https://<DASHBOARD_HOST>/api/report
DASHBOARD_AGENT_TOKEN=<TOKEN_FOR_web-01>
INTERVAL_SEC=60
```

Protect it (`chmod 600 /etc/cloudtop-agent/credentials`) and ensure its `SERVER_NAME` exactly matches the registry identity. Install and start:

```sh
sudo install -m 0644 systemd/cloudtop-agent.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cloudtop-agent.service
sudo systemctl status cloudtop-agent.service
```

Changing the token requires updating only that host's credentials file and restarting its agent. Never put raw tokens in the dashboard registry, tracked files, command arguments or URLs.

## Migration from shared Basic agent credentials

Provision one random token and registry hash per existing reporting identity. Update the dashboard registry and every agent's protected environment file before the server upgrade. The new server intentionally rejects Basic credentials on `POST /api/report`; there is no shared-credential fallback. If deployment is coordinated, update the registry, deploy the dashboard, and restart each agent with its token. An agent not yet migrated will receive HTTP 401 and will not report.

`ALLOW_UNAUTHENTICATED=true` affects dashboard routes only. It does not bypass agent Bearer authentication. Remote agent traffic must use HTTPS; Node and Python agents retain certificate verification.
