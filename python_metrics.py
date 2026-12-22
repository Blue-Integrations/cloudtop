"""Small, platform-neutral metric normalization helpers for the Python agent."""

import math

def normalize_memory(total, free, available):
    """Return available-aware memory values in bytes and percent.

    ``free`` preserves the OS-reported immediately free amount. ``used`` is
    total minus available, so reclaimable cache is not treated as consumed.
    """
    total_bytes = max(0, int(total))
    free_bytes = min(total_bytes, max(0, int(free)))
    available_bytes = min(total_bytes, max(free_bytes, int(available)))
    used_bytes = max(0, total_bytes - available_bytes)
    used_percent = round(used_bytes / total_bytes * 100, 2) if total_bytes else 0
    return {
        "total": total_bytes,
        "used": used_bytes,
        "free": free_bytes,
        "available": available_bytes,
        "usedPercent": used_percent,
    }


def normalize_swap(total, used, available):
    values = (total, used, available)
    if any(not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0 for value in values):
        return None
    if total == 0:
        return {"total": 0, "used": 0, "available": 0, "usedPercent": None, "disabled": True}
    used = min(total, used)
    return {"total": total, "used": used, "available": min(total, available),
            "usedPercent": round(used / total * 100, 2), "disabled": False}


def normalize_filesystems(rows):
    """Deduplicate filesystem rows by device and mountpoint, then aggregate."""
    mounts = []
    seen = set()
    for row in rows:
        device, mountpoint = row.get("device"), row.get("mountpoint")
        size, used = row.get("size"), row.get("used")
        key = (device, mountpoint)
        if key in seen or not isinstance(mountpoint, str) or not isinstance(size, (int, float)) or size <= 0 or not isinstance(used, (int, float)) or not math.isfinite(size) or not math.isfinite(used) or used < 0:
            continue
        seen.add(key)
        used = min(size, used)
        mounts.append({"fs": row.get("fs") or "", "mount": mountpoint, "size": size, "used": used,
                       "usePercent": round(used / size * 100, 2)})
    total = sum(row["size"] for row in mounts)
    used = sum(row["used"] for row in mounts)
    return {"mounts": mounts, "total": total, "used": used, "free": total - used,
            "usedPercent": round(used / total * 100, 2) if total else 0}
