# Security architecture review

This is a read-only review of the current implementation, not a claim that the service is safe to expose publicly. The review did not change authentication or report handling.

## Confirmed current behavior and limitations

- Dashboard authentication is disabled by default. The middleware allows every request when either `MONITOR_USER` or `MONITOR_PASS` is unset. When both are set, one global Basic credential protects the UI and every route, including `POST /api/report`.
- Dashboard users and all reporting agents share the same credential pair (`MONITOR_USER`/`MONITOR_PASS` at the dashboard and `DASHBOARD_USER`/`DASHBOARD_PASS` at agents). There are no per-agent identities or authorization scopes.
- Any client that can reach an unauthenticated instance can submit reports and read monitoring data. Even with Basic auth, any credential holder can submit a report under any `name` and overwrite that server's latest stats: identity is taken from the request body and is not bound to the credential.
- JSON request bodies are limited to 256 KiB. The report validator only insists on a non-empty string name, with no semantic validation for metric values. There is no request rate limiting, name length bound, host count limit or memory expiry; reports under arbitrary distinct names can grow the in-memory map without bound.
- Both agents use their platform's default TLS verification when sending HTTPS requests. The Node agent selects the built-in `https` module without disabling certificate checks. Python `urllib` uses its default verified SSL context. The default URL is HTTP loopback, so credentials are protected by TLS only when an HTTPS URL is configured.
- SNMP debug endpoints are behind the same optional global auth. `snmp-walk` accepts a caller-supplied OID and passes it as a separate argument to `execFile` (no shell expansion). This avoids shell injection; the OID is still not validated. `/api/snmp-devices` returns SNMP community strings directly. SNMP communities are also passed in subprocess arguments, which may be visible to local process inspection, and v2c sends them unencrypted on the network.
- Dashboard and agent credentials can be put in systemd or rc configuration, shell environments, or config files. Environment values and service definitions may be visible to privileged/local process or configuration inspection. The app does not log the Basic header or configured passwords, but shell command lines used to launch agents can expose credentials to local process listings and shell history. Do not place real values in tracked files.

## Small backward-compatible future improvement

Add a separate optional agent credential mechanism while preserving existing Basic-auth deployments: keep `MONITOR_USER`/`MONITOR_PASS` for dashboard users, and allow each agent to present a distinct revocable token mapped to an allowed server name. Accept existing shared Basic credentials during a migration period, then let operators disable that legacy path. Store token hashes in protected configuration, compare credentials safely, and authorize the report name against the token's allowed identity. This allows one agent credential to be revoked without changing dashboard access or every other agent. Also remove `community` from the public SNMP device response as a small independent fix.

## Follow-up priorities

1. Remove SNMP community strings from API output and require authentication or network restrictions for SNMP debug routes.
2. Add server-name binding and separately revocable agent credentials.
3. Bound report names, validate metric shapes/ranges, cap tracked hosts and expire inactive entries.
4. Add rate limiting at the reverse proxy or application boundary and document required HTTPS/network controls.
