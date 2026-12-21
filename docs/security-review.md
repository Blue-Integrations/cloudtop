# Security status

This document records the implemented hardening and the security work still outstanding. Cloudtop remains intended for trusted small deployments behind network controls; these changes do not make it suitable for direct public exposure without HTTPS and operational protections.

## Resolved in CLOUD-SEC-01

- Startup now fails unless both `MONITOR_USER` and `MONITOR_PASS` are configured, or the operator explicitly sets `ALLOW_UNAUTHENTICATED=true`. Basic auth protects the dashboard, health endpoint and every API route.
- SNMP community strings are omitted from API responses. Device responses use explicit fields, and subprocess diagnostics are not returned to clients or included in application error logs.
- Report names, required metric objects, numeric values, timestamps and disk mount structure are validated. Unknown report fields are discarded. Names are limited to 128 permitted characters.
- Report identity storage is bounded by `MAX_REPORT_IDENTITIES` (default 1000). Existing identities continue to update at capacity. Entries expire after `REPORT_EXPIRY_MS` without a report (default 24 hours); the 10-minute stale status remains visible until expiry.
- The existing 256 KiB request body limit is retained.

## Resolved in CLOUD-AUTH-01

- Dashboard users authenticate with Basic credentials; agents use individual Bearer credentials. Dashboard credentials cannot submit reports and agent credentials cannot access dashboard, health, metrics, SNMP or diagnostic routes.
- An owner-only JSON registry stores a SHA-256 hash for each agent credential and binds it to one reporting identity. Reports under other names are rejected. Invalid, duplicate, ambiguous or broadly readable registry configuration fails startup.
- Registry edits take effect after a dashboard restart. Replacing one hash revokes its old token and does not require changing unrelated agents. Agent tokens are never logged or echoed in responses.
- Node and Python agents send the token only to the configured report URL and retain normal HTTPS certificate verification.

## Migration and operation

Configure dashboard `MONITOR_USER` and `MONITOR_PASS` together, and set `AGENT_CREDENTIALS_FILE` to a mode-0600 JSON registry before starting the upgraded dashboard. Generate one high-entropy token per agent, store only its SHA-256 hash in the registry, and deliver the raw token to that agent as `DASHBOARD_AGENT_TOKEN`. Set each agent's `SERVER_NAME` to the identity bound to its token. Existing shared Basic agent credentials are not accepted for reports; migrate all agents before upgrading or they will receive HTTP 401. `ALLOW_UNAUTHENTICATED=true` opts out of dashboard authentication only; it never disables agent authentication. Health checks require dashboard Basic auth unless that explicit opt-out is active.

Registry changes require a dashboard restart. To rotate one credential, replace that identity's hash, update that agent's token, and restart the dashboard and that agent. To revoke it, remove its registry entry and restart the dashboard. Keep agent tokens in protected service configuration, never in tracked files.

Basic authentication does not provide transport encryption. Remote dashboard and agent traffic must use HTTPS terminated by a reverse proxy with a valid certificate; keep the proxy-to-dashboard link on a trusted network and restrict direct application port access. The application itself serves HTTP.

## Remaining risks and deferred work

- Agent credentials remain bearer secrets: compromise of one permits submitting reports for that one bound identity until the registry is changed and the dashboard restarted.
- SNMPv2c communities remain unencrypted on the network and are passed in `snmpget`/`snmpwalk` process arguments, where privileged or local process inspection may expose them. Use a restricted read-only community, trusted network, and protected configuration file. SNMPv3 is not implemented.
- No application request rate limiter is enabled. A naive per-IP limiter can throttle legitimate agents behind shared NAT or reverse proxies; apply suitable limits at a trusted proxy with agent traffic accounted for.
- The bounded in-memory report store is not durable and clears at restart. Expiry runs on report and server-list requests; an idle process may retain expired entries until the next such request.
- Dashboard Basic credentials and agent tokens in environment/service configuration may be visible to privileged local users. Agent launch environment and service files require appropriate access controls.
