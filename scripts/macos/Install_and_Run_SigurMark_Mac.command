#!/usr/bin/env bash
set -e

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/scripts/setup_python.sh"
prepare_python runtime
if [[ $# -eq 0 ]]; then
    "$SIGURMARK_PYTHON" - "$ROOT" <<'PYTHON'
from pathlib import Path
from shlex import quote
import sys

launcher = Path(sys.argv[1]) / 'Install_and_Run_SigurMark_Mac.command'
desktop = Path.home() / 'Desktop'
shortcut = desktop / 'SigurMark.command'
if desktop.is_dir() and not shortcut.exists():
    try:
        with shortcut.open('x', encoding='utf-8') as script:
            script.write(f'#!/usr/bin/env bash\nexec bash {quote(str(launcher))}\n')
        shortcut.chmod(0o755)
    except OSError:
        pass
PYTHON
fi
exec "$SIGURMARK_PYTHON" "$ROOT/app.py" "$@"
