"""Exercise exported models through the player's shipping native inference bridge."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import time

import numpy as np

parser = argparse.ArgumentParser()
parser.add_argument("runtime", type=Path)
parser.add_argument("bridge", type=Path)
parser.add_argument("models", type=Path)
parser.add_argument("kind", choices=("instrumental", "karaoke"))
parser.add_argument("--mode", choices=("CPU", "GPU"), default="CPU")
parser.add_argument("--audio", type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
runtime = args.runtime.resolve()
handles = []
if os.name == "nt":
    for folder in (runtime / "_internal", *(runtime / "_internal").glob("*.libs"), runtime / "_internal/onnxruntime/capi"):
        if folder.is_dir():handles.append(os.add_dll_directory(str(folder)))
spec = importlib.util.spec_from_file_location("worker", root / "src-tauri/ai_runtime/ai_stem_worker_hq3.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
worker.np = np
architecture = "mel-roformer-" + args.kind
os.environ.update(RUSTMUSIC_AI_ARCHITECTURE=architecture, RUSTMUSIC_AI_RUNTIME_ROOT=str(runtime),
                  RUSTMUSIC_AI_INFERENCE_DLL=str(args.bridge.resolve()))
model = args.models.resolve() / f"mel_band_roformer_{args.kind}_becruily.onnx"
session = worker.create_session(model, args.mode)
checks = []
for samples in (44100, 485100):
    if args.audio:
        import soundfile as sf
        audio, rate = sf.read(args.audio, dtype="float32", always_2d=True)
        assert rate == 44100 and audio.shape[1] == 2
        audio = np.pad(audio[:samples].T, ((0, 0), (0, max(0, samples-len(audio)))))
    else:
        audio = np.random.default_rng(0).normal(0, 0.05, (2, samples)).astype(np.float32)
    started = time.monotonic()
    prediction = worker.resurrection_chunk(audio, session, architecture)
    stems = 2 if args.kind == "karaoke" else 1
    assert prediction.shape == ((2, 2, samples) if stems == 2 else (2, samples))
    assert np.isfinite(prediction).all() and np.max(np.abs(prediction)) > 1e-6
    checks.append(dict(samples=samples, shape=list(prediction.shape), seconds=round(time.monotonic()-started, 3),
                       output_rms=np.sqrt(np.mean(prediction**2, axis=(-1,-2))).tolist()))
report = dict(passed=True, mode=args.mode, providers=session.get_providers(), real_audio=bool(args.audio), checks=checks)
destination = args.models.resolve() / (args.kind + "-native-" + args.mode.lower() + ("-audio" if args.audio else "") + ".json")
destination.write_text(json.dumps(report, indent=2), encoding="utf-8")
print(json.dumps(report), flush=True)
