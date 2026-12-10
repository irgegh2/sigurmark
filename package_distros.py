import os
import shutil
import zipfile
import stat

ROOT_DIR = os.path.abspath(os.path.dirname(__file__))

LINUX_INSTALL_SH = """#!/bin/bash
# ==============================================================================
# SigurMark (СигурМарк) — Автоматический установщик и лаунчер для Linux
# Разработано компанией «СигурТех» (SigurTech)
# Подходит для: Ubuntu, Debian, Astra Linux, РОСА, Alt Linux, Fedora, Arch, Mint
# ==============================================================================

set -e

# Переход в рабочую папку со скриптом
cd "$(dirname "$0")" || exit 1
APP_DIR="$(pwd)"

echo "=================================================================="
echo "    SigurMark — Установка и запуск на Linux | СигурТех"
echo "=================================================================="
echo ""

# 1. Поиск Python 3
PYTHON_CMD=""
if command -v python3 &>/dev/null; then
    PYTHON_CMD="python3"
elif command -v python &>/dev/null && python --version 2>&1 | grep -q "Python 3"; then
    PYTHON_CMD="python"
fi

if [ -z "$PYTHON_CMD" ]; then
    echo "[!] Ошибка: Python 3 не обнаружен!"
    echo "Пожалуйста, установите Python 3 с помощью пакетного менеджера вашей системы:"
    echo "  Ubuntu / Debian / Astra / Mint:  sudo apt update && sudo apt install -y python3 python3-pip python3-venv python3-tk ffmpeg"
    echo "  ROSA / Fedora / RHEL / CentOS:   sudo dnf install -y python3 python3-pip python3-tkinter ffmpeg"
    echo "  Arch Linux / Manjaro:            sudo pacman -S --needed python python-pip tk ffmpeg"
    echo "  Alt Linux:                       sudo apt-get install python3 python3-module-virtualenv python3-module-tkinter ffmpeg"
    echo ""
    read -p "Нажмите Enter для выхода..."
    exit 1
fi

PY_VER=$($PYTHON_CMD --version 2>&1)
echo "[*] Обнаружен $PY_VER"

# 2. Проверка venv и создание виртуального окружения
if [ ! -d "venv" ]; then
    echo "[*] Создание изолированного виртуального окружения Python (venv)..."
    if ! $PYTHON_CMD -m venv venv 2>/dev/null; then
        echo "[!] Модуль python3-venv не установлен или вызвал ошибку."
        echo "[*] Попытка развертывания через virtualenv..."
        if command -v virtualenv &>/dev/null; then
            virtualenv venv
        else
            echo "[!] Предупреждение: venv не создан. Рекомендуется установить: sudo apt install -y python3-venv"
            echo "[*] Продолжаем с системным интерпретатором..."
        fi
    fi
fi

# Активация виртуального окружения, если оно существует
if [ -d "venv" ] && [ -f "venv/bin/activate" ]; then
    # shellcheck disable=SC1091
    source venv/bin/activate
    RUN_PYTHON="python3"
    echo "[+] Виртуальное окружение venv успешно активировано."
else
    RUN_PYTHON="$PYTHON_CMD"
fi

# 3. Установка зависимостей
if [ ! -f "venv/.installed_ok" ]; then
    echo "[*] Проверка и установка библиотек (requirements.txt)..."
    $RUN_PYTHON -m pip install --upgrade pip --quiet 2>/dev/null || true
    if [ -f "requirements.txt" ]; then
        if $RUN_PYTHON -m pip install -r requirements.txt; then
            touch "venv/.installed_ok" 2>/dev/null || true
            echo "[+] Все зависимости успешно установлены."
        else
            echo "[!] Предупреждение: некоторые библиотеки не установились, пробуем продолжить."
        fi
    fi
fi

# 4. Создание вспомогательного скрипта run_sigurmark.sh
cat << 'EOF' > run_sigurmark.sh
#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR" || exit 1
if [ -d "venv" ] && [ -f "venv/bin/activate" ]; then
    # shellcheck disable=SC1091
    source venv/bin/activate
fi
python3 app.py
EOF
chmod +x run_sigurmark.sh

# 5. Создание ярлыка SigurMark.desktop
RUN_SCRIPT="$APP_DIR/run_sigurmark.sh"
ICON_TARGET="$APP_DIR/icon.png"

DESKTOP_ENTRY="[Desktop Entry]
Version=2.0
Type=Application
Name=SigurMark
Comment=Система интеллектуальной разметки и маркировки данных (СигурТех)
Exec=/bin/bash -c \"$RUN_SCRIPT\"
Icon=$ICON_TARGET
Terminal=false
Categories=Utility;Graphics;Science;
"

TARGET_DIRS=()

# Системное меню приложений
APP_MENU_DIR="$HOME/.local/share/applications"
if [ ! -d "$APP_MENU_DIR" ]; then
    mkdir -p "$APP_MENU_DIR" 2>/dev/null || true
fi
if [ -d "$APP_MENU_DIR" ]; then
    TARGET_DIRS+=("$APP_MENU_DIR")
fi

# Рабочий стол (на английском и русском)
if [ -d "$HOME/Desktop" ]; then
    TARGET_DIRS+=("$HOME/Desktop")
fi
if [ -d "$HOME/Рабочий стол" ]; then
    TARGET_DIRS+=("$HOME/Рабочий стол")
fi

for dir in "${TARGET_DIRS[@]}"; do
    TARGET_FILE="$dir/SigurMark.desktop"
    echo "$DESKTOP_ENTRY" > "$TARGET_FILE"
    chmod +x "$TARGET_FILE"
    if command -v gio &>/dev/null; then
        gio set "$TARGET_FILE" metadata::trusted true 2>/dev/null || true
    fi
    echo "[+] Ярлык создан: $TARGET_FILE"
done

# 6. Запуск приложения
echo ""
echo "=================================================================="
echo "    Запуск SigurMark..."
echo "    Веб-интерфейс доступен по адресу: http://127.0.0.1:5000"
echo "=================================================================="
echo ""

$RUN_PYTHON app.py

EXIT_CODE=$?
if [ $EXIT_CODE -ne 0 ]; then
    echo ""
    echo "[!] Приложение завершилось с кодом $EXIT_CODE."
    read -p "Нажмите Enter для выхода..."
fi
"""

