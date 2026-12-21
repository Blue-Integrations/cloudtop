# HTTP API reference

The Express application protects the dashboard and every API route, including `GET /api/health`, with the same HTTP Basic credential. Startup requires both `MONITOR_USER` and `MONITOR_PASS`, unless `ALLOW_UNAUTHENTICATED=true` is explicitly set. Health checks therefore require authentication too.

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

`POST /api/report` accepts `{ name, cpu, memory, disk, load, uptime, network, timestamp }` as sent by the Node and Python agents. Names must be 1–128 characters and match letters, digits, dot, underscore or hyphen (starting with a letter or digit). Required metric objects and numeric values are validated; percentages must be from 0 to 100 and other numeric metrics must be finite and non-negative. Optional timestamps must parse as dates. Disk mount arrays are limited to 256 entries. The JSON request body limit remains 256 KiB. Unknown fields are discarded.

The in-memory identity cap is `MAX_REPORT_IDENTITIES` (default 1000, allowed range 1–10000). Existing identities can still update at capacity; new ones receive HTTP 503. Entries expire after `REPORT_EXPIRY_MS` without a report (default 86400000, 24 hours; allowed range 10 minutes–30 days). Invalid or out-of-range values fail startup. Freshness and expiry use server receipt time, not the report timestamp. Hosts become stale after 10 minutes, so stale entries remain visible until expiry. Expiry runs when reports arrive or the server list is requested.

Disk mount lists are limited to 256 entries, and each filesystem and mount label is bounded to 128 and 1024 characters. CPU brand strings are limited to 256 characters. Nested mount fields are allowlisted.

Metric units and calculation details are documented in [metric definitions](metrics.md).

The API is not a durable store: process restart clears reports and SNMP history. SNMP device responses use explicit fields and never return the configured community. SNMP debug failure responses suppress subprocess diagnostics because those may include command arguments.
