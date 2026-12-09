#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SigurMark (СигурМарк) — Скрипт полной автоматической сборки дистрибутива и инсталлятора
Разработано компанией «СигурТех» (SigurTech).
1. Компиляция SigurMark через PyInstaller в режиме --onedir --noconsole
2. Упаковка папки программы в архив app_payload.zip
3. Компиляция графического установщика installer_gui.py в единый SigurMark_Setup.exe
4. Очистка временных папок build/ и артефактов
"""

import os
import sys
import shutil
import zipfile
import subprocess
import time


def terminate_stale_processes():
    """Завершает зависшие процессы предыдущих сборок."""
    for proc_name in ["SigurMark.exe", "SigurMark_Setup.exe", "SODO.exe", "SODO_Setup.exe"]:
        try:
            subprocess.run(
                ["taskkill", "/F", "/IM", proc_name, "/T"],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
            )
        except Exception:
            pass


def clean_temp_folders(project_dir):
    """Очищает промежуточные каталоги сборки."""
    dirs_to_clean = [
        os.path.join(project_dir, "build"),
        os.path.join(project_dir, "dist"),
        os.path.join(project_dir, "__pycache__"),
        os.path.join(project_dir, "workspace"),
        os.path.join(project_dir, "sigurmark_exports"),
        os.path.join(project_dir, "sodo_exports")
    ]
    for d in dirs_to_clean:
        if os.path.exists(d):
            try:
                shutil.rmtree(d, ignore_errors=True)
            except Exception:
                pass

    files_to_clean = [
        os.path.join(project_dir, "SigurMark.spec"),
        os.path.join(project_dir, "SigurMark_Setup.spec"),
        os.path.join(project_dir, "SODO.spec"),
        os.path.join(project_dir, "SODO_Setup.spec"),
        os.path.join(project_dir, "app_payload.zip")
    ]
    for f in files_to_clean:
        if os.path.exists(f):
            try:
                os.remove(f)
            except Exception:
                pass


def pack_folder_to_zip(source_dir, zip_filepath):
    """Быстро и надежно упаковывает папку в ZIP-архив."""
    print(f"[*] Упаковка {source_dir} -> {os.path.basename(zip_filepath)}...")
    start_t = time.time()
    with zipfile.ZipFile(zip_filepath, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for root, dirs, files in os.walk(source_dir):
            for file in files:
                abs_file = os.path.join(root, file)
                rel_file = os.path.relpath(abs_file, source_dir)
                zf.write(abs_file, rel_file)
    elapsed = time.time() - start_t
    size_mb = os.path.getsize(zip_filepath) / (1024 * 1024)
    print(f"[+] Архив успешно создан: {size_mb:.1f} МБ (за {elapsed:.1f} сек)")


def main():
    print("=" * 68)
    print("  SigurMark — Сборка дистрибутива и установщика | СигурТех")
    print("=" * 68)

    project_dir = os.path.dirname(os.path.abspath(__file__))
    dist_dir = os.path.join(project_dir, "dist")
    sigur_onedir = os.path.join(dist_dir, "SigurMark")
    payload_zip = os.path.join(project_dir, "app_payload.zip")
    installer_gui = os.path.join(project_dir, "installer_gui.py")
    release_dir = os.path.join(project_dir, "Release")
    icon_path = os.path.join(project_dir, "icon.ico")

    terminate_stale_processes()
    clean_temp_folders(project_dir)

    # =========================================================================
    # ЭТАП 1: Компиляция ядра SigurMark (--onedir --noconsole)
    # =========================================================================
    print("\n[1/4] Компиляция приложения SigurMark.exe (--onedir --noconsole)...")
    cmd_sigur = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--name", "SigurMark",
        "--onedir",
        "--noconsole",
        "--add-data", f"{os.path.join(project_dir, 'static')};static",
        "--add-data", f"{os.path.join(project_dir, 'demo_dataset')};demo_dataset",
        "--collect-all", "ultralytics",
        "--collect-all", "torchvision",
        "--hidden-import", "torchvision",
        "--hidden-import", "torchvision.ops",
        "--hidden-import", "webview",
        "--hidden-import", "bottle",
        "--hidden-import", "clr",
        "--hidden-import", "pythonnet",
        "--hidden-import", "cv2",
        "--hidden-import", "fpdf",
        "--hidden-import", "reportlab",
        "--hidden-import", "PIL",
        "--hidden-import", "numpy",
        "--clean"
    ]

    if os.path.exists(icon_path):
        cmd_sigur.extend(["--icon", icon_path])

    # Добавляем бинарные ресурсы и логотипы
    for asset in ["SigurMark.png", "icon.png", "icon.ico", "yolov8n.pt", "yolov8n.onnx", "demo_video.mp4"]:
        asset_p = os.path.join(project_dir, asset)
        if os.path.exists(asset_p):
            cmd_sigur.extend(["--add-data", f"{asset_p};."])

    cmd_sigur.append(os.path.join(project_dir, "app.py"))

    res_sigur = subprocess.run(cmd_sigur, cwd=project_dir)
    if res_sigur.returncode != 0:
        print(f"[!] Ошибка компиляции SigurMark (код {res_sigur.returncode})")
        sys.exit(res_sigur.returncode)

    # Копирование ресурсов напрямую в dist/SigurMark
    for asset in ["demo_dataset", "demo_video.mp4", "yolov8n.pt", "yolov8n.onnx", "SigurMark.png", "icon.png", "icon.ico"]:
        src = os.path.join(project_dir, asset)
        dst = os.path.join(sigur_onedir, asset)
        if os.path.exists(src):
            if os.path.isdir(src) and not os.path.exists(dst):
                shutil.copytree(src, dst)
            elif os.path.isfile(src) and not os.path.exists(dst):
                shutil.copyfile(src, dst)

    run_bat = os.path.join(sigur_onedir, "run_sigurmark.bat")
    with open(run_bat, "w", encoding="utf-8") as f:
        f.write("@echo off\nstart \"\" \"%~dp0SigurMark.exe\"\n")

    # =========================================================================
    # ЭТАП 2: Упаковка dist/SigurMark в app_payload.zip
    # =========================================================================
    print("\n[2/4] Создание сжатого архива app_payload.zip...")
    pack_folder_to_zip(sigur_onedir, payload_zip)

    # =========================================================================
    # ЭТАП 3: Сборка инсталлятора SigurMark_Setup.exe (--onefile --noconsole)
    # =========================================================================
    print("\n[3/4] Сборка единого установщика SigurMark_Setup.exe...")
    cmd_installer = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--name", "SigurMark_Setup",
        "--onefile",
        "--noconsole",
        "--add-data", f"{payload_zip};.",
        "--clean",
        installer_gui
    ]

    if os.path.exists(icon_path):
        cmd_installer.extend([
            "--icon", icon_path,
            "--add-data", f"{icon_path};."
        ])

    res_inst = subprocess.run(cmd_installer, cwd=project_dir)
    if res_inst.returncode != 0:
        print(f"[!] Ошибка компиляции установщика (код {res_inst.returncode})")
        sys.exit(res_inst.returncode)

    built_setup_exe = os.path.join(dist_dir, "SigurMark_Setup.exe")
    if not os.path.exists(built_setup_exe):
        print(f"[!] Файл {built_setup_exe} не найден!")
        sys.exit(1)

    # =========================================================================
    # ЭТАП 4: Публикация и очистка
    # =========================================================================
    print("\n[4/4] Финализация и сохранение дистрибутивов...")
    os.makedirs(release_dir, exist_ok=True)
    final_setup_root = os.path.join(project_dir, "SigurMark_Setup.exe")
    final_setup_release = os.path.join(release_dir, "SigurMark_Setup.exe")

    # Сохраняем в корень и в папку Release
    shutil.copyfile(built_setup_exe, final_setup_root)
    shutil.copyfile(built_setup_exe, final_setup_release)

    # Чистим временные папки сборки build, dist, spec
    clean_temp_folders(project_dir)

    setup_size_mb = os.path.getsize(final_setup_root) / (1024 * 1024)

    print("\n" + "=" * 68)
    print("  СБОРКА УСПЕШНО ЗАВЕРШЕНА!")
    print("=" * 68)
    print(f"[+] Итоговый установщик: {final_setup_root} ({setup_size_mb:.1f} МБ)")
    print(f"[+] Копия в релизах:    {final_setup_release}")
    print("[+] Временные каталоги (build/, dist/, app_payload.zip) очищены.")
    print("=" * 68)


if __name__ == '__main__':
    main()
