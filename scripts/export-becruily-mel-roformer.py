"""Export official Becruily checkpoints as verified, real-valued ONNX masks."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
import yaml
from audio_separator.separator.uvr_lib_v5.roformer.mel_band_roformer import MelBandRoformer
from audio_separator.separator.uvr_lib_v5.roformer.attend import Attend

parser = argparse.ArgumentParser()
parser.add_argument("source", type=Path)
parser.add_argument("kind", choices=("instrumental", "karaoke"))
parser.add_argument("--skip-export", action="store_true")
args = parser.parse_args()
source = args.source.resolve()
checkpoint = source / f"mel_band_roformer_{args.kind}_becruily.ckpt"
output = checkpoint.with_suffix(".onnx")
config = yaml.load((source / f"config_{args.kind}_becruily.yaml").read_text(), Loader=yaml.FullLoader)
torch.set_num_threads(8)
torch.manual_seed(0)
model = MelBandRoformer(**config["model"]).eval()
weights = torch.load(checkpoint, map_location="cpu", weights_only=True)
model.load_state_dict(weights.get("state_dict", weights), strict=True)
del weights
for module in model.modules():
    if hasattr(module, "cache_if_possible"):
        module.cache_if_possible = False
reference_audio = torch.randn(1, 2, 44100) * 0.05
with torch.no_grad():
    reference_output = model(reference_audio).numpy()[0]


class FusedAttention(torch.autograd.Function):
    @staticmethod
    def forward(ctx, query, key, value):
        return torch.nn.functional.scaled_dot_product_attention(query, key, value)

    @staticmethod
    def symbolic(g, query, key, value):
        def constant(values):
            return g.op("Constant", value_t=torch.tensor(values, dtype=torch.int64))
        def flatten(tensor):
            return g.op("Reshape", g.op("Transpose", tensor, perm_i=[0, 2, 1, 3]), constant([0, 0, -1]))
        attention = g.op("com.microsoft::MultiHeadAttention", flatten(query), flatten(key), flatten(value),
                         num_heads_i=8, scale_f=0.125)
        return g.op("Transpose", g.op("Reshape", attention, constant([0, 0, 8, 64])), perm_i=[0, 2, 1, 3]).setType(query.type())


Attend.flash_attn = lambda self, q, k, v: FusedAttention.apply(q, k, v)


def attention_forward(self, x):
    x = self.norm(x)
    batch, length, _ = x.shape
    width, heads = 64, self.heads
    qkv = self.to_qkv(x)
    q = qkv[..., :heads * width].reshape(batch, length, heads, width).permute(0, 2, 1, 3)
    k = qkv[..., heads * width:2 * heads * width].reshape(batch, length, heads, width).permute(0, 2, 1, 3)
    v = qkv[..., 2 * heads * width:].reshape(batch, length, heads, width).permute(0, 2, 1, 3)
    if self.rotary_embed is not None:
        positions = self.rotary_embed.get_seq_pos(length, device=q.device, dtype=torch.float32)
        frequencies = self.rotary_embed.forward(positions, seq_len=length)
        def rotate(tensor):
            pairs = tensor.reshape(batch, heads, length, width // 2, 2)
            rotated = torch.stack((-pairs[..., 1], pairs[..., 0]), dim=-1).reshape(batch, heads, length, width)
            return tensor * frequencies.cos() + rotated * frequencies.sin()
        q, k = rotate(q), rotate(k)
    out = FusedAttention.apply(q, k, v)
    out = out * self.to_gates(x).permute(0, 2, 1).unsqueeze(-1).sigmoid()
    return self.to_out(out.permute(0, 2, 1, 3).reshape(batch, length, heads * width))


for module in model.modules():
    if module.__class__.__name__ == "Attention":
        module.forward = attention_forward.__get__(module, type(module))


class MaskNetwork(torch.nn.Module):
    def __init__(self, original):
        super().__init__()
        self.original = original

    def forward(self, spectrum):
        network = self.original
        x = spectrum[:, network.freq_indices]
        batch, _, frames, _ = x.shape
        x = network.band_split(x.permute(0, 2, 1, 3).reshape(batch, frames, network.freq_indices.numel() * 2))
        for time_transformer, freq_transformer in network.layers:
            bands, dim = x.shape[2:]
            x = x.permute(0, 2, 1, 3).reshape(batch * bands, frames, dim)
            x = time_transformer(x).reshape(batch, bands, frames, dim).permute(0, 2, 1, 3)
            x = freq_transformer(x.reshape(batch * frames, bands, dim)).reshape(batch, frames, bands, dim)
        estimates = []
        for estimator in network.mask_estimators:
            bands = []
            for index, layer in enumerate(estimator.to_freqs):
                values = layer[0](x[:, :, index, :])
                width = estimator.dim_inputs[index]
                bands.append(values[:, :, :width] * values[:, :, width:].sigmoid())
            estimates.append(torch.cat(bands, dim=2))
        mask = torch.stack(estimates, dim=1)
        mask = mask.reshape(batch, network.num_stems, frames, network.freq_indices.numel(), 2).permute(0, 1, 3, 2, 4)
        indices = network.freq_indices[None, None, :, None, None].expand_as(mask)
        target = spectrum[:, None].expand(-1, network.num_stems, -1, -1, -1)
        mask = torch.zeros_like(target).scatter_add(2, indices, mask)
        denominator = network.num_bands_per_freq.repeat_interleave(2)[None, None, :, None, None]
        return mask / denominator.clamp(min=1e-8)


wrapper = MaskNetwork(model).eval()
if not args.skip_export:
    print("Exporting " + args.kind, flush=True)
    with torch.no_grad():
        torch.onnx.export(wrapper, (torch.randn(1, 2050, 65, 2),), str(output),
                          input_names=["spectrum"], output_names=["mask"], opset_version=20, dynamo=False,
                          dynamic_axes={"spectrum": {0: "batch", 2: "frames"}, "mask": {0: "batch", 3: "frames"}})
options = ort.SessionOptions()
options.intra_op_num_threads = 8
session = ort.InferenceSession(str(output), sess_options=options, providers=["CPUExecutionProvider"])
checks = []
with torch.no_grad():
    for batch, frames in ((1, 65), (2, 97)):
        sample = torch.randn(batch, 2050, frames, 2)
        expected = wrapper(sample).numpy()
        actual = session.run(None, {"spectrum": sample.numpy()})[0]
        relative = float(np.linalg.norm(expected - actual) / np.linalg.norm(expected))
        assert relative < 1e-4, (batch, frames, relative)
        checks.append(dict(batch=batch, frames=frames, relative_error=relative))
    path = Path(__file__).resolve().parents[1] / "src-tauri/ai_runtime/ai_stem_worker_hq3.py"
    spec = importlib.util.spec_from_file_location("worker", path)
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
    worker.np = np
    # A real waveform verifies mel overlap averaging and stereo/STFT ordering.
    expected = model(reference_audio).numpy()[0]
    source_relative = float(np.linalg.norm(reference_output - expected) / np.linalg.norm(reference_output))
    assert source_relative < 1e-4, source_relative
    checks.append(dict(original_attention_relative_error=source_relative))
    expected = reference_output
    actual = worker.resurrection_chunk(reference_audio.numpy()[0], session, "mel-roformer-" + args.kind)
    expected = expected[..., :actual.shape[-1]]
    actual = actual[..., :expected.shape[-1]]
    relative = float(np.linalg.norm(expected - actual) / np.linalg.norm(expected))
    assert relative < 1e-4, relative
    assert np.isfinite(actual).all() and np.max(np.abs(actual)) > 1e-6
    checks.append(dict(waveform_frames=44100, stems=config["model"]["num_stems"], relative_error=relative))


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


report = dict(passed=True, source="https://huggingface.co/becruily/mel-band-roformer-" + args.kind,
              checkpoint_sha256=digest(checkpoint), onnx_sha256=digest(output), checks=checks, config=config)
output.with_suffix(".export.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
print(json.dumps(dict(passed=True, checks=checks)), flush=True)