LINUX_RUN_SH = """#!/bin/bash
# ==============================================================================
# SigurMark — Быстрый запуск для Linux | СигурТех
# ==============================================================================
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

if [ -d "venv" ] && [ -f "venv/bin/activate" ]; then
    # shellcheck disable=SC1091
    source venv/bin/activate
fi

python3 app.py
"""

LINUX_BUILD_SH = """#!/bin/bash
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
pyinstaller --noconfirm \\
    --name="SigurMark" \\
    --windowed \\
    --onedir \\
    --add-data="static:static" \\
    --add-data="demo_dataset:demo_dataset" \\
    --add-data="SigurMark.png:." \\
    --add-data="icon.png:." \\
    --add-data="icon.ico:." \\
    --add-data="demo_video.mp4:." \\
    --add-data="yolov8n.pt:." \\
    --collect-all ultralytics \\
    --collect-all torchvision \\
    --hidden-import torchvision \\
    --hidden-import torchvision.ops \\
    --hidden-import webview \\
    --hidden-import bottle \\
    --hidden-import cv2 \\
    --hidden-import fpdf \\
    --hidden-import PIL \\
    --hidden-import numpy \\
    --clean \\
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
"""

LINUX_README = """================================================================================
       SigurMark (СигурМарк) — Руководство по установке и запуску на Linux
       Разработано компанией «СигурТех» (SigurTech)
================================================================================

SigurMark нативно поддерживает любые дистрибутивы Linux:
Ubuntu, Debian, Astra Linux Special Edition, РОСА Линукс, Alt Linux, 
Fedora, Red Hat Enterprise Linux, Arch Linux, Manjaro, Linux Mint.

--------------------------------------------------------------------------------
1. БЫСТРЫЙ ЗАПУСК В ОДИН ШАГ
--------------------------------------------------------------------------------
Откройте терминал в папке с распакованным дистрибутивом и выполните команду:

    bash install_and_run_linux.sh

Скрипт автоматически:
 1. Проверит наличие Python 3 и системных библиотек.
 2. Развернет изолированное виртуальное окружение (venv).
 3. Установит все необходимые библиотеки из requirements.txt.
 4. Создаст готовый ярлык «SigurMark.desktop» на Рабочем столе и в системном меню.
 5. Запустит приложение и откроет интерфейс в браузере (http://127.0.0.1:5000).

--------------------------------------------------------------------------------
2. СИСТЕМНЫЕ ЗАВИСИМОСТИ (если Python не установлен)
--------------------------------------------------------------------------------
• Ubuntu / Debian / Astra Linux / Linux Mint:
    sudo apt update
    sudo apt install -y python3 python3-pip python3-venv python3-tk ffmpeg

• РОСА Линукс / Fedora / RHEL / CentOS:
    sudo dnf install -y python3 python3-pip python3-tkinter ffmpeg

• Arch Linux / Manjaro:
    sudo pacman -S --needed python python-pip tk ffmpeg

• Alt Linux (Альт Рабочая станция / Образование):
    sudo apt-get update
    sudo apt-get install python3 python3-module-virtualenv python3-module-tkinter ffmpeg

--------------------------------------------------------------------------------
3. ЗАПУСК ПОСЛЕ УСТАНОВКИ
--------------------------------------------------------------------------------
После первой установки запускать программу можно любым удобным способом:
 1. Двойным кликом по ярлыку «SigurMark» на Рабочем столе.
 2. Из меню приложений (категория «Утилиты / Графика»).
 3. Через терминал:
        ./run_sigurmark.sh
"""

