#!/usr/bin/env python3
"""Create source distributions without copying user projects or rewriting launchers."""

import argparse
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))

from sigurmark.paths import model_asset


COMMON = ('app.py', 'README.md', 'pyproject.toml', 'uv.lock', 'requirements.txt',
          'src/sigurmark', 'requirements', 'docs', 'scripts/build.py', 'scripts/setup_python.sh')
PLATFORMS = {
    'macOS': ('scripts/macos', 'Install_and_Run_SigurMark_Mac.command'),
    'Linux': ('scripts/linux', 'install_and_run_linux.sh', 'run_sigurmark.sh'),
}
SKIP = {'__pycache__', '.DS_Store', '.git'}


def source_files(paths):
    for relative in paths:
        path = ROOT / relative
        if path.is_file():
            yield path
            continue
        for item in sorted(path.rglob('*')):
            if (item.is_file() and not item.is_symlink() and item.suffix != '.pyc'
                    and not SKIP.intersection(item.relative_to(ROOT).parts)
                    and item.suffix not in ('.onnx', '.pt')):
                yield item


def package(platform, output):
    filename = f'SigurMark_{platform}_Installer.zip'
    prefix = f'SigurMark_{platform}'
    weights = model_asset()
    with TemporaryDirectory(dir=output, prefix='.package-') as name:
        target = Path(name) / filename
        with ZipFile(target, 'w', ZIP_DEFLATED, compresslevel=6) as archive:
            for path in source_files((*COMMON, *PLATFORMS[platform])):
                archive.write(path, f'{prefix}/{path.relative_to(ROOT).as_posix()}')
            if weights.is_file():
                archive.write(weights, f'{prefix}/src/sigurmark/resources/models/yolov8n.pt')
        target.replace(output / filename)
    return output / filename


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'dist')
    args = parser.parse_args()
    output = args.output_dir.resolve()
    output.mkdir(parents=True, exist_ok=True)
    for platform in PLATFORMS:
        print(package(platform, output))


if __name__ == '__main__':
    main()
