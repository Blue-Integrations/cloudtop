import unittest

from python_metrics import normalize_memory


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


if __name__ == "__main__":
    unittest.main()
