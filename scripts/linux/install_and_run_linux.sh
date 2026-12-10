#!/usr/bin/env bash
set -e

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/scripts/setup_python.sh"
prepare_python runtime

applications="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$applications"
"$SIGURMARK_PYTHON" - "$ROOT" "$applications/sigurmark.desktop" <<'PY'
from pathlib import Path
import shutil
import sys

root, entry = map(Path, sys.argv[1:])

def desktop_value(path):
    return str(path).replace('\\', '\\\\').replace('\n', '\\n')

def exec_argument(path):
    path = str(path).replace('%', '%%')
    path = ''.join('\\' + ch if ch in '\\"\x60$' else ch for ch in path)
    return '"' + path.replace('\\', '\\\\') + '"'

entry.write_text(
    '[Desktop Entry]\nType=Application\nName=SigurMark\n'
    f'Exec={exec_argument(root / "scripts/linux/run_sigurmark.sh")}\n'
    f'Icon={desktop_value(root / "src/sigurmark/resources/branding/icon.png")}\n'
    'Terminal=false\nCategories=Graphics;Video;\n',
    encoding='utf-8',
)
for name in ('Desktop', 'Рабочий стол'):
    desktop = Path.home() / name
    shortcut = desktop / 'SigurMark.desktop'
    if desktop.is_dir() and not shortcut.exists():
        try:
            with entry.open('rb') as original, shortcut.open('xb') as copy:
                shutil.copyfileobj(original, copy)
            shortcut.chmod(0o755)
        except OSError:
            pass
PY
exec "$SIGURMARK_PYTHON" "$ROOT/app.py" "$@"
