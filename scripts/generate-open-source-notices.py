"""Rebuild acknowledgements from locked dependencies and bundled upstream metadata."""
import email
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
entries = []


def read(path):
    return path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""


def copyrights(text):
    result = []
    for line in text.splitlines():
        line = line.strip(" /*#\t")
        if re.match(r"copyright\s*(?:\(c\)|©|\d)", line, re.I):
            result.append(line)
    return list(dict.fromkeys(result))[:8]


def add(name, version, authors, license, url, group, notice=""):
    if license and ("\n" in license or len(license) > 240):
        notice = license + "\n\n" + notice
        license = next((line.strip() for line in license.splitlines() if line.strip()), "详见项目随附许可")
    if url and re.match(r"^[\w.-]+/[\w.-]+$", url):
        url = "https://github.com/" + url
    entries.append(dict(name=name, version=version or "随附版本",
        authors=authors or [name + " 项目贡献者（上游未单列作者）"],
        license=license or "详见项目随附许可", url=url or "", group=group, notice=notice))


metadata = json.loads(subprocess.check_output([
    "cargo", "metadata", "--manifest-path", "src-tauri/Cargo.toml", "--locked",
    "--offline", "--filter-platform", "x86_64-pc-windows-msvc", "--format-version", "1"
], cwd=ROOT, encoding="utf-8"))
resolved = {node["id"] for node in metadata["resolve"]["nodes"]}
for package in metadata["packages"]:
    if package["id"] not in resolved or package["name"] == "rustmusic":
        continue
    manifest_dir = Path(package["manifest_path"]).parent
    notices = []
    for file in manifest_dir.iterdir():
        if file.is_file() and re.match(r"^(license|copying|notice|authors)(?:[._-]|$)", file.name, re.I):
            notices.append(read(file))
    add(package["name"], package["version"], package["authors"], package["license"],
        package["repository"] or package["homepage"] or "https://crates.io/crates/" + package["name"],
        "Rust 与原生组件", "\n\n".join(notices))

lock = json.loads(read(ROOT / "package-lock.json"))
platform_lock = json.loads(read(ROOT / "music-platforms/package-lock.json") or '{"packages": {}}')
npm_packages = [(ROOT, relative, locked, None) for relative, locked in lock["packages"].items()]
npm_packages.extend((ROOT / "music-platforms", relative, locked, "在线音乐平台")
    for relative, locked in platform_lock["packages"].items())
for project_root, relative, locked, group in npm_packages:
    if not relative:
        continue
    directory = project_root / relative
    local = json.loads(read(directory / "package.json") or "{}")
    name = local.get("name") or relative.split("node_modules/")[-1]
    author = local.get("author")
    authors = [author.get("name", "") if isinstance(author, dict) else author] if author else []
    notices = []
    if directory.is_dir():
        for file in directory.iterdir():
            if file.is_file() and re.match(r"^(license|copying|notice|authors)(?:[._-]|$)", file.name, re.I):
                notices.append(read(file))
    if not authors:
        authors = copyrights("\n".join(notices))
    repository = local.get("repository", "")
    if isinstance(repository, dict):
        repository = repository.get("url", "")
    repository = re.sub(r"^git\+", "", repository).replace("git://", "https://")
    if repository.startswith("git@github.com:"):
        repository = "https://github.com/" + repository.split(":", 1)[1]
    add(name, locked["version"], authors, local.get("license") or locked.get("license"),
        repository or local.get("homepage") or "https://www.npmjs.com/package/" + name,
        group or ("构建工具" if locked.get("dev") else "播放器界面"), "\n\n".join(notices))

platform_runtime = json.loads(read(ROOT / "music-platforms/dist/runtime.json") or "{}")
if platform_runtime:
    add("Node.js", platform_runtime.get("version", ""), ["Node.js contributors"], "MIT 及随附第三方条款",
        "https://nodejs.org/", "在线音乐平台", read(ROOT / "music-platforms/NODE-LICENSE.txt"))

runtime = ROOT / "_tools/ai-slim-runtime/_internal"
known_python = set()
for directory in sorted(runtime.glob("*.dist-info")):
    info = email.message_from_string(read(directory / "METADATA"))
    name = info["Name"]
    known_python.add(name.lower().replace("-", "_"))
    authors = [info["Author"]] if info["Author"] else []
    if not authors and info["Author-email"]:
        authors = [info["Author-email"].split("<")[0].strip() or info["Author-email"]]
    urls = info.get_all("Project-URL", [])
    url = info["Home-page"] or next((x.split(",", 1)[-1].strip() for x in urls if "source" in x.lower() or "repository" in x.lower()), "")
    licenses = [read(p) for p in directory.rglob("*") if p.is_file() and re.match(r"^(license|copying|notice|authors)(?:[._-]|$)", p.name, re.I)]
    add(name, info["Version"], authors, info["License-Expression"] or info["License"],
        url or "https://pypi.org/project/" + name, "AI 伴奏运行时", "\n\n".join(licenses))

