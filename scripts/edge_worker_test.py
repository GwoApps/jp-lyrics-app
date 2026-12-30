"""Offline adapter tests, no song library required."""
import unittest

import numpy as np

from edge_worker import SR, PairMismatch, paired_vocals, tracker


class EdgeTests(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(43)
        self.backing = rng.normal(0, 0.08, (2, 6 * SR)).astype("f")
        self.voice = rng.normal(0, 0.03, self.backing.shape).astype("f")

    def test_alignment_and_level(self):
        for shift in (370, -480):
            with self.subTest(shift=shift):
                shifted = np.roll(self.backing, shift, axis=1)
                mix = self.voice - 1.25 * shifted
                estimate = paired_vocals(mix, self.backing.copy())
                self.assertLess(np.std((estimate - self.voice)[:, SR:-SR]), 0.004)

    def test_reject_bad_inputs(self):
        for track in (self.voice, self.backing, self.backing[:, :-2 * SR],
                      np.zeros_like(self.backing)):
            with self.assertRaises(PairMismatch):
                paired_vocals(self.backing, track.copy())

    def test_pitch_and_reuse(self):
        tone = 0.25 * np.sin(np.arange(SR * 3) * (2 * np.pi * 440 / SR))
        data, _ = tracker().predict(np.stack([tone, tone]).astype("f"), SR, 10)
        notes = [n["midi"] for n in data["notes"] if n["prob"] > 0.2]
        self.assertGreater(len(notes), 100)
        self.assertAlmostEqual(np.median(notes), 69, delta=0.5)
        self.assertIs(tracker(), tracker())


if __name__ == "__main__":
    unittest.main()
