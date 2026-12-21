# Metric definitions

The JSON response keeps the existing metric fields. Memory now also returns an `available` byte count; all byte values remain bytes in the API.

## Memory

`memory.used` and `memory.usedPercent` use **total minus available memory**, so reclaimable filesystem cache is not counted as consumed. `memory.available` is the OS estimate of memory that applications can use without swapping. `memory.free` remains the immediately free amount reported by the OS, so `used + free` does not necessarily equal `total`. Swap remains separately available as `swapTotal`, `swapUsed`, and `swapFree`; it is not included in the memory percentage.

The Node dashboard and agent use systeminformation's `available` value. On Linux this follows `/proc/meminfo`'s `MemAvailable` estimate. The Python agent uses `psutil.virtual_memory().available`, which uses the platform's available-memory estimate. Unsupported/missing Node availability falls back to free plus buffer/cache. This keeps Node and Python semantics aligned on platforms where both libraries provide an available-memory estimate. FreeBSD runtime behavior was not exercised in this pass.

## CPU

`cpu.cores` is the logical CPU count and `cpu.physicalCores` is the physical core count. The card now labels both values explicitly.

## Disk

`disk.total` and `disk.used` sum the filesystem rows returned by systeminformation. `disk.free` is `disk.total - disk.used`, and `disk.usedPercent` is aggregate used bytes divided by aggregate total bytes. On Linux the library excludes tmpfs/devtmpfs and removes exact duplicate `(filesystem, type, mountpoint)` rows. Distinct bind mounts or multiple filesystems are still included independently. The aggregate can therefore include mounted data volumes as well as `/`, and does not represent root-only utilization. Filesystem reserved blocks mean the aggregate ratio can differ slightly from `df` `Use%`, which is calculated against used plus available blocks rather than the full filesystem size.

The dashboard formats byte values using powers of 1024 and labels them KiB, MiB, GiB and TiB. This differs from some `df -h` displays that use the same binary scaling with shorter K/M/G/T labels. Compare raw byte counts or use the same base when reconciling values.

Individual filesystem utilization, a root-only or per-filesystem view, swap gauges, and disk-specific warning thresholds are follow-up work; this change keeps the current aggregate disk UI.

## Network

Network rates remain bytes per second from the first interface returned by systeminformation. The card allows receive and transmit values to wrap instead of clipping the end of the line.
