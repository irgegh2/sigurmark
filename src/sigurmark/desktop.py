"""Desktop window, command-line options and lifecycle."""

import os
import json
import shutil
import subprocess
from tempfile import TemporaryDirectory
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

from .paths import application_icon
from .server import create_server
from .storage import write_json


def find_free_port(start_port=8765):
    for port in range(start_port, start_port + 50):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(('127.0.0.1', port))
                return port
        except OSError:
            continue
    return start_port


def _menu_label(title, english):
    return _EN_MENU.get(title, title) if english else title


_EN_MENU = {
    'Настройки…': 'Settings…', 'Файл': 'File', 'Открыть проект…': 'Open Project…',
    'Импорт материалов…': 'Import Media…', 'Извлечь кадры из видео…': 'Extract Frames…',
    'Сохранить проект': 'Save Project', 'Экспорт…': 'Export…', 'Папки хранения…': 'Storage Folders…',
    'Перенести старый проект…': 'Migrate Legacy Project…', 'На стартовый экран': 'Home',
    'Правка': 'Edit', 'Отменить действие': 'Undo', 'Повторить действие': 'Redo',
    'Копировать разметку предыдущего кадра': 'Copy Previous Frame Annotations',
    'Исключить текущий кадр': 'Exclude Current Frame', 'Очистить пустые кадры…': 'Exclude Empty Frames…',
    'Вид': 'View', 'Приблизить': 'Zoom In', 'Отдалить': 'Zoom Out', 'Вписать кадр': 'Fit Frame',
    'Масштаб 100%': 'Actual Size', 'Развернуть или свернуть холст': 'Toggle Fullscreen Canvas',
    'Показать или скрыть направляющие': 'Toggle Crosshair', 'Вернуть размеры панелей': 'Reset Panel Sizes',
    'Переключить тему': 'Toggle Theme', 'Окно': 'Window', 'Свернуть': 'Minimize',
    'На весь экран': 'Toggle Full Screen', 'Справка': 'Help', 'Руководство': 'User Guide',
    'Горячие клавиши': 'Keyboard Shortcuts', 'Вырезать': 'Cut', 'Копировать': 'Copy',
    'Фоновые задачи': 'Background Tasks', 'О SigurMark': 'About SigurMark',
    'Вставить': 'Paste', 'Выделить всё': 'Select All',
}


def application_menus(window, english=False):
    from webview.menu import Menu, MenuAction, MenuSeparator

    def command(label, element, editor_only=False):
        condition = 'window.sodoApp?.workspace.inEditor' if editor_only else 'window.sodoApp'
        script = (f'if ({condition} && !document.querySelector("dialog[open]")) '
                  f'{{ document.getElementById({json.dumps(element)})?.click() }}')
        return MenuAction(label, lambda: window.evaluate_js(script))

    settings = command('Настройки…', 'btnSettings')
    menus = [
        Menu('Файл', [
            command('Открыть проект…', 'btnOpenProject'),
            command('Импорт материалов…', 'btnOpenImport'),
            command('Извлечь кадры из видео…', 'resumeVideoExtraction', True),
            MenuSeparator(),
            command('Сохранить проект', 'btnSaveProject', True),
            command('Экспорт…', 'btnTopExport', True),
            MenuSeparator(),
            command('Папки хранения…', 'menuStorage'),
            command('Перенести старый проект…', 'openLegacyImport'),
            *([] if sys.platform == 'darwin' else [settings]),
            command('На стартовый экран', 'btnGoHome', True),
        ]),
        Menu('Правка', [
            command('Отменить действие', 'btnUndo', True),
            command('Повторить действие', 'btnRedo', True),
            MenuSeparator(),
            command('Копировать разметку предыдущего кадра', 'btnCopyPrevFrame', True),
            command('Исключить текущий кадр', 'btnDeleteCurrentFrame', True),
            command('Очистить пустые кадры…', 'btnPurgeEmptyFrames', True),
        ]),
        Menu('Вид', [
            command('Приблизить', 'btnZoomIn', True),
            command('Отдалить', 'btnZoomOut', True),
            command('Вписать кадр', 'btnFitScreen', True),
            command('Масштаб 100%', 'btnResetZoom', True),
            command('Развернуть или свернуть холст', 'btnCanvasFullscreen', True),
            MenuSeparator(),
            command('Показать или скрыть направляющие', 'chkCrosshair', True),
            command('Вернуть размеры панелей', 'resetPanels', True),
            command('Переключить тему', 'btnThemeToggle'),
        ]),
        Menu('Окно', [command('Фоновые задачи', 'btnTasks'), MenuAction('Свернуть', window.minimize),
                      MenuAction('На весь экран', window.toggle_fullscreen)]),
        Menu('Справка', [command('Руководство', 'btnOpenGuide'),
                        command('Горячие клавиши', 'btnHelpModal'), command('О SigurMark', 'btnAbout')]),
    ]
    if sys.platform == 'darwin':
        menus.insert(0, Menu('__app__', [settings]))
    if english:
        for menu in menus:
            for entry in [menu, *menu.items]:
                if not isinstance(entry, MenuSeparator):
                    entry.title = _menu_label(entry.title, english)
    return menus


