# Metric definitions

The JSON response keeps the existing metric fields. Memory now also returns an `available` byte count; all byte values remain bytes in the API.

## Memory

`memory.used` and `memory.usedPercent` use **total minus available memory**, so reclaimable filesystem cache is not counted as consumed. `memory.available` is the OS estimate of memory that applications can use without swapping. `memory.free` remains the immediately free amount reported by the OS, so `used + free` does not necessarily equal `total`. Swap remains separately available as `swapTotal`, `swapUsed`, and `swapFree`; it is not included in the memory percentage.

The Node dashboard and agent use systeminformation's `available` value. On Linux this follows `/proc/meminfo`'s `MemAvailable` estimate. The Python agent uses `psutil.virtual_memory().available`, which uses the platform's available-memory estimate. Unsupported/missing Node availability falls back to free plus buffer/cache. This keeps Node and Python semantics aligned on platforms where both libraries provide an available-memory estimate. FreeBSD runtime behavior was not exercised in this pass.

## CPU

`cpu.cores` is the logical CPU count and `cpu.physicalCores` is the physical core count. The card now labels both values explicitly.

## Disk

`disk.total`, `disk.used`, `disk.free`, and `disk.usedPercent` are derived from the same normalized persistent mount rows displayed on the dashboard. Rows with missing values or zero capacity are omitted, and duplicate filesystem/mount rows are removed; Python agent duplicates are identified by device and mountpoint. Pseudo filesystems are filtered by both collectors. Distinct bind mounts at different mountpoints remain independent. The aggregate can include mounted data volumes as well as `/`, and does not represent root-only utilization. Filesystem reserved blocks mean the aggregate ratio can differ slightly from `df` `Use%`, which is calculated against used plus available blocks rather than the full filesystem size.

The dashboard formats byte values using powers of 1024 and labels them KiB, MiB, GiB and TiB. This differs from some `df -h` displays that use the same binary scaling with shorter K/M/G/T labels. Compare raw byte counts or use the same base when reconciling values. The dashboard lists valid individual mount rows, shows used/total capacity and calculated utilization, and highlights utilization from 75% (warning) and 90% (high). It omits duplicate `(filesystem, mountpoint)` pairs and rows without positive capacity or valid used bytes. Existing agent collection policies continue to omit pseudo and temporary filesystems where the platform library does so; bind mounts at distinct mountpoints remain distinct.

Swap byte fields are `memory.swapTotal`, `memory.swapUsed` and `memory.swapFree` (available bytes). Incoming reports retain swap data only when all three fields are valid; used and available bytes are clamped to total. A positive total displays used/total and percentage. A zero total means swap is disabled. Missing, incomplete, or malformed fields are unavailable; no percentage is computed for either case. These byte values use the same binary units as disk and memory.

The aggregate disk gauge remains alongside the individual mount list.

## Network

Network rates remain bytes per second from the first interface returned by systeminformation. The card allows receive and transmit values to wrap instead of clipping the end of the line.