# Frozen packages can retain data folders without distribution metadata.
# Their version/individual authors are deliberately not guessed.
python_packages = {
    "absl": "absl-py", "audioread": "audioread", "beartype": "beartype",
    "certifi": "certifi", "cffi": "cffi", "charset_normalizer": "charset-normalizer",
    "cloudpickle": "cloudpickle", "colorama": "colorama", "Cython": "Cython",
    "decorator": "decorator", "diffq": "diffq", "einops": "einops", "filelock": "filelock",
    "flatbuffers": "flatbuffers", "google": "protobuf", "idna": "idna",
    "jinja2": "Jinja2", "joblib": "joblib", "julius": "julius", "lazy_loader": "lazy-loader",
    "ml_collections": "ml-collections", "ml_dtypes": "ml-dtypes", "mpmath": "mpmath",
    "msgpack": "msgpack", "networkx": "networkx", "onnx": "onnx-weekly",
    "onnx2torch": "onnx2torch-py313", "onnxruntime": "onnxruntime-directml",
    "packaging": "packaging", "PIL": "pillow", "platformdirs": "platformdirs",
    "pooch": "pooch", "pycparser": "pycparser", "pydub": "pydub",
    "requests": "requests", "rotary_embedding_torch": "rotary-embedding-torch",
    "scipy": "scipy", "setuptools": "setuptools", "soxr": "soxr", "sympy": "sympy",
    "urllib3": "urllib3", "yaml": "PyYAML",
}
for directory, name in python_packages.items():
    if (runtime / directory).is_dir() and name.lower().replace("-", "_") not in known_python:
        notices = [read(p) for p in (runtime / directory).glob("*") if p.is_file() and re.match(r"^(license|copying|notice)(?:[._-]|$)", p.name, re.I)]
        add(name, "", copyrights("\n".join(notices)), "", "https://pypi.org/project/" + name,
            "AI 伴奏运行时", "\n\n".join(notices))

for name, authors, license, url, path in [
    ("Signalsmith Stretch", ["Geraint Luff / Signalsmith Audio Ltd."], "MIT", "https://github.com/Signalsmith-Audio/signalsmith-stretch", "src-tauri/vendor/signalsmith-stretch/LICENSE.txt"),
    ("Signalsmith Linear", ["Signalsmith Audio"], "MIT", "https://github.com/Signalsmith-Audio/linear", "src-tauri/vendor/signalsmith-stretch/signalsmith-linear/LICENSE.txt"),
    ("MinHook", ["Tsuda Kageyu"], "BSD-2-Clause（含第三方组件条款）", "https://github.com/TsudaKageyu/minhook", "src-tauri/vendor/minhook/LICENSE.txt"),
    ("VST 3 Plug-in Interfaces", ["Steinberg Media Technologies GmbH"], "MIT", "https://github.com/steinbergmedia/vst3_pluginterfaces", "src-tauri/vendor/vst3/pluginterfaces/LICENSE.txt"),
    ("Python", ["Python Software Foundation 及 Python 贡献者"], "PSF-2.0 及随附第三方条款", "https://www.python.org/", "_tools/ai-slim-runtime/python/LICENSE.txt"),
]:
    add(name, "", authors, license, url, "原生与音频组件", read(ROOT / path))
add("Ultimate Vocal Remover（UVR）", "", ["Anjok07、TRvlvr 及 UVR 项目贡献者"], "MIT（GUI / 项目声明）",
    "https://github.com/Anjok07/ultimatevocalremovergui", "AI 模型与来源")
add("RMVPE / RVC pitch inference", "RVC 9f2f0559e693 · ONNX 5370e71ac80a", ["liujing04", "源文雨", "Ftps", "RMVPE 项目贡献者"], "MIT",
    "https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI", "AI 模型与来源",
    read(ROOT / "docs/RMVPE-LICENSE.txt"))
add("audio-separator", "0.47.1 · MDX 算法参考", ["Andrew Beveridge"], "MIT",
    "https://github.com/nomadkaraoke/python-audio-separator", "AI 模型与来源",
    "\n".join(read(p) for p in (ROOT / "_tools/ai-dual-runtime/_internal").glob("audio_separator-*.dist-info/licenses/LICENSE")))
add("UVR-MDX-NET-Inst_HQ_3", "固定 HQ_3 权重", ["UVR 开发者；TRvlvr/model_repo 发布"],
    "具体权重完整许可正文未随附", "https://github.com/TRvlvr/model_repo", "AI 模型与来源")
add("BS-Roformer Resurrection", "Instrumental", ["pcunwa；BS-Roformer 项目贡献者"],
    "模型仓库未标注权重许可证", "https://huggingface.co/pcunwa/BS-Roformer-Resurrection", "AI 模型与来源")
