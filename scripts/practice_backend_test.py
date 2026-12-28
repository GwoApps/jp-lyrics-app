"""Local integration checks. npm run test:pitch supplies an isolated cwd."""
import unittest
from unittest.mock import patch
import wave

import numpy as np

from practice_backend import extract, trainer


class PracticeBackendTest(unittest.TestCase):
    def upload(self, samples):
        # The launcher uses a new directory for each run.
        file_id = self._testMethodName
        path = trainer.UPLOAD_DIR / (file_id + ".wav")
        with wave.open(str(path), "wb") as wav:
            wav.setparams((1, 2, trainer.SR, 0, "NONE", ""))
            wav.writeframes((samples * 16000).astype("<i2").tobytes())
        return file_id, path, trainer.ProgressTracker()

    def test_demo_with_lead_in(self):
        seconds = np.arange(2 * trainer.SR) / trainer.SR
        signal = np.sin(2 * np.pi * 220 * seconds)
        key, path, tracker = self.upload(np.r_[np.zeros(trainer.SR), signal])
        with patch.object(trainer, "extract_melody", side_effect=AssertionError):
            result = extract(key, tracker)
            self.assertFalse(path.exists())
            self.assertEqual(extract(key, tracker), result)
        notes = result["notes"]
        self.assertGreater(len(notes), 75)
        self.assertAlmostEqual(notes[0]["time"], 1, delta=0.06)
        self.assertTrue(all(abs(n["midi"] - 57) < 0.5 for n in notes))

    def test_silence_has_no_target(self):
        key, path, tracker = self.upload(np.zeros(trainer.SR))
        self.assertEqual(extract(key, tracker)["notes"], [])
        self.assertFalse(path.exists())
        self.assertIsNone(trainer.load_cache(key))

    def test_non_periodic_audio_uses_separator_and_cleans_up_on_failure(self):
        noise = np.random.default_rng(42).uniform(-0.5, 0.5, trainer.SR)
        key, path, tracker = self.upload(noise)
        with patch.object(trainer, "extract_melody", side_effect=RuntimeError) as separate:
            with self.assertRaises(RuntimeError):
                extract(key, tracker)
            separate.assert_called_once_with(str(path), tracker)
        self.assertFalse(path.exists())
        self.assertIsNone(trainer.load_cache(key))


if __name__ == "__main__":
    unittest.main()
