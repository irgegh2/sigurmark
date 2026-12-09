#!/bin/bash
# ==============================================================================
# SigurMark — Сборка нативного Linux-бинарника через PyInstaller | СигурТех
# ==============================================================================

set -e

cd "$(dirname "$0")" || exit 1

echo "=================================================================="
echo "    Сборка нативного Linux-бинарника SigurMark (PyInstaller)"
echo "=================================================================="

# 1. Проверка Python 3
if ! command -v python3 &>/dev/null; then
    echo "[!] Ошибка: Python 3 не найден. Установите python3, python3-pip и python3-venv."
    exit 1
fi

# 2. Инициализация виртуального окружения для сборки
if [ ! -d "venv_build" ]; then
    echo "[*] Создание окружения сборки..."
    python3 -m venv venv_build
fi
# shellcheck disable=SC1091
source venv_build/bin/activate

echo "[*] Установка сборочных библиотек..."
pip install --upgrade pip --quiet
pip install -r requirements.txt --quiet
pip install pyinstaller --quiet

# 3. Очистка старых билдов
rm -rf build dist

echo "[*] Компиляция приложения в dist/SigurMark..."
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
    cp -f "yolov8n.onnx" "dist/SigurMark/" 2>/dev/null || true
fi

echo ""
echo "=================================================================="
echo "    Сборка Linux-бинарника успешно завершена!"
echo "    Исполняемый каталог: dist/SigurMark/"
echo "    Бинарник для запуска: dist/SigurMark/SigurMark"
echo "=================================================================="
