# Сборка SigurMark

Для запуска из исходников используется Python 3.12. В `requirements/runtime.txt` зафиксированы рабочие зависимости, в `requirements/build.txt` дополнительно есть PyInstaller. Файлы учитывают различия зависимостей между macOS, Windows и Linux.

| Платформа | Команда из корня проекта | Результат |
|---|---|---|
| macOS | `bash scripts/macos/build_macos_app.sh` | `dist/SigurMark.app` и `dist/SigurMark_macOS.dmg` |
| Windows | `py -3.12 -m pip install -r requirements/build.txt`, затем `py -3.12 scripts/windows/build_distro.py` | `dist/SigurMark/SigurMark.exe` и `dist/SigurMark_Setup.exe` |
| Linux | `bash scripts/linux/build_linux_bin.sh` | `dist/SigurMark/` |

На Ubuntu 24.04 с системным Python до сборки установите `binutils` и `libpython3.12`. Подробности запуска и сборки приведены в [инструкции для Linux](linux.txt).

Исходные ZIP для Mac и Linux создаёт команда `python scripts/package_distros.py`. Их содержимое берётся из тех же папок, что и у приложения. Для включения локальных весов укажите папку с `yolov8n.pt` в переменной `SIGURMARK_MODEL_DIR`. Сборщик также ищет веса в папке ресурсов приложения и в локальной папке моделей.

После изменения `pyproject.toml` обновите версии и списки зависимостей.

```bash
uv lock --python 3.12
uv export --locked --no-dev --no-emit-project --output-file requirements/runtime.txt
uv export --locked --no-dev --extra build --no-emit-project --output-file requirements/build.txt
```

Команды проверки из рабочего окружения.

```bash
PYTHONPATH=src python -m unittest discover -s tests
node --test tests/test_project_persistence.cjs
```
