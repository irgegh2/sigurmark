#!/usr/bin/env python3
"""Build the Windows application and its single-file installer."""

from pathlib import Path
import subprocess
import sys


if __name__ == '__main__':
    build = Path(__file__).resolve().parents[1] / 'build.py'
    command = [sys.executable, str(build), '--windows-installer', *sys.argv[1:]]
    raise SystemExit(subprocess.run(command).returncode)
