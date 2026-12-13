import { t } from './i18n.js';
import { sigurmarkApi } from './api.js';

const byId = id => document.getElementById(id);
const topics = [
  ['Быстрый старт', 'От видео до готовой разметки',
    ['Добавьте материалы', 'Нажмите «Открыть демо» на стартовом экране. Выберите «Все 96» и нажмите «Извлечь кадры». Для своего видео используйте «Добавить материалы».'],
    ['Разметьте кадр', 'Нажмите «+» возле классов и создайте класс «Транспорт». Выберите его и обведите грузовик прямоугольником. Перейдите на соседний кадр стрелкой вправо.'],
    ['Проверьте и выгрузите', 'Вернитесь стрелкой влево. В «Досье» добавьте заметку и проверьте вырезку. Во вкладке «Экспорт» выберите текущий кадр и создайте архив.']],
  ['Импорт материалов', 'Как добавить видео и изображения',
    ['Файлы и папки', 'В редакторе нажмите «Импорт» или перетащите материалы в окно. Проверьте раздел «Пропущено». Изображения сразу попадут в ленту.'],
    ['Сколько кадров выбрать', 'Для быстрого просмотра выберите часть кадров. Они распределятся по всей длине ролика. «Все» сохранит каждый кадр и потребует больше времени и места на диске.'],
    ['Фоновые задачи', 'Сверните окно операции и откройте «…» → «Фоновые задачи». Там видны результаты и очередь. Остановка импорта сохраняет уже добавленные файлы. При повторном извлечении остановка сохраняет прежний набор кадров.'],
    ['Недостающее изображение', 'Нажмите «Найти файл» на холсте. Выберите изображение того же формата и размера. Разметка и заметки останутся на месте.'],
    ['Несколько видео', 'Слева над холстом нажмите «Источник». Выберите видео для извлечения, затем «…» → «Извлечь кадры из видео». Лента общая для всего проекта. Повторное извлечение заменяет кадры выбранного ролика. При наличии правок замена блокируется.']],
  ['Фигуры и классы', 'Ручная разметка',
    ['Правка класса и фигуры', 'Карандаш у названия класса меняет его имя и цвет во всём проекте. Выберите фигуру во вкладке «Объекты», чтобы ввести координаты и размеры. Правой кнопкой мыши откройте меню фигуры или кадра.'],
    ['Выбор класса', 'Нажмите на название слева или цифру от 1 до 9. Чтобы удалить класс, наведите на него и нажмите крестик. Если есть фигуры, сначала выберите замену.'],
    ['Рамка и полигон', 'Протяните прямоугольник мышью. Для полигона расставьте точки и нажмите на первую, чтобы замкнуть контур. Esc отменяет незавершённую фигуру.'],
    ['Редактирование', 'Сразу после создания рамки тяните за угол или сторону, чтобы изменить размер, или за середину, чтобы её переместить. Чтобы нарисовать рамку внутри выделенной, удерживайте ⌥ на Mac или Alt на Windows и Linux. Для выбора другой фигуры используйте «Выбор». Клик по вырезке в «Досье» выделяет фигуру.']],
  ['Кадры и панели', 'Как настроить редактор',
    ['Лента кадров', 'Нажмите миниатюру или переместите ползунок. Кнопка в центре запускает и останавливает воспроизведение. Поиск и фильтры находятся во вкладке «Кадры».'],
    ['Размеры панелей', 'Потяните за левый, правый или нижний край области просмотра. Двойной щелчок по границе возвращает её на место. Для всех панелей откройте «Настройки» → «Холст» → «Вернуть размеры панелей».'],
    ['Исключённые кадры', 'Команда «Исключить текущий кадр» убирает его из ленты и экспорта. Чтобы вернуть, откройте «Кадры» → «Исключено» → «Вернуть».']],
  ['Холст и внешний вид', 'Как освободить место для кадра',
    ['Полноэкранный режим', 'Нажмите диагональные стрелки справа над холстом. Наведите курсор на инструмент или класс слева, чтобы увидеть название и клавиши. Для возврата нажмите стрелки ещё раз или Esc. При рисовании первое нажатие Esc отменит незавершённую фигуру.'],
    ['Масштаб', 'Кнопка в виде рамки вписывает кадр. Процент между лупами возвращает 100%. Удерживайте пробел и тяните изображение мышью для перемещения.'],
    ['Настройки', 'Откройте настройки через «…» или на стартовом экране. В разделе «Внешний вид» выберите тему и плавные переходы. Подписи находятся в «Разметке», миниатюры — в разделе «Кадры и видео». Потяните верхнюю границу ленты вниз, чтобы временно убрать миниатюры.']],
  ['Горячие клавиши', 'Настройка сочетаний',
    ['Поиск команды', 'Откройте «Горячие клавиши» кнопкой внизу. Найдите команду по названию или выберите раздел. Латинская и русская буквы обозначают одну физическую клавишу.'],
    ['Новое сочетание', 'Нажмите на текущее сочетание и введите новое. Esc отменит ввод. Занятые сочетания подсвечиваются.'],
    ['Пока вы печатаете', 'Во время ввода заметок и поиска команды редактора отключены. Нажмите на холст, чтобы вернуться к работе с фигурами.']],
  ['Экспорт', 'Как получить результат',
    ['Отчёт', 'Выберите PDF или TXT, укажите, какие кадры включить. При необходимости добавьте исходное видео.'],
    ['Датасет', 'Выберите формат разметки YOLO, COCO или Pascal VOC. Для отдельной подборки используйте «Выбрать вручную» и отметьте кадры.'],
    ['Готовый архив', 'Нажмите «Создать архив». После записи появятся путь и ссылка. Архив предназначен для передачи результатов. Для продолжения работы откройте папку проекта.']],
  ['Папки и восстановление', 'Где хранится работа',
    ['Сохранение', 'Изменения записываются автоматически. Статус виден внизу слева. Для немедленной записи нажмите «Файл» → «Сохранить проект». При ошибке нажмите «Повторить».'],
    ['Открытие и перенос', 'Нажмите «Продолжить» на старте. Для другого проекта выберите «Открыть проект» и укажите папку current_project. Для переноса закройте приложение и скопируйте всю папку вместе с базой SQLite и материалами workspace.'],
    ['Черновики', 'Если найден совместимый черновик, выберите «Восстановить правки» или «Открыть сохранённую версию». Черновик можно скачать отдельно. Смена папки проектов вступает в силу после перезапуска и не переносит файлы.']]
];

