#!/usr/bin/env python3
"""Compatibility launcher for existing scripts and PyInstaller."""

import os
from pathlib import Path
import sys


if sys.stdout is None:
    sys.stdout = open(os.devnull, 'w', encoding='utf-8')
if sys.stderr is None:
    sys.stderr = open(os.devnull, 'w', encoding='utf-8')


if not getattr(sys, 'frozen', False):
    source = Path(__file__).resolve().parent / 'src'
    if source.is_dir():
        sys.path.insert(0, str(source))

from sigurmark.desktop import main
from sigurmark.server import create_server


if __name__ == '__main__':
    main()
