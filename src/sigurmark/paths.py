"""Locations for read-only resources, source checkouts and installed apps."""

import os
from pathlib import Path
import sys


PACKAGE = Path(__file__).resolve().parent
RESOURCES = PACKAGE / 'resources'
WEB = PACKAGE / 'web'
DEMO_IMAGES = RESOURCES / 'demos' / 'images'
DEMO_VIDEO = RESOURCES / 'demos' / 'demo_video.mp4'
BRANDING = RESOURCES / 'branding'


def application_icon(platform):
    """Select the native format for the window and packaged executable."""
    filename = {'darwin': 'icon.icns', 'win32': 'icon.ico'}.get(platform, 'icon.png')
    return BRANDING / filename


def installation_paths():
    if getattr(sys, 'frozen', False):
        executable_dir = Path(sys.executable).resolve().parent
        installation = next((parent for parent in (executable_dir, *executable_dir.parents)
                             if parent.suffix.lower() == '.app'), executable_dir)
        return installation, executable_dir

    # An editable installation still refers to the source checkout. A wheel
    # installation has no legacy workspace beside the installed Python package.
    checkout = PACKAGE.parent.parent
    if PACKAGE.parent.name == 'src' and (checkout / 'app.py').is_file():
        return checkout, checkout
    return PACKAGE, PACKAGE


def model_asset():
    installation, previous_root = installation_paths()
    bundled = RESOURCES / 'models' / 'yolov8n.pt'
    configured = os.environ.get('SIGURMARK_MODEL_DIR')
    candidates = [
        bundled,
        previous_root / 'yolov8n.pt',
        installation / 'Локальные материалы' / 'Модели' / 'yolov8n.pt',
    ]
    if configured:
        candidates.insert(0, Path(configured).expanduser() / 'yolov8n.pt')
    return next((path for path in candidates if path.is_file()), bundled)