export function setupDialogs() {
  for (const title of document.querySelectorAll('dialog .modal-title')) {
    title.tabIndex = -1;
    title.setAttribute('autofocus', '');
  }
  for (const button of document.querySelectorAll('[data-dismiss]')) {
    button.onclick = () => button.closest('dialog').close();
  }
  byId('openingProject').oncancel = event => event.preventDefault();
  renderGuide();
  document.addEventListener('languagechange', renderGuide);
}

function renderGuide() {
  const nav = byId('guideNav');
  nav.replaceChildren();
  const content = byId('guideContent');
  for (const [label, heading, ...sections] of topics) {
    const tab = document.createElement('button');
    tab.textContent = t(label);
    tab.onclick = () => {
      for (const item of nav.children) item.setAttribute('aria-current', String(item === tab));
      const title = document.createElement('h3');
      title.textContent = t(heading);
      content.replaceChildren(title);
      for (const [name, text] of sections) {
        const row = document.createElement('section');
        const sub = document.createElement('h4');
        sub.textContent = t(name);
        const description = document.createElement('p');
        description.textContent = t(text);
        row.append(sub, description);
        content.append(row);
      }
      content.scrollTop = 0;
    };
    nav.append(tab);
  }
  nav.firstChild.click();
}

export function confirmAction(title, description, action, danger = false) {
  const dialog = byId('confirmDialog');
  byId('confirmTitle').textContent = title;
  byId('confirmDescription').textContent = description;
  byId('confirmAction').textContent = action;
  byId('confirmAction').classList.toggle('destructive', danger);
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
  });
}

function frames(n) {
  if (document.documentElement.lang === 'en') return n + (n === 1 ? ' frame' : ' frames');
  const word = n % 100 >= 11 && n % 100 <= 14 ? t('кадров')
    : n % 10 === 1 ? t('кадр') : n % 10 >= 2 && n % 10 <= 4 ? t('кадра') : t('кадров');
  return n + ' ' + word;
}

export class ExtractionDialog {
  constructor(extract) {
    this.dialog = byId('videoExtractModal');
    this.form = byId('extractForm');
    this.input = byId('inputCustomFrameCount');
    this.input.oninput = () => this.update();
    this.form.onsubmit = event => {
      event.preventDefault();
      const count = this.input.valueAsNumber;
      if (!this.form.hidden && this.input.validity.valid) extract(count === this.total ? 'all' : count);
    };
  }

  open(meta) {
    const total = this.total = Number(meta.total_frames);
    const preview = byId('videoPreview');
    preview.hidden = false;
    preview.onerror = () => { preview.hidden = true; };
    preview.src = '/video-preview/' + encodeURIComponent(meta.source_id);
    byId('videoName').textContent = meta.original_filename;
    byId('videoMeta').textContent = frames(total) + t(' в исходном видео');
    byId('videoInfo').textContent = [meta.duration_formatted, meta.width + ' × ' + meta.height, meta.fps + t(' кадр/с')].join(' · ');
    this.input.max = total;
    this.input.value = Math.min(total, 100);
    const presets = byId('presets');
    presets.replaceChildren();
    for (const n of [...(total <= 100 ? [25, 50] : [50, 100, 200]).filter(n => n < total), total]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn';
      button.dataset.count = n;
      if (n === total) button.id = 'btnExtractAllFrames';
      button.textContent = n === total ? t('Все ') + n : frames(n);
      button.onclick = () => { this.input.value = n; this.update(); };
      presets.append(button);
    }
    this.update();
    this.dialog.showModal();
  }

  update() {
    const count = this.input.valueAsNumber;
    for (const b of byId('presets').children) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.count) === count));
    }
    byId('btnExtractCustom').disabled = !this.input.validity.valid;
    byId('extractError').textContent = '';
    byId('extractSummary').textContent = this.input.validity.valid
      ? t('К извлечению — ') + frames(count) + '.' : t('Введите целое число от 1 до ') + this.total + '.';
  }
}
