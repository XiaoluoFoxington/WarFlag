#!/usr/bin/env bash
# Run with Bash (including Git Bash). No network, package installation or real server.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
tmp=$(mktemp -d)
[[ -d $tmp && -n $tmp && $tmp != / ]] || exit 1
trap 'rm -rf -- "$tmp"' EXIT
project="$tmp/source tree"
mkdir -p "$project/src"
cp "$root/Start.sh" "$project/"
touch "$project"/{package.json,package-lock.json,launch.py,requirements.txt}
export TERMUX_VERSION=test

pkg() { exit 99; }
pip() { exit 98; }
node() { if [[ $1 == -p ]]; then echo "${PLATFORM:-android:arm64}"; fi; }
npm() {
    echo "$*" >> npm.log
    if [[ $1 == run ]]; then
        [[ -z ${FAIL_BUILD:-} ]] || return 1
        mkdir -p dist
        echo html > dist/index.html
    fi
}
python() {
    case $2 in
        'import sys;'*) echo cpython-test ;;
        venv) mkdir -p "$4/bin"
            printf '%s\n' '#!/usr/bin/env bash' 'if [[ $1 != -c ]]; then printf "%s\n" "$@" >> launch.log; fi' > "$4/bin/python"
            chmod +x "$4/bin/python" ;;
        pip) echo "$*" >> pip.log ;;
        *) exit 97 ;;
    esac
}
export -f pkg pip node npm python
run() { bash "$project/Start.sh" "$@"; }
cd "$tmp"
run --db 'my room.db' --port 8770
[[ $(<"$project/launch.log") == $'-X\nutf8\nlaunch.py\n--no-browser\n--db\nmy room.db\n--port\n8770' ]]
[[ $(<"$project/npm.log") == 'ci --include=dev --include=optional '*$'\nrun build' ]]
[[ $(<"$project/pip.log") == *'-r requirements.txt' ]]
: > "$project/npm.log"
: > "$project/pip.log"
PLATFORM=android:x64 run
[[ ! -s $project/npm.log && ! -s $project/pip.log ]]
echo changed > "$project/requirements.txt"
run
[[ -s $project/pip.log ]]
: > "$project/launch.log"
if PLATFORM=android:x64 run --rebuild; then exit 1; fi
[[ ! -s $project/npm.log ]]
if FAIL_BUILD=yes run --rebuild; then exit 1; fi
[[ -s $project/npm.log && ! -s $project/launch.log ]]
echo 'Termux launcher checks passed.'
