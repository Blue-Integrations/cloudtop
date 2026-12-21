"""Small, platform-neutral metric normalization helpers for the Python agent."""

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