def _mac_identity():
    # A source checkout runs inside Python.app. Set only this process's bundle metadata.
    from Foundation import NSBundle, NSProcessInfo

    NSProcessInfo.processInfo().setProcessName_('SigurMark')
    bundle = NSBundle.mainBundle()
    for info in (bundle.infoDictionary(), bundle.localizedInfoDictionary()):
        if info is not None:
            info['CFBundleName'] = 'SigurMark'
            info['CFBundleDisplayName'] = 'SigurMark'
            info['CFBundleShortVersionString'] = '3.0.0'
            info['CFBundleVersion'] = '3.0.0'


def _configure_mac_menu(english=False):
    """Register the native save shortcut and the Cocoa text editing actions."""
    import AppKit
    from PyObjCTools import AppHelper

    def label(title):
        return _menu_label(title, english)

    def arrange():
        bar = AppKit.NSApplication.sharedApplication().mainMenu()
        application = bar.itemAtIndex_(0)
        application.setTitle_('SigurMark')
        application.submenu().setTitle_('SigurMark')
        preferences = application.submenu().itemWithTitle_(label('Настройки…'))
        if preferences:
            preferences.setKeyEquivalent_(',')
        for item in bar.itemArray():
            submenu = item.submenu()
            if not submenu:
                continue
            if submenu.title() == label('Файл'):
                save = submenu.itemWithTitle_(label('Сохранить проект'))
                if save:
                    save.setKeyEquivalent_('s')
            if submenu.title() == label('Правка') and not submenu.itemWithTitle_(label('Вырезать')):
                submenu.addItem_(AppKit.NSMenuItem.separatorItem())
                for title, action, key in [('Вырезать', 'cut:', 'x'), ('Копировать', 'copy:', 'c'),
                                           ('Вставить', 'paste:', 'v'), ('Выделить всё', 'selectAll:', 'a')]:
                    submenu.addItemWithTitle_action_keyEquivalent_(label(title), action, key)
                # AppKit may insert the same system services as each text action is added.
                seen = set()
                for entry in list(submenu.itemArray()):
                    title = entry.title()
                    if title and title in seen:
                        submenu.removeItem_(entry)
                    seen.add(title)

    AppHelper.callAfter(arrange)


