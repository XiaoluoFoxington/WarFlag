"""Assemble an offline Windows x64 archive from the tested binaries, excluding all user data."""
from __future__ import annotations

import hashlib
import subprocess
import sys
import urllib.request
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'artifacts'
RUNTIME = 'https://www.python.org/ftp/python/3.13.7/python-3.13.7-embed-amd64.zip'
SHA256 = 'f6cca216a359be84797cabb54149ce5e062afb16cc7567eb7fc51cacb2d86b65'


def prepare() -> Path:
    if sys.platform != 'win32' or sys.version_info[:2] != (3, 13) or sys.maxsize < 2**32:
        raise SystemExit('Build the portable ZIP on Windows x64 with Python 3.13.')
    if not (ROOT / 'dist/index.html').is_file():
        raise SystemExit('Run npm run build first.')
    OUT.mkdir(exist_ok=True)
    embed = OUT / 'python-embed.zip'
    if not embed.exists():
        urllib.request.urlretrieve(RUNTIME, embed)
    if hashlib.sha256(embed.read_bytes()).hexdigest() != SHA256:
        raise SystemExit('Unexpected Python embedded archive checksum.')
    packages = OUT / 'bundle/packages'
    if not packages.exists():
        subprocess.run([sys.executable,'-m','pip','install','--no-compile','--only-binary=:all:',
                        '--target',str(packages),'-r',str(ROOT / 'requirements.txt')], check=True)
    return embed


def build() -> None:
    runtime = prepare()
    dest = OUT / 'WarFlag-Windows-x64.zip'
    prefix = 'WarFlag/'
    with ZipFile(dest, 'w', compression=ZIP_DEFLATED, compresslevel=7) as bundle:
        with ZipFile(runtime) as embedded:
            for name in embedded.namelist():
                bundle.writestr(prefix + 'runtime/' + name, embedded.read(name))
        for path in ('Start.cmd', 'launch.py', 'README.md', 'docs/CONTRACT.md', 'requirements.txt'):
            bundle.write(ROOT / path, prefix + path)
        for folder in (ROOT / 'warflag', ROOT / 'dist', OUT / 'bundle/packages'):
            for file in sorted(folder.rglob('*')):
                rel = file.relative_to(folder)
                if not file.is_file() or '__pycache__' in rel.parts or rel.parts[0] == 'bin':
                    continue
                if folder.name == 'warflag' and file.suffix not in {'.py','.json'}:
                    continue
                bundle.write(file, prefix + folder.name + '/' + rel.as_posix())
    print(f'{dest.name}: {dest.stat().st_size:,} bytes · SHA256 {hashlib.sha256(dest.read_bytes()).hexdigest()}')


if __name__ == '__main__':
    build()
