"""Build the complete static PWA in isolation. Never publish or edit web/."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import runpy
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
WEB = ROOT / "web"
INPUTS = json.loads((HERE / "self-host-inputs.json").read_text(encoding="utf-8"))
CONTENT = runpy.run_path(str(HERE / "build-web-content.py"))
AUDIO = runpy.run_path(str(HERE / "publish-listening-tracks.py"))


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check_file(path, expected):
    if not path.is_file() or path.is_symlink() or digest(path) != expected:
        raise ValueError(f"Missing file or SHA-256 mismatch: {path}")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def put_text(path, text):
    path.write_text(text, encoding="utf-8", newline="\n")


def inventory(folder):
    return {p.relative_to(folder).as_posix(): digest(p)
            for p in sorted(folder.rglob("*")) if p.is_file()}


def checksums(entries):
    return "".join(f"{value}  {name}\n" for name, value in sorted(entries.items()))


def copy_web(site, source=WEB):
    # Only ship the app shell and its known optional datasets. A local .env,
    # backup, or old web/content tree must never be copied to a public site.
    worker = (source / "sw.js").read_text(encoding="utf-8")
    listing = re.search(r"const shellFiles = (\[.*?\]);", worker, re.S)
    if not listing:
        raise ValueError("Cannot find the service worker shell manifest")
    shell = json.loads(re.sub(r",\s*\]$", "]", listing[1]))
    if not {"index.html", "manifest.webmanifest", "app.js"} <= set(shell):
        raise ValueError("Incomplete PWA shell")
    for name in shell + ["sw.js", "collocations.json", "exam-freq.json", "video-guides.json"]:
        if not re.fullmatch(r"[\w-]+(?:\.[\w-]+)*\.(?:js|json|css|png|html|webmanifest)", name, re.ASCII):
            raise ValueError(f"Unexpected shell path: {name}")
        file = source / name
        if file.is_symlink():
            raise ValueError(f"Unexpected symlink: {file}")
        if name.endswith(".png"):
            shutil.copyfile(file, site / name)
        else:
            put_text(site / name, file.read_text(encoding="utf-8"))
    put_text(site / "words.tsv", (ROOT / "qt_desktop/assets/words.tsv").read_text(encoding="utf-8"))


def copy_plugins(site):
    registry = ROOT / "plugins/registry.json"
    check_file(registry, digest(site / "plugins-registry.json"))
    entries = read(registry)["plugins"]
    if len({item["id"] for item in entries}) != 18:
        raise ValueError("Incomplete plugin registry")
    (site / "plugins").mkdir()
    shutil.copyfile(registry, site / "plugins/registry.json")
    for item in entries:
        key = item["id"]
        if not re.fullmatch(r"[a-z0-9-]+", key) or {f["path"] for f in item["files"]} != {"plugin.json", "data.json"}:
            raise ValueError(f"Unexpected plugin layout: {key}")
        dest = site / "plugins" / key
        dest.mkdir()
        for file in item["files"]:
            src = ROOT / "plugins" / key / file["path"]
            check_file(src, file["sha256"])
            shutil.copyfile(src, dest / file["path"])


def dictionaries(site, local):
    books = read(site / "dicts-catalog.json")
    folder = site / "content/dicts"
    if local is None:
        CONTENT["build_dicts"](site)
    else:
        folder.mkdir()
    if {book["id"] + ".json" for book in books} != {k for k in INPUTS if k.endswith(".json")}:
        raise ValueError("Dictionary catalog does not match locked inputs")
    for book in books:
        name = book["id"] + ".json"
        src = (local or folder) / name
        check_file(src, INPUTS[name])
        if len(read(src)) != book["length"]:
            raise ValueError(f"Unexpected dictionary length: {name}")
        if local is not None:
            shutil.copyfile(src, folder / name)


def check_bank(site, tracks):
    index_path = site / "content/papers-index.json"
    index = read(index_path)
    if (Counter(row["exam"] for row in index) != {"cet4": 46, "cet6": 76, "kaoyan": 46}
            or len({row["paper_key"] for row in index}) != len(index)):
        raise ValueError("Incomplete exam index")
    for row in index:
        key = row["paper_key"]
        file = site / "content/papers" / (key + ".json")
        paper = read(file)
        row["contentRevision"] = digest(file)[:20]
        if (paper["paper_key"] != key or paper["exam"] != row["exam"] or not paper["sections"]
                or len(paper["questions"]) + len(paper["tasks"]) != row["count"]):
            raise ValueError(f"Invalid paper: {key}")
        if paper["listening_file"] and paper["listening_file"] not in tracks:
            raise ValueError(f"Unknown recording: {key}")
        for image in set(re.findall(r'"\./content/images/([^"]+)"', json.dumps(paper))):
            if Path(image).name != image or not (site / "content/images" / image).is_file():
                raise ValueError(f"Missing image: {key}/{image}")
    CONTENT["write_json"](index_path, index)


def stamp(site):
    # A change to one paper must not invalidate other offline papers.
    index_id = digest(site / "content/papers-index.json")[:20]
    config = {"papers": True, "listening": "same-origin", "dicts": True,
              "indexRevision": index_id, "selfHosted": True}
    put_text(site / "assets-config.js", f"window.VerbaAssetsConfig = {json.dumps(config)};\n")
    entries = inventory(site)
    revision = hashlib.sha256(checksums(entries).encode()).hexdigest()
    # A CDN can still have the preceding unversioned JS/CSS cached on rollout.
    # Use the same content revision for the first visit and the worker's cache.
    config["shellRevision"] = revision
    put_text(site / "assets-config.js", f"window.VerbaAssetsConfig = {json.dumps(config)};\n")
    html = site / "index.html"
    body = re.sub(r'((?:src|href)="\./[\w.-]+\.(?:js|css))"', rf'\1?vf={revision}"',
                  html.read_text(encoding="utf-8"))
    put_text(html, body)
    entries["index.html"] = digest(html)
    entries["assets-config.js"] = digest(site / "assets-config.js")
    sw = site / "sw.js"
    body, changed = re.subn(r"^const SHELL_REVISION = .*?$", f'const SHELL_REVISION = "{revision}";',
                            sw.read_text(encoding="utf-8"), flags=re.M)
    if changed != 1:
        raise ValueError("Could not stamp the service worker")
    put_text(sw, body)
    entries["sw.js"] = digest(sw)
    return revision, entries


def package(site, out, revision, entries):
    version = re.search(r'const VERSION = "(\d+\.\d+\.\d+)";', (site / "sync.js").read_text(encoding="utf-8"))[1]
    archive = out / f"VerbaFolio-Web-{version}-SelfHost.zip"
    try:
        commit, epoch = subprocess.check_output(["git", "log", "-1", "--format=%H %ct"], cwd=ROOT,
                                                 text=True, stderr=subprocess.DEVNULL).split()
        date = datetime.fromtimestamp(int(epoch), timezone.utc).timetuple()[:6]
    except (OSError, subprocess.CalledProcessError):
        commit, date = None, (1980, 1, 1, 0, 0, 0)
    # Use the revision's timestamp and fixed file modes instead of extraction times.
    with ZipFile(archive, "x") as bundle:
        for name in sorted(entries):
            member = ZipInfo(name, date)
            member.create_system = 3
            member.external_attr = 0o100644 << 16
            bundle.writestr(member, (site / name).read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=6)
    with ZipFile(archive) as bundle:
        for name, expected in entries.items():
            with bundle.open(name) as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != expected:
                    raise ValueError(f"Archive failed verification: {name}")
    info = {"version": version, "sourceCommit": commit, "shellRevision": revision,
            "inputs": INPUTS, "files": len(entries), "bytes": sum((site / name).stat().st_size for name in entries),
            "zipBytes": archive.stat().st_size}
    put_text(out / "BUILD.json", json.dumps(info, indent=2) + "\n")
    put_text(out / "site-files.sha256", checksums(entries))
    put_text(out / "DEPLOY.md", (ROOT / "docs/web-self-host.md").read_text(encoding="utf-8"))
    put_text(out / "SHA256SUMS.txt", checksums(inventory(out)))
    print(f"Verified {archive.name}: {info['files']} files, {info['bytes']} bytes, ZIP {info['zipBytes']} bytes")
    print(f"Shell revision: {revision}")


def build(bank, audio, local_dicts, output):
    if output.resolve().is_relative_to(WEB):
        raise ValueError("Do not put a deployment bundle in the public web directory")
    if output.exists() or output.is_symlink():
        raise FileExistsError(f"Choose a new output directory: {output}")
    check_file(bank, INPUTS["cet-question-bank-v1.5.0.zip"])
    check_file(audio, INPUTS["cet-listening-v1.5.0.zip"])
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".verba-", dir=output.parent) as temp:
        site, out = Path(temp) / "site", Path(temp) / "out"
        site.mkdir()
        out.mkdir()
        copy_web(site)
        copy_plugins(site)
        CONTENT["build"](bank, site / "content", False)
        dictionaries(site, local_dicts)
        tracks = AUDIO["prepare"](audio, site / "content/audio", AUDIO["REPO"], False)
        if read(site / "listening-manifest.json") != {"version": 1, "tracks": tracks}:
            raise ValueError("Bundled listening manifest does not match the original tracks")
        check_bank(site, tracks)
        revision, entries = stamp(site)
        package(site, out, revision, entries)
        out.rename(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bank", required=True, type=Path)
    parser.add_argument("--audio", required=True, type=Path)
    parser.add_argument("--dicts", type=Path, help="Optional directory of all pinned JSON dictionaries for offline builds")
    parser.add_argument("--output", required=True, type=Path, help="New directory outside the web root")
    args = parser.parse_args()
    build(args.bank, args.audio, args.dicts, args.output)
