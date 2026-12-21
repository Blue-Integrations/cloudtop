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

Edit the copied units' `WorkingDirectory` to `<INSTALL_DIRECTORY>`. Before starting the dashboard, configure both `MONITOR_USER` and `MONITOR_PASS` in a protected `EnvironmentFile` or service manager drop-in; startup fails when either is missing. Set matching `DASHBOARD_USER` and `DASHBOARD_PASS` for the agent. Existing unauthenticated installations must migrate before upgrading, or explicitly set `ALLOW_UNAUTHENTICATED=true` only for an isolated instance. The dashboard can read `/etc/cloudtop-monitor/env` as described in the README.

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

In `/etc/rc.conf` or the appropriate OPNsense override file, set:

```sh
cloudtop_agent_enable="YES"
cloudtop_agent_dir="<INSTALL_DIRECTORY>"
cloudtop_agent_server_name="<HOST_NAME>"
cloudtop_agent_dashboard_url="https://<DASHBOARD_HOST>/api/report"
cloudtop_agent_interval_sec="60"
```

The script defaults to `/var/www/html/cloudtop`, `/usr/local/bin/python3`, the system host name, loopback dashboard URL and 60 seconds. Override these when the install differs. Set `cloudtop_agent_user` and `cloudtop_agent_pass` to the dashboard's shared Basic credential. The `cloudtop_agent_env` setting replaces the assembled environment string. Keep config files readable only by administrators.

```sh
service cloudtop_agent start
service cloudtop_agent status
```

This preserves the provided FreeBSD path, but this guide does not claim runtime compatibility beyond syntax and code inspection unless tested on FreeBSD.

## HTTPS deployment

Bind public traffic at a reverse proxy with a valid TLS certificate and proxy to the dashboard over a trusted local network. The application itself serves plain HTTP and does not terminate TLS. Restrict access at the firewall or proxy, especially if dashboard authentication is not enabled. Do not forward agent Basic credentials over HTTP.