MAC_INSTALL_COMMAND = """#!/bin/bash
# ==============================================================================
# SigurMark — Лаунчер и установщик для macOS | СигурТех
# Автоматическая настройка окружения, установка зависимостей и запуск в 1 клик
# ==============================================================================

# Переход в папку со скриптом
cd "$(dirname "$0")" || exit 1

echo "=================================================================="
echo "    SigurMark — Система разметки данных | СигурТех"
echo "=================================================================="
echo ""

# 1. Поиск интерпретатора Python 3
PYTHON_CMD=""
if command -v python3 &>/dev/null; then
    PYTHON_CMD="python3"
elif command -v python &>/dev/null && python --version 2>&1 | grep -q "Python 3"; then
    PYTHON_CMD="python"
fi

if [ -z "$PYTHON_CMD" ]; then
    echo "[!] Ошибка: Python 3 не обнаружен на вашем Mac!"
    echo "Установите Python 3 с официального сайта: https://www.python.org"
    echo "или через Homebrew: brew install python"
    echo ""
    read -p "Нажмите Enter для выхода..."
    exit 1
fi

PY_VER=$($PYTHON_CMD --version 2>&1)
echo "[*] Обнаружен $PY_VER"

# 2. Создание изолированного виртуального окружения Python (venv)
if [ ! -d "venv" ]; then
    echo "[*] Первый запуск: создаем изолированное окружение Python (venv)..."
    $PYTHON_CMD -m venv venv
fi

# Активация venv
if [ -f "venv/bin/activate" ]; then
    # shellcheck disable=SC1091
    source venv/bin/activate
fi

# Установка зависимостей при первом запуске
if [ ! -f "venv/.installed_ok" ]; then
    echo "[*] Проверка и установка библиотек (requirements.txt)..."
    python -m pip install --upgrade pip --quiet
    if [ -f "requirements.txt" ]; then
        python -m pip install -r requirements.txt
        touch "venv/.installed_ok" 2>/dev/null || true
    fi
fi

# 3. Создание ярлыка на Рабочем столе macOS (~/Desktop)
DESKTOP_DIR="$HOME/Desktop"
DESKTOP_SHORTCUT="$DESKTOP_DIR/SigurMark.command"
APP_DIR="$(pwd)"

if [ -d "$DESKTOP_DIR" ] && [ ! -f "$DESKTOP_SHORTCUT" ]; then
    echo "[*] Создание ярлыка запуска на Рабочем столе..."
    cat << EOF > "$DESKTOP_SHORTCUT"
#!/bin/bash
cd "$APP_DIR" || exit 1
bash "./Install_and_Run_SigurMark_Mac.command"
EOF
    chmod +x "$DESKTOP_SHORTCUT"
    echo "[+] Ярлык 'SigurMark.command' создан на Рабочем столе!"
fi

# 4. Запуск приложения SigurMark
echo ""
echo "=================================================================="
echo "    Запуск сервера SigurMark..."
echo "=================================================================="
echo ""

python app.py

EXIT_CODE=$?
if [ $EXIT_CODE -ne 0 ]; then
    echo ""
    echo "[!] Приложение завершило работу с кодом $EXIT_CODE."
    read -p "Нажмите Enter для выхода..."
fi
"""

