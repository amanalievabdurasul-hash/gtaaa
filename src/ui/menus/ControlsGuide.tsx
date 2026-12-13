import { Monitor, Smartphone } from 'lucide-react';
import { useState } from 'react';

export interface ControlsGuideProps {
  defaultDevice?: 'pc' | 'mobile';
  compact?: boolean;
}

interface KeyBindingRow {
  keys: readonly string[];
  action: string;
}

interface KeyBindingGroup {
  title: string;
  accent: string;
  rows: readonly KeyBindingRow[];
}

const PC_GROUPS: readonly KeyBindingGroup[] = [
  {
    title: 'За рулём',
    accent: 'text-[#ff8b5c]',
    rows: [
      { keys: ['W', 'A', 'S', 'D'], action: 'Газ, руль, тормоз / задний ход' },
      { keys: ['Space'], action: 'Ручник и управляемый дрифт' },
      { keys: ['F', 'E'], action: 'Сесть в машину / выйти из машины' },
      { keys: ['G', 'Shift'], action: 'Клаксон / мигалки и сирена полиции' },
      { keys: ['H'], action: 'Ремонт авто / аварийная сигнализация' },
      { keys: ['L'], action: 'Ручное переключение фар' },
      { keys: ['Q', 'E'], action: 'Левый и правый поворотники' },
      { keys: ['R'], action: 'Вернуть машину на ближайшую дорогу' },
    ],
  },
  {
    title: 'Пешком и плавание',
    accent: 'text-sky-300',
    rows: [
      { keys: ['W', 'A', 'S', 'D'], action: 'Ходьба и плавание' },
      { keys: ['Shift'], action: 'Спринт / быстрый заплыв' },
      { keys: ['Space'], action: 'Прыжок / всплыть в воде' },
      { keys: ['C', 'Ctrl'], action: 'Нырнуть под воду' },
      { keys: ['Мышь'], action: 'Обзор 360° (перетаскивание или ПКМ)' },
    ],
  },
  {
    title: 'Камера и навигация',
    accent: 'text-amber-300',
    rows: [
      { keys: ['C'], action: 'Вид камеры авто (Близко / Далеко / Капот / Кино)' },
      { keys: ['V'], action: 'Свободная камера облёта (FreeCam)' },
      { keys: ['Z'], action: 'Увеличить радар на 5 секунд' },
      { keys: ['N'], action: 'Полноэкранная карта города и GPS-маршрут' },
    ],
  },
  {
    title: 'Меню и инструменты',
    accent: 'text-emerald-300',
    rows: [
      { keys: ['Esc', 'P'], action: 'Пауза и настройки графики / звука' },
      { keys: ['Tab'], action: 'Быстрый гараж и спавнер автомобилей' },
      { keys: ['T'], action: 'Переключить время суток' },
      { keys: ['M'], action: 'Включить / выключить звук' },
      { keys: ['F2'], action: 'Тонкая настройка физики авто' },
      { keys: ['F3'], action: 'Показать / скрыть коллайдеры мира' },
    ],
  },
];

interface TouchZoneCard {
  title: string;
  accent: string;
  items: readonly string[];
}

const MOBILE_CARDS: readonly TouchZoneCard[] = [
  {
    title: 'Пешком и в воде',
    accent: 'text-sky-300',
    items: [
      'Левый нижний угол — виртуальный джойстик движения',
      'Свайп по центру экрана — плавный обзор камерой',
      'Правый нижний угол — Спринт, Прыжок и вход в авто (кнопка двери)',
      'В воде появляются кнопки Всплыть и Нырнуть',
    ],
  },
  {
    title: 'За рулём',
    accent: 'text-[#ff8b5c]',
    items: [
      'Слева — кнопки руля «Влево / Вправо»',
      'Справа — педали Газа, Тормоза/Заднего хода и кнопка Дрифта',
      'Быстрые кнопки: Камера, Клаксон/Сирена, Выход из авто и Сброс на дорогу',
    ],
  },
  {
    title: 'Верхний HUD',
    accent: 'text-amber-300',
    items: [
      'Тап по мини-карте слева — открыть большую карту и поставить GPS-точку',
      'Справа сверху: Звук, Быстрый гараж, Карта, Монитор и кнопка Паузы (⏸)',
    ],
  },
];

/**
 * Step 29: Reusable Controls Cheat Sheet with PC (Keyboard/Mouse) & Mobile (Touch) tabs.
 */
export function ControlsGuide({
  defaultDevice = 'pc',
  compact = false,
}: ControlsGuideProps) {
  const [deviceTab, setDeviceTab] = useState<'pc' | 'mobile'>(defaultDevice);

  return (
    <div data-testid="controls-guide" className="flex flex-col gap-3">
      {/* Device Switcher */}
      <div
        role="tablist"
        aria-label="Устройство управления"
        className="grid grid-cols-2 gap-1.5 rounded-lg border border-white/10 bg-black/35 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={deviceTab === 'pc'}
          data-testid="controls-tab-pc"
          onClick={() => setDeviceTab('pc')}
          className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-bold transition-colors ${
            deviceTab === 'pc'
              ? 'bg-[#ff6b4a]/22 text-[#ffb499] ring-1 ring-[#ff6b4a]/55'
              : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
          }`}
        >
          <Monitor className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Клавиатура и мышь</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={deviceTab === 'mobile'}
          data-testid="controls-tab-mobile"
          onClick={() => setDeviceTab('mobile')}
          className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-bold transition-colors ${
            deviceTab === 'mobile'
              ? 'bg-sky-500/22 text-sky-200 ring-1 ring-sky-400/55'
              : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
          }`}
        >
          <Smartphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Телефон (Сенсор)</span>
        </button>
      </div>

      {deviceTab === 'pc' ? (
        <div
          className={`grid gap-2.5 ${
            compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'
          }`}
        >
          {PC_GROUPS.map((group) => (
            <div
              key={group.title}
              className="rounded-lg border border-white/10 bg-white/[0.03] p-3"
            >
              <h4
                className={`mb-2 font-mono text-[10px] font-extrabold uppercase tracking-[0.2em] ${group.accent}`}
              >
                {group.title}
              </h4>
              <ul className="space-y-1.5">
                {group.rows.map((row) => (
                  <li
                    key={row.action}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="text-zinc-300 leading-snug">{row.action}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {row.keys.map((k) => (
                        <kbd
                          key={k}
                          className="rounded border border-white/20 bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] font-bold text-zinc-100 shadow-sm"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5">
          {MOBILE_CARDS.map((card) => (
            <div
              key={card.title}
              className="rounded-lg border border-white/10 bg-white/[0.03] p-3"
            >
              <h4
                className={`mb-2 font-mono text-[10px] font-extrabold uppercase tracking-[0.2em] ${card.accent}`}
              >
                {card.title}
              </h4>
              <ul className="space-y-1.5">
                {card.items.map((item) => (
                  <li
                    key={item}
                    className="flex items-start gap-2 text-xs text-zinc-300 leading-snug"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-white/40"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
