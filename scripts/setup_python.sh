#!/usr/bin/env bash
# Sourced by the launchers with ROOT set to the checkout or source distribution.

prepare_python() {
    local profile="$1"
    if [[ -x "$ROOT/venv/bin/python" ]]; then
        SIGURMARK_PYTHON="$ROOT/venv/bin/python"
    else
        local python_cmd
        python_cmd="$(command -v python3.12 || command -v python3 || true)"
        if [[ -z "$python_cmd" ]]; then
            echo "Установите Python 3.12 для запуска из исходников." >&2
            return 1
        fi
        "$python_cmd" -c 'import sys; sys.exit(sys.version_info[:2] != (3, 12))' || {
            echo "Установите Python 3.12 для запуска из исходников." >&2
            return 1
        }
        "$python_cmd" -m venv "$ROOT/venv" || return
        SIGURMARK_PYTHON="$ROOT/venv/bin/python"
    fi
    "$SIGURMARK_PYTHON" -c 'import sys; sys.exit(sys.version_info[:2] != (3, 12))' || {
        echo "Окружение venv должно использовать Python 3.12." >&2
        return 1
    }
    local requirements="$ROOT/requirements/$profile.txt"
    local stamp="$ROOT/venv/.sigurmark-$profile"
    local digest
    digest="$("$SIGURMARK_PYTHON" -c 'import hashlib, pathlib, sys; print(hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest())' "$requirements")" || return
    if [[ ! -f "$stamp" || "$(<"$stamp")" != "$digest" ]]; then
        "$SIGURMARK_PYTHON" -m pip install -r "$requirements" || return
        printf '%s\n' "$digest" > "$stamp"
    fi
}