MAC_BUILD_SH = """#!/bin/bash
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
pyinstaller --noconfirm \\
    --name="SigurMark" \\
    --windowed \\
    --onedir \\
    --add-data="static:static" \\
    --add-data="demo_dataset:demo_dataset" \\
    --add-data="SigurMark.png:." \\
    --add-data="icon.png:." \\
    --add-data="icon.ico:." \\
    --add-data="demo_video.mp4:." \\
    --add-data="yolov8n.pt:." \\
    --collect-all ultralytics \\
    --collect-all torchvision \\
    --hidden-import torchvision \\
    --hidden-import torchvision.ops \\
    --hidden-import webview \\
    --hidden-import bottle \\
    --hidden-import cv2 \\
    --hidden-import fpdf \\
    --hidden-import PIL \\
    --hidden-import numpy \\
    --clean \\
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

hdiutil create -volname "SigurMark" \\
    -srcfolder "$DMG_STAGING" \\
    -ov -format UDZO \\
    "$DMG_NAME"

rm -rf "$DMG_STAGING"

echo ""
echo "=================================================================="
echo "    Сборка для macOS успешно завершена!"
echo "    Приложение:  dist/SigurMark.app"
echo "    Образ диска: $DMG_NAME"
echo "=================================================================="
"""

MAC_README = """================================================================================
       SigurMark (СигурМарк) — Руководство по установке и запуску на macOS
       Разработано компанией «СигурТех» (SigurTech)
================================================================================

SigurMark полностью оптимизирован для работы на macOS (Apple Silicon M1/M2/M3/M4 
и Intel Core):
• Поддержка горячих клавиш macOS: Cmd+Z, Cmd+C, Cmd+V, Cmd+Shift+V.
• Рендеринг кириллических PDF-досье через системные шрифты macOS.
• Автоматическое управление окном и встроенным веб-сервером.

--------------------------------------------------------------------------------
1. БЫСТРЫЙ ЗАПУСК В ОДИН КЛИК (Рекомендуется)
--------------------------------------------------------------------------------
1. Распакуйте архив в любую удобную папку.
2. Дважды кликните по файлу:
       Install_and_Run_SigurMark_Mac.command
"""


def write_file_lf(path, content):
    content = content.replace("\r\n", "\n").strip() + "\n"
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)


def copy_tree_clean(src, dst):
    if os.path.exists(dst):
        shutil.rmtree(dst)
    os.makedirs(dst, exist_ok=True)
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in ('__pycache__', '.git', 'venv', 'venv_build', '.system_generated')]
        rel = os.path.relpath(root, src)
        target_dir = os.path.join(dst, rel)
        os.makedirs(target_dir, exist_ok=True)
        for f in files:
            if f.endswith('.pyc') or f.startswith('.'):
                continue
            shutil.copy2(os.path.join(root, f), os.path.join(target_dir, f))


