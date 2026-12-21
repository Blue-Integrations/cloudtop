# SNMP monitoring

SNMP polling runs in the dashboard process when `SNMP_TARGETS` is set. Install Net-SNMP tools and configure one or more targets on the dashboard host. Separate target definitions with commas:

```ini
SNMP_TARGETS=<NAME>:<HOST_OR_IP>:161:<READ_ONLY_COMMUNITY>[:<IFINDEX>[:use32]]
```

For example, use documentation-only address ranges:

```ini
SNMP_TARGETS=edge-router:192.0.2.10:161:<READ_ONLY_COMMUNITY>:2,access-switch:198.51.100.20:161:<READ_ONLY_COMMUNITY>
```

The named form is `name:host:port:community`, optionally followed by an interface index and `use32`. The implementation also accepts legacy three-field `host:port:community` entries, using the host as the name. Interface index defaults to 1. The `use32` option chooses 32-bit counters; otherwise the app tries 64-bit counters first and falls back to 32-bit counters. SNMPv2c community values cannot contain commas or colons in this format.

The service polls every 60 seconds. Each device poll takes two counter samples 10 seconds apart to calculate bytes per second. Graph history is held in memory and cleared on restart. Use a read-only community and restrict UDP/161 access to the dashboard host; v2c does not encrypt the community or metrics.

## Troubleshooting

Install `snmpget` for normal polling and `snmpwalk` for the walk endpoint. From the dashboard host, find interface indexes with:

```sh
snmpwalk -v2c -c <READ_ONLY_COMMUNITY> <HOST_OR_IP>:161 1.3.6.1.2.1.2.2.1.2
```

Then check `/api/snmp-get?name=<NAME>` and `/api/snmp-walk?name=<NAME>&oid=1.3.6.1.2.1.2.2.1`. These endpoints run subprocesses using argument arrays (no shell), but the requested OID is passed to the SNMP tool. Restrict these debug routes to trusted operators. Device API responses omit configured communities, and subprocess diagnostics are not returned to clients. Communities still appear in subprocess arguments and SNMPv2c sends them unencrypted on the network.

Zero traffic can mean a wrong interface index, unsupported 64-bit counters, no traffic during the sample, or a reachability/community issue. Try the correct interface index and, where appropriate, the `use32` option. A complete OID reference and debug response may reveal device details; avoid sharing it publicly.
