"""Check complex-mask reconstruction and published Mel stem ordering without weights."""
import contextlib
import importlib.util
import io
from pathlib import Path
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location(
    "worker", Path(__file__).resolve().parents[1] / "src-tauri/ai_runtime/ai_stem_worker_hq3.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
worker.np = np


class Masks:
    def __init__(self, gains):
        self.gains = gains

    def get_providers(self):
        return ["CPUExecutionProvider"]

    def run(self, _, feed):
        spectrum = feed["spectrum"]
        batch, bins, frames, complex_parts = spectrum.shape
        assert (bins, complex_parts) == (2050, 2)
        mask = np.zeros((batch, len(self.gains), bins, frames, 2), np.float32)
        for stem, gain in enumerate(self.gains):
            mask[:, stem, :, :, 0] = gain
        return [mask]


class MelRuntimeTest(unittest.TestCase):
    def setUp(self):
        samples = np.arange(6000, dtype=np.float32)
        self.mix = np.stack((np.sin(samples * .03), np.cos(samples * .07))) * .1

    def test_identity_mask_preserves_both_channels_for_existing_and_new_single_stem_models(self):
        for architecture in ("bs-roformer-resurrection", "mel-roformer-instrumental"):
            output = worker.resurrection_chunk(self.mix, Masks([1]), architecture)
            np.testing.assert_allclose(output, self.mix, atol=1e-7)

    def test_karaoke_saves_both_predictions_instead_of_deriving_vocals_from_residual(self):
        target = worker.resurrection_chunk(self.mix, Masks([.2, .6]), "mel-roformer-karaoke")
        instrumental, vocals = worker.split_roformer_target(self.mix, target, "mel-roformer-karaoke")
        np.testing.assert_allclose(vocals, self.mix * .2, atol=1e-7)
        np.testing.assert_allclose(instrumental, self.mix * .6, atol=1e-7)

    def test_overlap_covers_partial_chunks_and_reflected_borders(self):
        for architecture, gains in (("mel-roformer-instrumental", [1]), ("mel-roformer-karaoke", [.2, .6])):
            chunk, overlap, stems = worker.ROFORMER_CONFIGS[architecture]
            self.assertEqual((chunk, overlap), (485100, 8 if stems == 2 else 2))
            # Smaller chunks exercise all accumulation branches at modest memory cost.
            worker.ROFORMER_CONFIGS[architecture] = (4410, overlap, stems)
            try:
                for length in (123, 6000, 12000):
                    mix = np.resize(self.mix, (2, length))
                    with contextlib.redirect_stdout(io.StringIO()):
                        target = worker.resurrection_demix(mix, Masks(gains), architecture)
                    expected = mix if stems == 1 else np.stack([mix * gain for gain in gains])
                    np.testing.assert_allclose(target, expected, atol=1e-7)
            finally:
                worker.ROFORMER_CONFIGS[architecture] = (chunk, overlap, stems)

    def test_wrong_stem_count_fails_instead_of_silently_selecting_another_output(self):
        with self.assertRaisesRegex(ValueError, "mask dimensions"):
            worker.resurrection_chunk(self.mix, Masks([1]), "mel-roformer-karaoke")


if __name__ == "__main__":
    unittest.main()
