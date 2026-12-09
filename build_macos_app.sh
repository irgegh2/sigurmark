#!/bin/bash
# ==============================================================================
# SigurMark — Сборка нативного пакета .app и .dmg для macOS | СигурТех
# ==============================================================================

set -e

cd "$(dirname "$0")" || exit 1

echo "=================================================================="
echo "    SigurMark — Сборка пакета .app и .dmg для macOS"
echo "=================================================================="

# 1. Проверка Python 3
if ! command -v python3 &>/dev/null; then
    echo "[!] Ошибка: Python 3 не найден. Установите Python 3."
    exit 1
fi

# 2. Создание сборочного окружения
if [ ! -d "venv_build" ]; then
    echo "[*] Создание виртуального окружения сборки..."
    python3 -m venv venv_build
fi
# shellcheck disable=SC1091
source venv_build/bin/activate

echo "[*] Установка зависимостей и PyInstaller..."
pip install --upgrade pip --quiet
pip install -r requirements.txt --quiet
pip install pyinstaller --quiet

# 3. Очистка прошлых сборок
rm -rf build dist "SigurMark_macOS.dmg"

echo "[*] Компиляция SigurMark.app через PyInstaller..."
pyinstaller --noconfirm \
    --name="SigurMark" \
    --windowed \
    --onedir \
    --add-data="static:static" \
    --add-data="demo_dataset:demo_dataset" \
    --add-data="SigurMark.png:." \
    --add-data="icon.png:." \
    --add-data="icon.ico:." \
    --add-data="demo_video.mp4:." \
    --add-data="yolov8n.pt:." \
    --collect-all ultralytics \
    --collect-all torchvision \
    --hidden-import torchvision \
    --hidden-import torchvision.ops \
    --hidden-import webview \
    --hidden-import bottle \
    --hidden-import cv2 \
    --hidden-import fpdf \
    --hidden-import PIL \
    --hidden-import numpy \
    --clean \
    app.py

if [ -f "yolov8n.onnx" ]; then
    cp -f "yolov8n.onnx" "dist/SigurMark.app/Contents/MacOS/" 2>/dev/null || true
    cp -f "yolov8n.onnx" "dist/SigurMark.app/Contents/Resources/" 2>/dev/null || true
fi

# 4. Создание дистрибутивного образа DMG с ярлыком Applications
echo "[*] Сборка дистрибутива DMG для распространения..."
APP_BUNDLE="dist/SigurMark.app"
DMG_NAME="SigurMark_macOS.dmg"
DMG_STAGING="dist/dmg_staging"

rm -rf "$DMG_STAGING" "$DMG_NAME"
mkdir -p "$DMG_STAGING"

cp -R "$APP_BUNDLE" "$DMG_STAGING/"
ln -s /Applications "$DMG_STAGING/Applications"

hdiutil create -volname "SigurMark" \
    -srcfolder "$DMG_STAGING" \
    -ov -format UDZO \
    "$DMG_NAME"

rm -rf "$DMG_STAGING"

echo ""
echo "=================================================================="
echo "    Сборка для macOS успешно завершена!"
echo "    Приложение:  dist/SigurMark.app"
echo "    Образ диска: $DMG_NAME"
echo "=================================================================="