add("Music Source Separation Training · BS-Roformer Attend", "随模型导出参考", ["ZFTurbo 及项目贡献者"],
    "以来源仓库随附许可为准", "https://github.com/ZFTurbo/Music-Source-Separation-Training", "AI 模型与来源")
add("FFmpeg", "", ["FFmpeg 开发者及各组件贡献者"], "以随附 FFmpeg 许可与构建配置为准",
    "https://ffmpeg.org/", "原生与音频组件")
folia_license = ROOT / "_third_party/folia-web/LICENSE"
add("Folia Web", "0.7.29 · 095e7f84738e", ["chthollyphile；Folia 项目贡献者"], "AGPL-3.0",
    "https://github.com/folia-ce/folia-web", "歌词视觉效果", read(folia_license))
community = json.loads(read(ROOT / "folia-overlay/community-catalog.json"))
for package in community["packages"]:
    directory = ROOT / "folia-overlay/community" / package["id"]
    author = package.get("author") or "Folia 社区贡献者"
    if isinstance(author, dict):
        author = author.get("name") or "Folia 社区贡献者"
    notices = [read(p) for p in directory.rglob("*") if p.is_file() and re.match(r"^(license|copying|notice)(?:[._-]|$)", p.name, re.I)]
    add("Folia 社区 · " + package["name"], package["version"], [str(author)],
        package.get("license") or "以模组随附许可为准；社区目录未声明许可证",
        package.get("source") or community["origin"], "歌词视觉效果", "\n\n".join(notices))
add("PV Tool", "62b2c2beb03d", ["DanteAlighieri13210914", "VTB-LIVE 及项目贡献者"], "AGPL-3.0",
    "https://github.com/VTB-LINK/pv-tool", "歌词视觉效果",
    read(ROOT / "pv-overlay/upstream/NOTICE") + "\n\n" + read(ROOT / "pv-overlay/upstream/LICENSE"))
add("PixiJS", "8.21.0", ["PixiJS Team"], "MIT", "https://github.com/pixijs/pixijs", "歌词视觉效果",
    read(ROOT / "pv-overlay/LICENSE.PixiJS"))
add("jieba-wasm", "2.4.0", ["fengkx"], "MIT", "https://github.com/fengkx/jieba-wasm", "歌词视觉效果",
    read(ROOT / "pv-overlay/LICENSE.jieba-wasm"))
add("JIZURA", "0.13.0 · 4c8278cef161", ["hakoniwa"], "MIT",
    "https://github.com/852wa/JIZURA", "歌词视觉效果",
    read(ROOT / "jizura-overlay/upstream/LICENSE"))
add("mp4-muxer", "5.2.2", ["Vanilagy"], "MIT",
    "https://github.com/Vanilagy/mp4-muxer", "歌词视觉效果",
    read(ROOT / "jizura-overlay/upstream/vendor/LICENSE.mp4-muxer.txt"))
inno = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs/Inno Setup 6"
add("Inno Setup", "", ["Jordan Russell", "Martijn Laan"], "Inno Setup License",
    "https://jrsoftware.org/isinfo.php", "安装包工具", read(inno / "license.txt"))
add("go-sql-driver/mysql", "1.9.3", ["Go-MySQL-Driver 项目贡献者"], "MPL-2.0",
    "https://github.com/go-sql-driver/mysql", "在线网关")
add("edwards25519", "1.1.0", ["Filippo Valsorda"], "BSD-3-Clause",
    "https://filippo.io/edwards25519", "在线网关")
add("RustMusic", "原项目", ["LingyunStudio"], "Apache-2.0",
    "https://github.com/LingyunStudio/RustMusic", "播放器原项目", read(ROOT / "LICENSE"))

unique = {}
for entry in entries:
    key = (entry["group"], entry["name"], entry["version"])
    unique.setdefault(key, entry)
entries = sorted(unique.values(), key=lambda e: (e["group"], e["name"].lower(), e["version"]))
public = [{k: v for k, v in entry.items() if k != "notice"} for entry in entries]
(ROOT / "src/openSourceNotices.json").write_text(json.dumps(public, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
lines = ["RustMusic 开源项目与作者致谢", "", "以下记录来自锁定依赖和随附上游元数据。未单列个人作者的项目按项目贡献者署名；无版本元数据的冻结组件标为随附版本。", ""]
for entry in entries:
    lines += [f'{entry["name"]} {entry["version"]}', "作者：" + "；".join(entry["authors"]),
        "许可：" + entry["license"], "项目：" + entry["url"], "用途：" + entry["group"], entry["notice"], "\n" + "=" * 72 + "\n"]
(ROOT / "docs/Open-Source-LICENSE.txt").write_text("\n".join(lines), encoding="utf-8")
print(f"Generated acknowledgements for {len(entries)} projects.")
