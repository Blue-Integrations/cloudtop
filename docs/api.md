# HTTP API reference

The Express application serves the dashboard and these JSON endpoints. If both `MONITOR_USER` and `MONITOR_PASS` are configured, the global middleware requires Basic authentication on all routes, including health checks and report submission. With either unset, routes are unauthenticated.

## Routes

| Method and path | Behavior |
| --- | --- |
| `GET /api/health` | Returns `{ ok: true, time }`. |
| `GET /api/stats` | Collects and returns current local host metrics. |
| `POST /api/report` | Accepts a JSON report with a non-empty string `name`; stores the latest record under that name. |
| `GET /api/servers` | Returns latest in-memory reports sorted by name, with `lastSeen` and `stale` (10 minute threshold). |
| `GET /api/snmp-devices` | Returns configured SNMP devices, status and recent rates. |
| `GET /api/snmp-get?name=<TARGET>` | Runs configured-target SNMP checks for common OIDs. |
| `GET /api/snmp-walk?name=<TARGET>&oid=<OID>` | Walks the requested OID for a configured target; default OID is the interface table. |
| `GET /api/snmp-debug` | Returns a text status dump and executes a live SNMP query for every configured target. |

`POST /api/report` accepts `{ name, cpu, memory, disk, load, uptime, network, timestamp }`. The agents send `name` plus these metrics. The parser has a 256 KiB JSON body limit but only validates that `name` is non-empty; individual metric fields are independently retained or set to null. Reports are keyed by arbitrary names and have no expiry or cardinality limit.

Metric units and calculation details are documented in [metric definitions](metrics.md).

The API is not a durable store: process restart clears reports and SNMP history. `/api/snmp-devices` currently includes the configured SNMP community string in each device object; treat it as sensitive.
