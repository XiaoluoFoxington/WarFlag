"""Build the Android (Termux) bundle as a zip from a tested ``dist/``.

Run on Windows after ``npm run build``::

    python tools/package_android.py

What it does, and why:

* Ships ``Start.sh``, ``launch.py``, ``requirements.txt``, ``README.md``,
  ``dist/`` and ``warflag/`` — the minimum a Termux host needs. No source tree,
  no Node.js, no ``node_modules``.
* Excludes ``data/`` (the local SQLite save) and ``__pycache__`` / ``*.pyc`` so
  a build never leaks the builder's rooms, recovery tokens or test database.
* Renames non-ASCII asset filenames to ASCII and rewrites their references in
  the built JS/CSS/HTML. The default rule pack is emitted as
  ``默认规则.pack-<hash>.js``; that name is fragile across archive tools and
  phone file managers, so it is normalised to ``default-rule.pack-<hash>.js``.
  The rewrite touches only the hashed ``.pack-*.js`` specifier, never the
  Chinese UI strings ("默认规则" as a label stays intact).
* Writes zip entries with forward-slash names (Python's ``zipfile`` does this
  natively, unlike PowerShell's ``Compress-Archive``) and preserves LF line
  endings so ``Start.sh`` runs under Termux bash.
"""
from __future__ import annotations

import hashlib
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "artifacts" / "WarFlag-Android-Termux.zip"

# Root-level files that travel with the client and server.
FILES = ("Start.sh", "launch.py", "requirements.txt", "README.md")
# Directories copied verbatim (minus excluded parts).
DIRS = ("dist", "warflag")

# Non-ASCII asset basenames -> stable ASCII names.
ASSET_ALIASES = {
    "默认规则.pack": "default-rule.pack",
}


def _ascii_name(name: str) -> str:
    """Return a filesystem- and archive-safe ASCII name for an asset."""
    if name.isascii():
        return name
    stem, dot, ext = name.rpartition(".")
    for cn, alias in ASSET_ALIASES.items():
        if name.startswith(cn):
            return alias + name[len(cn):]
    # Generic fallback: strip non-ASCII runs, keep a short hash for uniqueness.
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", name).strip("-")
    digest = hashlib.sha1(name.encode("utf-8")).hexdigest()[:8]
    return f"{slug or 'asset'}-{digest}" + (dot + ext if dot else "")


def _rename_assets(assets: Path) -> dict[str, str]:
    """Rename non-ASCII files in ``assets`` and return ``old -> new`` name map."""
    mapping: dict[str, str] = {}
    for path in sorted(assets.iterdir()):
        if not path.is_file() or path.name.isascii():
            continue
        new_name = _ascii_name(path.name)
        if new_name == path.name:
            continue
        target = assets / new_name
        if target.exists():
            raise SystemExit(f"refusing to overwrite existing asset: {target.name}")
        path.rename(target)
        mapping[path.name] = new_name
    return mapping


def _rewrite_references(dist: Path, mapping: dict[str, str]) -> int:
    """Point built JS/CSS/HTML at the renamed assets. Returns rewrite count."""
    if not mapping:
        return 0
    changed = 0
    for path in dist.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in {".js", ".css", ".html", ".mjs"}:
            continue
        text = path.read_text(encoding="utf-8")
        original = text
        for old, new in mapping.items():
            text = text.replace("/" + old, "/" + new)
        if text != original:
            path.write_text(text, encoding="utf-8", newline="\n")
            changed += 1
    return changed


def _collect() -> list[tuple[Path, str]]:
    """Return ``(source_path, archive_name)`` pairs to write, in stable order.

    Files are collected relative to each configured root so the archive keeps
    the ``WarFlag/dist/...`` and ``WarFlag/warflag/...`` layout the launcher
    expects. Asset renames already happened on disk, so no remapping is needed
    here.
    """
    pairs: list[tuple[Path, str]] = []
    for name in FILES:
        src = ROOT / name
        if not src.is_file():
            raise SystemExit(f"missing required file: {name}")
        pairs.append((src, f"WarFlag/{name}"))
    for top in DIRS:
        base = ROOT / top
        if not base.is_dir():
            raise SystemExit(f"missing directory: {top} (run npm run build first)")
        for path in sorted(base.rglob("*")):
            if not path.is_file():
                continue
            rel = path.relative_to(base)
            if "__pycache__" in rel.parts or path.suffix == ".pyc":
                continue
            if top == "warflag" and path.suffix not in {".py", ".json"}:
                continue
            pairs.append((path, f"WarFlag/{top}/{rel.as_posix()}"))
    return pairs


def build() -> None:
    if not (ROOT / "dist" / "index.html").is_file():
        raise SystemExit("Run 'npm run build' first; dist/index.html is missing.")
    assets = ROOT / "dist" / "assets"
    mapping = _rename_assets(assets) if assets.is_dir() else {}
    rewrites = _rewrite_references(ROOT / "dist", mapping)

    pairs = _collect()
    DEST.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(DEST, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for src, arcname in pairs:
            bundle.write(src, arcname)

    size = DEST.stat().st_size
    digest = hashlib.sha256(DEST.read_bytes()).hexdigest()
    print(f"renamed assets: {len(mapping)} ({', '.join(f'{o} -> {n}' for o, n in mapping.items()) or 'none'})")
    print(f"rewritten reference files: {rewrites}")
    print(f"entries: {len(pairs)}  excluded: data/, __pycache__/, *.pyc")
    print(f"{DEST.name}: {size:,} bytes · SHA256 {digest}")


if __name__ == "__main__":
    sys.exit(build())
