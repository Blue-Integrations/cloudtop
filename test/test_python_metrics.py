import unittest
import math

from python_metrics import normalize_memory, normalize_swap, normalize_filesystems


class MemoryMetricsTests(unittest.TestCase):
    def test_reclaimable_memory_is_available_not_used(self):
        total = 16 * 1024**3
        memory = normalize_memory(total, 1 * 1024**3, 11 * 1024**3)
        self.assertEqual(memory["used"], 5 * 1024**3)
        self.assertEqual(memory["free"], 1 * 1024**3)
        self.assertEqual(memory["available"], 11 * 1024**3)
        self.assertEqual(memory["usedPercent"], 31.25)

    def test_available_is_clamped_to_total(self):
        self.assertEqual(
            normalize_memory(100, 10, 120),
            {"total": 100, "used": 0, "free": 10, "available": 100, "usedPercent": 0},
        )

    def test_swap_disabled_valid_and_malformed(self):
        self.assertTrue(normalize_swap(0, 0, 0)["disabled"])
        self.assertEqual(normalize_swap(100, 25, 75)["usedPercent"], 25)
        self.assertEqual(normalize_swap(100, 200, 0)["used"], 100)
        self.assertIsNone(normalize_swap(None, 0, 0))
        self.assertIsNone(normalize_swap(100, math.nan, 0))
        self.assertIsNone(normalize_swap(100, math.inf, 0))

    def test_filesystems_deduplicate_by_device_and_mount_and_aggregate_normalized_rows(self):
        disk = normalize_filesystems([
            {"device": "/dev/a", "mountpoint": "/data", "fs": "ext4", "size": 100, "used": 80},
            {"device": "/dev/a", "mountpoint": "/data", "fs": "ext4", "size": 100, "used": 80},
            {"device": "/dev/a", "mountpoint": "/archive", "fs": "ext4", "size": 200, "used": 50},
            {"device": "/dev/z", "mountpoint": "/zero", "fs": "ext4", "size": 0, "used": 0},
        ])
        self.assertEqual(len(disk["mounts"]), 2)
        self.assertEqual((disk["total"], disk["used"], disk["free"], disk["usedPercent"]), (300, 130, 170, 43.33))


if __name__ == "__main__":
    unittest.main()
