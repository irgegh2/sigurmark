#!/usr/bin/env python3
"""Build a native SigurMark application using the checkout's shared resources."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))

from sigurmark.paths import BRANDING, RESOURCES, WEB, application_icon, model_asset


def app_arguments(output, work):
    arguments = [
        '--name', 'SigurMark', '--onedir', '--windowed',
        '--distpath', str(output), '--workpath', str(work / 'build'), '--specpath', str(work),
        '--paths', str(ROOT / 'src'),
        '--add-data', f'{WEB}:sigurmark/web',
        '--add-data', f'{RESOURCES}:sigurmark/resources',
        '--collect-all', 'ultralytics',
        '--collect-all', 'torchvision',
    ]
    model = model_asset()
    if model.is_file() and not model.is_relative_to(RESOURCES):
        arguments += ['--add-data', f'{model}:sigurmark/resources/models']
    if sys.platform in ('win32', 'darwin'):
        arguments += ['--icon', str(application_icon(sys.platform))]
    return [*arguments, str(ROOT / 'app.py')]


def run_pyinstaller(arguments, work):
    # PyInstaller imports Ultralytics while discovering modules. Keep that
    # discovery step from installing packages outside the build lock.
    environment = {**os.environ, 'YOLO_AUTOINSTALL': 'false'}
    subprocess.run([sys.executable, '-m', 'PyInstaller', '--noconfirm', *arguments],
                   cwd=work, env=environment, check=True)


def windows_installer(app, output, work):
    payload = work / 'app_payload.zip'
    with ZipFile(payload, 'w', compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for path in sorted(app.rglob('*')):
            if path.is_file():
                archive.write(path, path.relative_to(app).as_posix())
    icon = BRANDING / 'icon.ico'
    run_pyinstaller([
        '--name', 'SigurMark_Setup', '--onefile', '--windowed',
        '--distpath', str(output), '--workpath', str(work / 'build'), '--specpath', str(work),
        '--add-data', f'{payload}:.', '--icon', str(icon), '--add-data', f'{icon}:.',
        str(ROOT / 'scripts' / 'windows' / 'installer_gui.py'),
    ], work)
    return output / 'SigurMark_Setup.exe'


def macos_dmg(app, output, work):
    staging = work / 'dmg'
    staging.mkdir()
    shutil.copytree(app, staging / app.name, symlinks=True)
    (staging / 'Applications').symlink_to('/Applications')
    image = output / 'SigurMark_macOS.dmg'
    subprocess.run(['hdiutil', 'create', '-volname', 'SigurMark', '-srcfolder', str(staging),
                    '-ov', '-format', 'UDZO', str(image)], check=True)
    return image


def publish(artifact, output, work):
    destination = output / artifact.name
    if artifact.is_file():
        artifact.replace(destination)
        return
    if destination.exists():
        previous = work / 'previous'
        destination.rename(previous)
        try:
            artifact.rename(destination)
        except OSError:
            previous.rename(destination)
            raise
    else:
        artifact.rename(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'dist')
    parser.add_argument('--dmg', action='store_true')
    parser.add_argument('--windows-installer', action='store_true')
    args = parser.parse_args()
    if args.dmg and sys.platform != 'darwin':
        parser.error('DMG собирается на macOS.')
    if args.windows_installer and os.name != 'nt':
        parser.error('Установщик EXE собирается на Windows.')
    if sys.platform == 'linux' and not shutil.which('objdump'):
        parser.error('Для сборки на Linux установите binutils (команда objdump).')
    destination = args.output_dir.resolve()
    destination.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='.sigurmark-build-', dir=destination) as folder:
        work = Path(folder)
        output = work / 'dist'
        run_pyinstaller(app_arguments(output, work), work)
        app = output / ('SigurMark.app' if sys.platform == 'darwin' else 'SigurMark')
        artifacts = [app]
        if args.dmg:
            artifacts.append(macos_dmg(app, output, work))
        if args.windows_installer:
            artifacts.append(windows_installer(app, output, work))
        for artifact in artifacts:
            publish(artifact, destination, work)
            print(destination / artifact.name)


if __name__ == '__main__':
    main()
