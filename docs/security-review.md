# Security status

This document records the implemented hardening and the security work still outstanding. Cloudtop remains intended for trusted small deployments behind network controls; these changes do not make it suitable for direct public exposure without HTTPS and operational protections.

## Resolved in CLOUD-SEC-01

- Startup now fails unless both `MONITOR_USER` and `MONITOR_PASS` are configured, or the operator explicitly sets `ALLOW_UNAUTHENTICATED=true`. Basic auth protects the dashboard, health endpoint and every API route.
- SNMP community strings are omitted from API responses. Device responses use explicit fields, and subprocess diagnostics are not returned to clients or included in application error logs.
- Report names, required metric objects, numeric values, timestamps and disk mount structure are validated. Unknown report fields are discarded. Names are limited to 128 permitted characters.
- Report identity storage is bounded by `MAX_REPORT_IDENTITIES` (default 1000). Existing identities continue to update at capacity. Entries expire after `REPORT_EXPIRY_MS` without a report (default 24 hours); the 10-minute stale status remains visible until expiry.
- The existing 256 KiB request body limit is retained.

## Migration and operation

Existing unauthenticated installations must configure both `MONITOR_USER` and `MONITOR_PASS` before upgrading. Set matching `DASHBOARD_USER` and `DASHBOARD_PASS` on each current agent. If the instance is deliberately isolated and unauthenticated, set `ALLOW_UNAUTHENTICATED=true` explicitly. Keep credentials in protected service environment files or service manager secrets, not tracked files. Health checks use the same Basic credentials and must be updated accordingly.

Basic authentication does not provide transport encryption. Remote dashboard and agent traffic must use HTTPS terminated by a reverse proxy with a valid certificate; keep the proxy-to-dashboard link on a trusted network and restrict direct application port access. The application itself serves HTTP.

## Remaining risks and deferred work

- All dashboard users and agents still share one credential. Any credential holder can read monitoring data and submit reports.
- Report names are validated but not bound to credentials. A credential holder can impersonate or overwrite any registered identity. Individual agent credentials, identity binding, authorization separation, rotation and revocation are deferred to CLOUD-AUTH-01.
- SNMPv2c communities remain unencrypted on the network and are passed in `snmpget`/`snmpwalk` process arguments, where privileged or local process inspection may expose them. Use a restricted read-only community, trusted network, and protected configuration file. SNMPv3 is not implemented.
- No application request rate limiter is enabled. A naive per-IP limiter can throttle legitimate agents behind shared NAT or reverse proxies; apply suitable limits at a trusted proxy with agent traffic accounted for.
- The bounded in-memory report store is not durable and clears at restart. Expiry runs on report and server-list requests; an idle process may retain expired entries until the next such request.
- Basic credentials in environment/service configuration may be visible to privileged local users. Agent launch environment and service files require appropriate access controls.