def main():
    import argparse
    parser = argparse.ArgumentParser(description="SigurMark — Система интеллектуальной разметки и маркировки данных (СигурТех)")
    parser.add_argument('--port', type=int, default=None, help="TCP порт сервера")
    parser.add_argument('--browser', action='store_true', help="Открыть в браузере")
    parser.add_argument('--no-gui', action='store_true', help="Headless режим")
    parser.add_argument('--data-dir', type=Path, help="Отдельный каталог настроек и данных")
    parser.add_argument('--resume-project', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()

    port = args.port if args.port is not None else find_free_port(8765)
    try:
        server = create_server(port, args.data_dir)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Не удалось запустить SigurMark. {error}\n")
    app_url = f"http://127.0.0.1:{server.server_port}/index.html"
    if args.resume_project:
        app_url += '?resume=1'
    print(f"[*] SigurMark Server 3.0 (СигурТех) started at {app_url}")
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()

    if args.no_gui:
        print(f"[*] SigurMark запущен в фоновом режиме: {app_url}")
        try:
            server_thread.join()
        except KeyboardInterrupt:
            return

    use_webview = not args.browser
    if use_webview:
        try:
            if sys.platform == 'darwin':
                _mac_identity()
            import webview
            print("[*] Запуск нативного окна SigurMark (Desktop View)...")
            window = webview.create_window(
                title="SigurMark",
                url=app_url,
                width=1440,
                height=920,
                min_size=(1024, 700),
                background_color='#f5f6f2'
            )

            def choose_storage_directory(initial):
                dialog_type = webview.FileDialog.FOLDER if hasattr(webview, 'FileDialog') else webview.FOLDER_DIALOG
                directory = initial if isinstance(initial, str) and os.path.isdir(initial) else str(Path.home())
                selection = window.create_file_dialog(dialog_type, directory=directory)
                return selection[0] if selection else None

            def choose_legacy_json():
                dialog = webview.FileDialog.OPEN if hasattr(webview, 'FileDialog') else webview.OPEN_DIALOG
                selection = window.create_file_dialog(dialog, file_types=('JSON (*.json)',))
                if not selection:
                    return None
                return selection if isinstance(selection, str) else selection[0]

            def save_copy(name, snapshot=None):
                archive = server.downloads.get(name)
                if snapshot is not None:
                    name = 'sigurmark-changes.json'
                elif not archive or not archive.is_file():
                    raise ValueError('Архив не найден.')
                dialog = webview.FileDialog.SAVE if hasattr(webview, 'FileDialog') else webview.SAVE_DIALOG
                selection = window.create_file_dialog(dialog, save_filename=name)
                if not selection:
                    return False
                target = server.storage.export_destination(selection if isinstance(selection, str) else selection[0])
                if snapshot is not None:
                    write_json(target, snapshot)
                elif target != archive:
                    with TemporaryDirectory(dir=target.parent, prefix='.sigurmark-') as draft:
                        copy = Path(draft) / archive.name
                        shutil.copyfile(archive, copy)
                        copy.replace(target)
                return True

            def show_archive_folder(name):
                archive = server.downloads.get(name)
                if not archive or not archive.is_file():
                    raise ValueError('Архив не найден.')
                if sys.platform == 'win32':
                    os.startfile(str(archive.parent))
                else:
                    subprocess.Popen(['open' if sys.platform == 'darwin' else 'xdg-open', str(archive.parent)])
                return True

            def export_project_drafts(draft_ids):
                dialog_type = webview.FileDialog.SAVE if hasattr(webview, 'FileDialog') else webview.SAVE_DIALOG
                selection = window.create_file_dialog(dialog_type, save_filename='sigurmark-drafts.json')
                if not selection:
                    return False
                filename = selection if isinstance(selection, str) else selection[0]
                target = server.storage.export_destination(filename)
                drafts = [draft for draft in server.drafts.load() if draft['id'] in draft_ids]
                write_json(target, drafts)
                return True

            close_allowed = threading.Event()
            close_pending = threading.Event()
            restart_requested = threading.Event()

            def finish_close(saved):
                close_pending.clear()
                if saved is True:
                    close_allowed.set()
                    window.destroy()

            def save_before_close(restart=False):
                try:
                    script = 'window.sodoApp?.finishProjectBeforeClose() ?? Promise.resolve(true)'
                    def after_save(saved):
                        if restart and saved is True:
                            restart_requested.set()
                        finish_close(saved)
                    window.evaluate_js(script, callback=after_save)
                except Exception as error:
                    print(f"[!] Не удалось выполнить сохранение перед закрытием: {error}")
                    close_pending.clear()

            def on_closing():
                if close_allowed.is_set() or not window.events.loaded.is_set():
                    return True
                if not close_pending.is_set():
                    close_pending.set()
                    threading.Thread(target=save_before_close, daemon=True).start()
                return False

            def restart_for_project():
                if server.storage.next_projects == server.storage.active_projects:
                    raise ValueError('Выберите другой сохранённый проект.')
                if close_pending.is_set() or server.jobs.active.locked():
                    raise ValueError('Дождитесь завершения текущей операции.')
                close_pending.set()
                threading.Thread(target=save_before_close, args=(True,), daemon=True).start()

            canvas_owns_fullscreen = False

            def canvas_fullscreen(active):
                nonlocal canvas_owns_fullscreen
                if sys.platform == 'darwin':
                    import AppKit
                    from PyObjCTools import AppHelper

                    def apply():
                        nonlocal canvas_owns_fullscreen
                        native = window.native
                        full = bool(native.styleMask() & AppKit.NSWindowStyleMaskFullScreen)
                        if active and not full:
                            canvas_owns_fullscreen = True
                            native.toggleFullScreen_(None)
                        elif not active and canvas_owns_fullscreen:
                            canvas_owns_fullscreen = False
                            if full:
                                native.toggleFullScreen_(None)

                    AppHelper.callAfter(apply)
                elif bool(active) != canvas_owns_fullscreen:
                    window.toggle_fullscreen()
                    canvas_owns_fullscreen = bool(active)

            def canvas_restored():
                nonlocal canvas_owns_fullscreen
                if canvas_owns_fullscreen:
                    canvas_owns_fullscreen = False
                    window.evaluate_js("window.dispatchEvent(new Event('canvas-restored'))")

            english = server.storage.appearance().get('language') == 'en'
            window.expose(choose_legacy_json, save_copy, show_archive_folder, choose_storage_directory, export_project_drafts, restart_for_project, canvas_fullscreen)
            window.events.closing += on_closing
            if sys.platform == "darwin":
                if 'SHOW_DEFAULT_MENUS' in webview.settings:
                    webview.settings['SHOW_DEFAULT_MENUS'] = False
                window.events.loaded += lambda: _configure_mac_menu(english)
                window.events.restored += canvas_restored
            webview.start(debug=False, menu=application_menus(window, english),
                          icon=str(application_icon(sys.platform)), localization={} if english else {
                'cocoa.menu.about': 'О программе', 'cocoa.menu.services': 'Службы',
                'cocoa.menu.hide': 'Скрыть', 'cocoa.menu.hideOthers': 'Скрыть остальные',
                'cocoa.menu.showAll': 'Показать все', 'cocoa.menu.quit': 'Завершить',
                'cocoa.menu.edit': 'Правка', 'cocoa.menu.view': 'Вид', 'cocoa.menu.cut': 'Вырезать',
                'cocoa.menu.copy': 'Копировать', 'cocoa.menu.paste': 'Вставить', 'cocoa.menu.selectAll': 'Выделить всё',
                'cocoa.menu.fullscreen': 'На весь экран',
            })
        except Exception as e:
            print(f"[!] PyWebView недоступен ({e}), переключение на браузер...")
        else:
            if restart_requested.is_set():
                server.shutdown()
                server.server_close()
                arguments = [sys.executable, *sys.argv[1:]] if getattr(sys, 'frozen', False) else list(sys.orig_argv)
                if '--resume-project' not in arguments:
                    arguments.append('--resume-project')
                os.execv(sys.executable, arguments)
            return

    print(f"[*] Открытие интерфейса в браузере: {app_url}")
    webbrowser.open(app_url)

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\n[*] Завершение работы SigurMark...")
