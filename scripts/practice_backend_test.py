"""Local integration checks. npm run test:pitch supplies an isolated cwd."""
import unittest
from unittest.mock import patch
import wave
import subprocess
import shutil
import soundfile as sf

import numpy as np

from practice_backend import extract, trainer, mix_path, reference_pitch
from practice_rmvpe import predict


class PracticeBackendTest(unittest.TestCase):
    def upload(self, samples):
        # The launcher uses a new directory for each run.
        file_id = self._testMethodName
        path = trainer.UPLOAD_DIR / (file_id + ".wav")
        with wave.open(str(path), "wb") as wav:
            wav.setparams((1, 2, trainer.SR, 0, "NONE", ""))
            wav.writeframes((samples * 16000).astype("<i2").tobytes())
        return file_id, path, trainer.ProgressTracker()

    @unittest.skipUnless(shutil.which("ffmpeg"), "Install FFmpeg for stem encoding")
    def test_one_split_two_channels_and_cached_replay(self):
        seconds = np.arange(2 * trainer.SR) / trainer.SR
        voice = np.sin(2 * np.pi * 220 * seconds) * 0.4
        music = np.sin(2 * np.pi * 880 * seconds) * 0.3
        key, path, tracker = self.upload(voice + music)

        def separate(_source, output, _tracker):
            sf.write(output, voice * (16000 / 32768), trainer.SR)

        with patch.object(trainer, "separate_vocals", side_effect=separate) as demucs:
            result = extract(key, tracker, stems=True)
            self.assertTrue(result["stems"])
            self.assertGreater(result["count"], 75)
            self.assertEqual(extract(key, tracker, stems=True), result)
            demucs.assert_called_once()
        self.assertFalse(path.exists())
        decoded = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(mix_path(key)),
                                           "-f", "f32le", "-ac", "2", "-"])
        channels = np.frombuffer(decoded, dtype="<f4").reshape(-1, 2)
        # Ignore AAC padding and check both timing and channel isolation.
        for index, expected in enumerate((voice, music)):
            actual = channels[:len(seconds), index]
            self.assertGreater(np.corrcoef(actual, expected)[0, 1], 0.98)
            self.assertLess(abs(np.corrcoef(actual, (music, voice)[index])[0, 1]), 0.02)

    def test_chunk_boundaries_and_silence(self):
        class Detector:
            def predict(self, chunk, sr):
                n = len(chunk) // 160 + 1
                return None, np.full(n, 220.), np.full(n, .1), None

        sample = np.ones(16000 * 21 + 15, dtype=np.float32)
        notes = predict(sample, Detector())
        self.assertEqual([p["time"] for p in notes], [i / 100 for i in range(2101)])
        self.assertTrue(all(p["midi"] == 57 for p in notes))
        self.assertEqual(predict(sample * 0, Detector()), [])

    def test_neural_pitch_and_fallback(self):
        expected = [{"time": 0., "midi": 57., "prob": .1}]
        with patch("practice_backend.ENGINE", "rmvpe"), \
                patch("practice_backend.extract_rmvpe", return_value=expected) as neural, \
                patch("practice_backend.clean_demo", return_value=expected) as legacy:
            self.assertEqual(reference_pitch("vocal", "mix", None), (expected, "rmvpe"))
            legacy.assert_not_called()
            neural.side_effect = FileNotFoundError()
            with self.assertLogs(level="ERROR"):
                self.assertEqual(reference_pitch("vocal", "mix", None), (expected, "pyin"))
            legacy.assert_called_once_with("vocal", isolated=True)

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
