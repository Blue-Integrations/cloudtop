# HTTP API reference

Authentication is split by route. The dashboard and every API route except report submission require HTTP Basic dashboard credentials unless `ALLOW_UNAUTHENTICATED=true` is explicitly set. `POST /api/report` always requires a registered agent Bearer credential, even when dashboard access is explicitly unauthenticated.

| Credential | Dashboard and read/debug APIs | `POST /api/report` |
| --- | --- | --- |
| Dashboard Basic credential | Allowed, unless dashboard auth is explicitly disabled | Rejected |
| Registered agent Bearer token | Rejected | Allowed only for its bound identity |
| Missing or invalid credential | Rejected unless dashboard auth is explicitly disabled | Rejected |
| Administrator Basic credential | Rejected unless dashboard auth is explicitly disabled | Rejected |

## Administrative routes

See [agent key administration](admin.md) for setup. These exist only when `MONITOR_ADMIN_USER` and `MONITOR_ADMIN_PASS` are set; otherwise `/admin` returns 404. All require the administrator Basic credential, whatever `ALLOW_UNAUTHENTICATED` says. Dashboard and agent credentials receive 401. Responses carry `Cache-Control: no-store`, and no CORS headers are sent.

| Method and path | Behavior |
| --- | --- |
| `GET /admin/` | Administration page (`/admin` redirects here). |
| `GET /admin/api/session` | `{ user, csrfToken, writable, readOnlyReason? }`. |
| `GET /admin/api/agents` | `{ agents: [{ identity }] }`; never tokens or hashes. |
| `POST /admin/api/agents` | Body `{ "identity": "web-01" }`. 201 with `{ identity, token }`; 409 if it exists. |
| `POST /admin/api/agents/<IDENTITY>/rotate` | 200 with `{ identity, token }`; 404 if unknown. |
| `DELETE /admin/api/agents/<IDENTITY>` | 200 with `{ identity, revoked: true }`; 404 if unknown. |

`POST` and `DELETE` require `Content-Type: application/json` (415 otherwise) and the `X-CSRF-Token` header from the session route; a missing or wrong token, or a browser cross-site request, receives 403. The token changes when the dashboard restarts. A response may include `warning` when a change is active but its durability could not be confirmed. Other errors: 400 invalid identity or body, 409 capacity reached or registry edited outside the dashboard, 500 save failed with nothing changed, 503 registry is read-only.

```sh
# curl prompts for the password, keeping it out of the process list.
curl --user <ADMIN_USER> https://<DASHBOARD_HOST>/admin/api/session
```

The dashboard loads `AGENT_CREDENTIALS_FILE` at startup and replaces it atomically on administrative changes. It must be an owner-only JSON file containing an array such as `[ { "identity": "web-01", "tokenHash": "<64 lowercase SHA-256 hex characters>" } ]`. The file is limited to 256 KiB and 1000 entries; property names must be canonical and unique. Raw tokens are never stored. The credential is a base64url token of at least 32 characters; the server hashes it with SHA-256 and compares fixed-size digests using constant-time comparison. Duplicate identities, duplicate token hashes, duplicate/ambiguous entry fields, invalid hashes, invalid JSON, loose file permissions and unreadable files fail startup. The file owner must be the dashboard service account and its mode must not grant group or other permissions. An empty array is valid and disables agent reporting. Administrative changes apply immediately, including to a report already being received; restart the dashboard to apply manual edits.

## Routes

| Method and path | Behavior |
| --- | --- |
| `GET /api/health` | Returns `{ ok: true, time }`. |
| `GET /api/stats` | Collects and returns current local host metrics. |
| `POST /api/report` | Accepts a validated agent JSON report; stores the latest allowlisted fields under that name. |
| `GET /api/servers` | Returns latest in-memory reports sorted by name, with `lastSeen` and `stale` (10 minute threshold). |
| `GET /api/snmp-devices` | Returns configured SNMP devices, status and recent rates. |
| `GET /api/snmp-get?name=<TARGET>` | Runs configured-target SNMP checks for common OIDs. |
| `GET /api/snmp-walk?name=<TARGET>&oid=<OID>` | Walks the requested OID for a configured target; default OID is the interface table. |
| `GET /api/snmp-debug` | Returns a text status dump and executes a live SNMP query for every configured target. |

`POST /api/report` accepts `{ name, cpu, memory, disk, load, uptime, network, timestamp }` as sent by the Node and Python agents. The authenticated token is bound to exactly one identity, and the report name must match it. Names must be 1–128 characters and match letters, digits, dot, underscore or hyphen (starting with a letter or digit). Required metric objects and numeric values are validated; percentages must be from 0 to 100 and other numeric metrics must be finite and non-negative. Optional timestamps must parse as dates. Disk mount arrays are limited to 256 entries. The JSON request body limit remains 256 KiB. Unknown fields are discarded.

The in-memory identity cap is `MAX_REPORT_IDENTITIES` (default 1000, allowed range 1–10000). Existing identities can still update at capacity; new ones receive HTTP 503. Entries expire after `REPORT_EXPIRY_MS` without a report (default 86400000, 24 hours; allowed range 10 minutes–30 days). Invalid or out-of-range values fail startup. Freshness and expiry use server receipt time, not the report timestamp. Hosts become stale after 10 minutes, so stale entries remain visible until expiry. Expiry runs when reports arrive or the server list is requested.

Disk mount lists are limited to 256 entries, and each filesystem and mount label is bounded to 128 and 1024 characters. Valid mount entries expose `fs`, `mount`, `size` (total bytes), `used` (bytes), and normalized `usePercent`; exact filesystem/mount duplicates are removed and invalid or zero-capacity entries are omitted. Older v1.0.0 agents without mount arrays or swap fields remain accepted. Swap fields are optional non-negative byte counts in `memory.swapTotal`, `memory.swapUsed`, and `memory.swapFree` (available bytes). Incomplete swap triplets are omitted from normalized reports; complete triplets are clamped to total, and zero total represents disabled swap. Existing numeric validation still rejects malformed supplied values. CPU brand strings are limited to 256 characters. Nested mount fields are allowlisted.

Metric units and calculation details are documented in [metric definitions](metrics.md).

The API is not a durable store: process restart clears reports and SNMP history. SNMP device responses use explicit fields and never return the configured community. SNMP debug failure responses suppress subprocess diagnostics because those may include command arguments.
