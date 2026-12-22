# Service installation

These examples assume the repository is checked out at `<INSTALL_DIRECTORY>`. Replace every placeholder with the real local path or host value. Keep secrets out of tracked files and restrict service configuration permissions.

## Linux systemd

The supplied units run `/usr/bin/node` and therefore require a supported Node.js runtime installed at that path. The dashboard unit runs `server.js`; the agent unit runs `agent.js` with a 60 second interval. Install the repository and dependencies first:

```sh
cd <INSTALL_DIRECTORY>
npm ci
sudo install -m 0644 systemd/cloudtop-dashboard.service /etc/systemd/system/
sudo install -m 0644 systemd/cloudtop-agent.service /etc/systemd/system/
```

Edit the copied units' `WorkingDirectory` to `<INSTALL_DIRECTORY>`. Before starting the dashboard, put `MONITOR_USER`, `MONITOR_PASS`, and `AGENT_CREDENTIALS_FILE=/etc/cloudtop-monitor/agents.json` in `/etc/cloudtop-monitor/env`; the app reads this file directly. Create the JSON registry owned by the dashboard service account as an owner-only file (`chmod 600`). The supplied systemd unit runs as root by default; if using `User=`, ensure that account owns the registry and can traverse its parent directory. Use `[]` only when agent reporting is intentionally disabled. Incomplete or malformed configuration prevents startup.

Existing installations must migrate every agent from the old shared Basic credential to an individual `DASHBOARD_AGENT_TOKEN` bound to its `SERVER_NAME` before upgrading; there is no Basic reporting fallback. The dashboard credential pair remains for dashboard users. `ALLOW_UNAUTHENTICATED=true` disables dashboard Basic checks only; report ingestion still requires an agent token.

The supplied agent unit reads `/etc/cloudtop-agent/credentials`. Create a separate protected file on each agent host:

```ini
SERVER_NAME=web-01
DASHBOARD_URL=https://<DASHBOARD_HOST>/api/report
DASHBOARD_AGENT_TOKEN=<TOKEN_FOR_web-01>
INTERVAL_SEC=60
```

Use the identity assigned to this token in the dashboard registry. Keep the file owner-readable only (for example `chmod 600 /etc/cloudtop-agent/credentials`). Service changes take effect after restarting that agent. Manual registry edits take effect after restarting the dashboard.

To manage keys in the browser instead, add `MONITOR_ADMIN_USER` and `MONITOR_ADMIN_PASS` to `/etc/cloudtop-monitor/env` and restart the dashboard. The registry's directory must be writable by the service account and not by group or others. See [Agent key administration](admin.md).

Enable only the services needed on this host:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now cloudtop-dashboard.service
sudo systemctl status cloudtop-dashboard.service
```

For an agent-only host, enable `cloudtop-agent.service` instead. Logs are available with `journalctl -u cloudtop-dashboard -f` or `journalctl -u cloudtop-agent -f`.

## FreeBSD / OPNsense rc.d Python agent

The supplied rc.d script runs `agent.py`, not the Node agent. Install Python 3 and `psutil`, copy `agent.py`, `python_metrics.py` and the rc.d script, then configure the local rc settings:

```sh
cp rc.d/cloudtop_agent /usr/local/etc/rc.d/cloudtop_agent
chmod 755 /usr/local/etc/rc.d/cloudtop_agent
```

In a root-only `/etc/rc.conf.d/cloudtop_agent` file (or the appropriate protected OPNsense override), set:

```sh
cloudtop_agent_enable="YES"
cloudtop_agent_dir="<INSTALL_DIRECTORY>"
cloudtop_agent_server_name="<HOST_NAME>"
cloudtop_agent_dashboard_url="https://<DASHBOARD_HOST>/api/report"
cloudtop_agent_interval_sec="60"
cloudtop_agent_token="<TOKEN_BOUND_TO_HOST_NAME>"
```

The script defaults to `/var/www/html/cloudtop`, `/usr/local/bin/python3`, the system host name, loopback dashboard URL and 60 seconds. Override these when the install differs. Set `cloudtop_agent_token` to the Bearer token whose registry identity matches `cloudtop_agent_server_name`. The `cloudtop_agent_env` setting replaces the assembled environment and must include `DASHBOARD_AGENT_TOKEN`; assignments are exported to the child environment rather than passed as process arguments. Keep config files readable only by administrators.

```sh
service cloudtop_agent start
service cloudtop_agent status
```

This preserves the provided FreeBSD path, but this guide does not claim runtime compatibility beyond syntax and code inspection unless tested on FreeBSD.

## HTTPS deployment

Bind public traffic at a reverse proxy with a valid TLS certificate and proxy to the dashboard over a trusted local network. The application itself serves plain HTTP and does not terminate TLS. Restrict access at the firewall or proxy, especially if dashboard authentication is not enabled. Agents retain HTTPS certificate verification; never send Bearer credentials over remote plain HTTP.
