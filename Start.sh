#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

die() { printf 'WarFlag：%s\n' "$*" >&2; exit 1; }
cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")"
[[ -n ${TERMUX_VERSION:-} || ${PREFIX:-} == */com.termux/files/usr ]] || die '请在 Android 的 Termux 内运行。'
case "$PWD/" in
    /sdcard/*|/storage/*|/mnt/media_rw/*) die '共享存储不支持所需权限，请把源码复制到 Termux 的 ~/WarFlag 再运行。' ;;
esac
[[ -w . && -f launch.py && -f requirements.txt ]] || die '请使用完整、可写的源码目录。'

build=0
if [[ ${1:-} == --rebuild ]]; then build=1; shift; fi
if [[ ! -s dist/index.html ]]; then build=1; fi

missing=()
command -v python >/dev/null || missing+=(python)
command -v pip >/dev/null || missing+=(python-pip)
if (( build )); then
    [[ -f package-lock.json && -f package.json && -d src ]] || die '缺少前端源码或锁文件。'
    command -v node >/dev/null || missing+=(nodejs-lts)
    command -v npm >/dev/null || missing+=(npm)
fi
if (( ${#missing[@]} )); then
    printf '需要安装：%s\n' "${missing[*]}"
    pkg install "${missing[@]}" || die '请检查网络和软件源，运行 pkg update 后重试。'
fi

if (( build )); then
    node -e 'const [major,minor] = process.versions.node.split(".").map(Number);
        process.exit(major > 22 || (major === 22 && minor >= 12) ? 0 : 1)' || die '请使用 Node.js 22.12+（pkg upgrade）。'
    [[ $(node -p 'process.platform + ":" + process.arch') == android:arm64 ]] ||
        die '本机前端构建需要 Android ARM64。请在电脑构建并复制完整 dist 目录，再不带 --rebuild 启动。'
    echo '正在安装前端依赖并构建网页…'
    npm ci --include=dev --include=optional --no-audit --no-fund || die 'npm ci 失败，请检查网络及剩余存储空间。'
    if ! npm run build || [[ ! -s dist/index.html ]]; then
        die '构建失败，可从电脑复制同版本的完整 dist 目录。'
    fi
fi

# Use Termux's pip to provision an isolated venv without relying on ensurepip.
version=$(python -c 'import sys; print(sys.implementation.cache_tag); sys.exit(sys.version_info < (3, 11))') || die '需要 Python 3.11+，请运行 pkg upgrade。'
envdir=".cache/termux-$version"
py="$envdir/bin/python"
if [[ ! -x $py ]]; then
    python -m venv --without-pip "$envdir" || die '无法创建虚拟环境，请检查 Python 和目录权限。'
fi
stamp="$envdir/warflag.ready"
if [[ ! -f $stamp || $(<"$stamp") != "$(<requirements.txt)" ]] || ! "$py" -c 'import uvicorn, fastapi, sqlite3' 2>/dev/null; then
    echo '正在安装服务端依赖（使用 Termux 社区的 pydantic-core 预编译包）…'
    python -m pip --python "$py" install --disable-pip-version-check --only-binary=:all: \
        --find-links https://termux-user-repository.github.io/pypi/pydantic-core/ -r requirements.txt ||
        die '安装失败，请检查 PyPI、GitHub 连接及 Android wheel 支持；建议 pkg upgrade 更新 Python 后重试。'
    "$py" -c 'import uvicorn, fastapi, sqlite3' || die '服务端依赖加载失败。'
    cp requirements.txt "$stamp"
fi

exec "$py" -X utf8 launch.py --no-browser "$@"