def build_platform_zip(source_dir, top_level_folder, zip_output_path):
    print(f"[*] Packaging {zip_output_path} with top-level folder '{top_level_folder}'...")
    with zipfile.ZipFile(zip_output_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for root, dirs, files in os.walk(source_dir):
            dirs[:] = [d for d in dirs if d not in ('__pycache__', '.git', 'venv', 'venv_build')]
            for f in sorted(files):
                local_path = os.path.join(root, f)
                rel_path = os.path.relpath(local_path, source_dir)
                arcname = f"{top_level_folder}/{rel_path.replace(os.sep, '/')}"

                with open(local_path, "rb") as fp:
                    data = fp.read()

                zinfo = zipfile.ZipInfo(filename=arcname)
                zinfo.create_system = 3
                
                lower_name = f.lower()
                if lower_name.endswith('.sh') or lower_name.endswith('.command'):
                    zinfo.external_attr = 0o755 << 16
                else:
                    zinfo.external_attr = 0o644 << 16
                
                zf.writestr(zinfo, data)
    print(f"[+] Created {zip_output_path} ({os.path.getsize(zip_output_path):,} bytes)")


def main():
    print("=== STARTING SIGURMARK CROSS-PLATFORM PACKAGING ===")

    # 1. Write scripts in root
    write_file_lf(os.path.join(ROOT_DIR, "install_and_run_linux.sh"), LINUX_INSTALL_SH)
    write_file_lf(os.path.join(ROOT_DIR, "run_sigurmark.sh"), LINUX_RUN_SH)
    write_file_lf(os.path.join(ROOT_DIR, "build_linux_bin.sh"), LINUX_BUILD_SH)
    write_file_lf(os.path.join(ROOT_DIR, "README_Linux.txt"), LINUX_README)

    write_file_lf(os.path.join(ROOT_DIR, "Install_and_Run_SigurMark_Mac.command"), MAC_INSTALL_COMMAND)
    write_file_lf(os.path.join(ROOT_DIR, "build_macos_app.sh"), MAC_BUILD_SH)
    write_file_lf(os.path.join(ROOT_DIR, "README_macOS.txt"), MAC_README)

    # 2. Prepare Release_Linux directory
    release_linux = os.path.join(ROOT_DIR, "Release_Linux")
    if os.path.exists(release_linux):
        shutil.rmtree(release_linux)
    os.makedirs(release_linux, exist_ok=True)

    common_files = [
        "app.py",
        "storage.py",
        "projects.py",
        "inference.py",
        "jobs.py",
        "project_drafts.py",
        "project_database.py",
        "media.py",
        "dossier.py",
        "requirements.txt",
        "README.md",
        "SigurMark.png",
        "icon.png",
        "icon.ico",
        "demo_video.mp4",
        "yolov8n.pt",
        "yolov8n.onnx"
    ]
    for fn in common_files:
        src = os.path.join(ROOT_DIR, fn)
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(release_linux, fn))

    copy_tree_clean(os.path.join(ROOT_DIR, "static"), os.path.join(release_linux, "static"))
    copy_tree_clean(os.path.join(ROOT_DIR, "demo_dataset"), os.path.join(release_linux, "demo_dataset"))

    write_file_lf(os.path.join(release_linux, "install_and_run_linux.sh"), LINUX_INSTALL_SH)
    write_file_lf(os.path.join(release_linux, "run_sigurmark.sh"), LINUX_RUN_SH)
    write_file_lf(os.path.join(release_linux, "build_linux_bin.sh"), LINUX_BUILD_SH)
    write_file_lf(os.path.join(release_linux, "README_Linux.txt"), LINUX_README)

    # 3. Prepare Release_macOS directory
    release_macos = os.path.join(ROOT_DIR, "Release_macOS")
    if os.path.exists(release_macos):
        shutil.rmtree(release_macos)
    os.makedirs(release_macos, exist_ok=True)

    for fn in common_files:
        src = os.path.join(ROOT_DIR, fn)
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(release_macos, fn))

    copy_tree_clean(os.path.join(ROOT_DIR, "static"), os.path.join(release_macos, "static"))
    copy_tree_clean(os.path.join(ROOT_DIR, "demo_dataset"), os.path.join(release_macos, "demo_dataset"))

    write_file_lf(os.path.join(release_macos, "Install_and_Run_SigurMark_Mac.command"), MAC_INSTALL_COMMAND)
    write_file_lf(os.path.join(release_macos, "build_macos_app.sh"), MAC_BUILD_SH)
    write_file_lf(os.path.join(release_macos, "README_macOS.txt"), MAC_README)

    # 4. Pack Linux ZIP
    linux_zip_root = os.path.join(ROOT_DIR, "SigurMark_Linux_Installer.zip")
    build_platform_zip(release_linux, "SigurMark_Linux", linux_zip_root)

    # 5. Pack macOS ZIP
    mac_zip_root = os.path.join(ROOT_DIR, "SigurMark_macOS_Installer.zip")
    build_platform_zip(release_macos, "SigurMark_macOS", mac_zip_root)

    release_dir = os.path.join(ROOT_DIR, "Release")
    os.makedirs(release_dir, exist_ok=True)
    shutil.copy2(linux_zip_root, os.path.join(release_dir, "SigurMark_Linux_Installer.zip"))
    shutil.copy2(mac_zip_root, os.path.join(release_dir, "SigurMark_macOS_Installer.zip"))

    print("\n=== SIGURMARK CROSS-PLATFORM PACKAGING COMPLETED ===")


if __name__ == "__main__":
    main()
