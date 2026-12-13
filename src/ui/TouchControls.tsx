import {
  ArrowDown,
  ArrowUp,
  Camera,
  Car,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Megaphone,
  RotateCcw,
  Zap,
} from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useRef } from 'react';
import { computeJoystickOutput } from '../engine/engineMath';
import type { GameMode } from '../engine/GameEngine';
import type { InputActionName, InputManager } from '../engine/InputManager';

interface TouchControlsProps {
  inputRef: RefObject<InputManager | null>;
  mode: GameMode;
  onResetCar?: () => void;
  onCycleCamera?: () => void;
  canEnterVehicle?: boolean;
  nearbyVehicleName?: string | null;
  isVehicleFlooded?: boolean;
  onInteract?: () => void;
}

const TOUCH_LOOK_MULTIPLIER = 1.45;
const JOYSTICK_DEADZONE = 0.1;

interface TouchActionButtonProps {
  action: InputActionName;
  label: string;
  ariaLabel: string;
  accent?: 'neutral' | 'boost';
  inputRef: RefObject<InputManager | null>;
  icon: 'up' | 'down' | 'boost';
}

function TouchActionButton({
  action,
  label,
  ariaLabel,
  accent = 'neutral',
  inputRef,
  icon,
}: TouchActionButtonProps) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const activePointersRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const pointers = activePointersRef.current;
    return () => {
      if (pointers.size > 0) {
        pointers.clear();
        inputRef.current?.setAction(action, false);
      }
    };
  }, [action, inputRef]);

  const syncVisualAndEngine = () => {
    const active = activePointersRef.current.size > 0;
    if (buttonRef.current) {
      buttonRef.current.dataset.pressed = active ? 'true' : 'false';
    }
    inputRef.current?.setAction(action, active);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture support
    }
    activePointersRef.current.add(e.pointerId);
    syncVisualAndEngine();
  };

  const handlePointerRelease = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (activePointersRef.current.delete(e.pointerId)) {
      syncVisualAndEngine();
    }
  };

  const accentClasses =
    accent === 'boost'
      ? 'border-amber-300/35 bg-[#12161f]/78 text-amber-200 data-[pressed=true]:border-amber-300/90 data-[pressed=true]:bg-amber-500/35 data-[pressed=true]:scale-95'
      : 'border-white/22 bg-[#0d1117]/74 text-zinc-100 data-[pressed=true]:border-sky-300/85 data-[pressed=true]:bg-sky-500/30 data-[pressed=true]:scale-95';

  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid={`touch-btn-${action}`}
      data-pressed="false"
      aria-label={ariaLabel}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerRelease}
      onPointerCancel={handlePointerRelease}
      onLostPointerCapture={handlePointerRelease}
      onContextMenu={(e) => e.preventDefault()}
      className={`flex h-13 w-13 sm:h-14 sm:w-14 flex-col items-center justify-center rounded-full border shadow-lg transition-transform duration-75 touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${accentClasses}`}
    >
      {icon === 'up' && <ArrowUp className="h-4 w-4" aria-hidden="true" />}
      {icon === 'down' && <ArrowDown className="h-4 w-4" aria-hidden="true" />}
      {icon === 'boost' && <Zap className="h-4 w-4" aria-hidden="true" />}
      <span className="mt-0.5 text-[10px] font-semibold tracking-tight leading-none">
        {label}
      </span>
    </button>
  );
}

interface TouchDriveHoldControlProps {
  testId: string;
  ariaLabel: string;
  onActiveChange: (active: boolean) => void;
  className: string;
  children: React.ReactNode;
}

/**
 * Multi-touch pointerId-isolated driving button/pedal.
 * Guarantees holding GAS with right thumb and toggling LEFT/RIGHT with left thumb
 * never interferes, drops inputs, or causes React re-renders.
 */
function TouchDriveHoldControl({
  testId,
  ariaLabel,
  onActiveChange,
  className,
  children,
}: TouchDriveHoldControlProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const pointersRef = useRef<Set<number>>(new Set());
  const onActiveChangeRef = useRef(onActiveChange);
  onActiveChangeRef.current = onActiveChange;

  useEffect(() => {
    const pointers = pointersRef.current;
    return () => {
      if (pointers.size > 0) {
        pointers.clear();
        onActiveChangeRef.current(false);
      }
    };
  }, []);

  const sync = () => {
    const active = pointersRef.current.size > 0;
    if (btnRef.current) {
      btnRef.current.dataset.pressed = active ? 'true' : 'false';
    }
    onActiveChangeRef.current(active);
  };

  const handleDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic event fallback
    }
    pointersRef.current.add(e.pointerId);
    sync();
  };

  const handleRelease = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (pointersRef.current.delete(e.pointerId)) {
      sync();
    }
  };

  return (
    <button
      ref={btnRef}
      type="button"
      data-testid={testId}
      data-pressed="false"
      aria-label={ariaLabel}
      onPointerDown={handleDown}
      onPointerUp={handleRelease}
      onPointerCancel={handleRelease}
      onLostPointerCapture={handleRelease}
      onContextMenu={(e) => e.preventDefault()}
      className={className}
    >
      {children}
    </button>
  );
}

/**
 * GTA-mobile-inspired dual-mode multi-touch overlay:
 * - mode === 'drive':
 *   - Bottom-left: two large ergonomic steering buttons [ ◀ ] [ ▶ ]
 *   - Bottom-right: stylish vertical [ ТОРМОЗ / R ] & tall [ ГАЗ ] pedals
 *   - Top-right (below compact speedometer): neat [ R ] car reset button
 * - mode === 'freecam':
 *   - Bottom-left: smooth virtual analog joystick
 *   - Right half: invisible touch look swipe area
 *   - Bottom-right: Up, Down, Boost action buttons
 * Uses independent pointerId tracking & pointer capture with zero React re-renders.
 */
export function TouchControls({
  inputRef,
  mode,
  onResetCar,
  onCycleCamera,
  canEnterVehicle = false,
  nearbyVehicleName = null,
  isVehicleFlooded = false,
  onInteract,
}: TouchControlsProps) {
  const joystickBaseRef = useRef<HTMLDivElement | null>(null);
  const joystickKnobRef = useRef<HTMLDivElement | null>(null);
  const joystickPointerIdRef = useRef<number | null>(null);

  const lookPointerIdRef = useRef<number | null>(null);
  const lastLookPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  // Cleanly release all virtual inputs on unmount or Drive <-> FreeCam mode switch
  useEffect(() => {
    return () => {
      joystickPointerIdRef.current = null;
      lookPointerIdRef.current = null;
      inputRef.current?.resetVirtualInputs();
    };
  }, [inputRef, mode]);

  const setKnobPosition = (x: number, y: number, animate: boolean) => {
    const knob = joystickKnobRef.current;
    if (!knob) return;
    knob.style.transition = animate ? 'transform 140ms cubic-bezier(0.16, 1, 0.3, 1)' : 'none';
    knob.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  };

  const updateJoystickFromClientPoint = (clientX: number, clientY: number) => {
    const base = joystickBaseRef.current;
    if (!base) return;

    const rect = base.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const maxRadius = Math.max(24, rect.width * 0.36);

    const { knobX, knobY, axisX, axisY } = computeJoystickOutput(
      clientX - centerX,
      clientY - centerY,
      maxRadius,
      JOYSTICK_DEADZONE
    );

    setKnobPosition(knobX, knobY, false);
    inputRef.current?.setVirtualMove(axisX, axisY);
  };

  const resetJoystick = () => {
    joystickPointerIdRef.current = null;
    if (joystickBaseRef.current) {
      joystickBaseRef.current.dataset.active = 'false';
    }
    setKnobPosition(0, 0, true);
    inputRef.current?.setVirtualMove(0, 0);
  };

  const handleJoystickDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (joystickPointerIdRef.current !== null) return;

    joystickPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic event fallback
    }
    if (joystickBaseRef.current) {
      joystickBaseRef.current.dataset.active = 'true';
    }
    updateJoystickFromClientPoint(e.clientX, e.clientY);
  };

  const handleJoystickMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== joystickPointerIdRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    updateJoystickFromClientPoint(e.clientX, e.clientY);
  };

  const handleJoystickUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== joystickPointerIdRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    resetJoystick();
  };

  // Right-half screen invisible camera look swipe zone (FreeCam only)
  const handleLookDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (lookPointerIdRef.current !== null) return;
    e.preventDefault();
    e.stopPropagation();

    lookPointerIdRef.current = e.pointerId;
    lastLookPosRef.current.x = e.clientX;
    lastLookPosRef.current.y = e.clientY;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic event fallback
    }
  };

  const handleLookMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== lookPointerIdRef.current) return;
    e.preventDefault();
    e.stopPropagation();

    const dx = e.clientX - lastLookPosRef.current.x;
    const dy = e.clientY - lastLookPosRef.current.y;
    lastLookPosRef.current.x = e.clientX;
    lastLookPosRef.current.y = e.clientY;

    inputRef.current?.addVirtualLook(
      dx * TOUCH_LOOK_MULTIPLIER,
      dy * TOUCH_LOOK_MULTIPLIER
    );
  };

  const handleLookUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== lookPointerIdRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    lookPointerIdRef.current = null;
  };

  if (mode === 'drive') {
    return (
      <div
        data-testid="touch-controls-layer"
        data-touch-mode="drive"
        className="fixed inset-0 z-10 pointer-events-none select-none touch-none"
      >
        {/* Full-screen invisible multi-touch camera swipe zone (behind z-20 pedals/steering & z-30 HUD) */}
        <div
          data-testid="touch-drive-look-zone"
          aria-label="Свайп для свободного обзора камеры"
          onPointerDown={handleLookDown}
          onPointerMove={handleLookMove}
          onPointerUp={handleLookUp}
          onPointerCancel={handleLookUp}
          onLostPointerCapture={handleLookUp}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed inset-0 z-10 pointer-events-auto touch-none"
        />

        {/* Top-right below Step 27 icon bar: compact 2-row stack (<= 116px wide) to avoid HUD overlap on 390px mobile */}
        <div
          className="fixed safe-top-right z-20 pointer-events-auto flex flex-col items-end gap-1.5"
          style={{ marginTop: '2.9rem' }}
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="touch-btn-camera"
              aria-label="Переключить ракурс камеры"
              title="Сменить ракурс камеры (C)"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.currentTarget.blur();
                onCycleCamera?.();
              }}
              onContextMenu={(e) => e.preventDefault()}
              className="inline-flex h-10 min-w-[44px] items-center justify-center rounded-lg border border-white/22 bg-[#0d1117]/82 px-2.5 text-zinc-100 shadow-lg transition-transform duration-75 active:scale-95 active:border-sky-300/80 active:bg-sky-500/30 touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <Camera className="h-4 w-4 text-sky-300" aria-hidden="true" />
            </button>

            <button
              type="button"
              data-testid="touch-btn-reset-car"
              aria-label="Сбросить машину на дорогу"
              title="Сбросить машину на ближайшую полосу (R)"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.currentTarget.blur();
                if (onResetCar) {
                  onResetCar();
                } else {
                  inputRef.current?.triggerAction('resetCar');
                }
              }}
              onContextMenu={(e) => e.preventDefault()}
              className="inline-flex h-10 min-w-[48px] items-center justify-center gap-1.5 rounded-lg border border-white/22 bg-[#0d1117]/82 px-2.5 font-mono text-xs font-bold text-zinc-100 shadow-lg transition-transform duration-75 active:scale-95 active:border-amber-300/80 active:bg-amber-500/30 touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <RotateCcw className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
              <span>R</span>
            </button>
          </div>

          {isVehicleFlooded && (
            <div
              role="status"
              data-testid="touch-vehicle-flooded-alert"
              className="rounded-md border border-cyan-300/60 bg-[#071822]/92 px-2.5 py-1 font-mono text-[10px] font-bold text-amber-300 shadow-lg"
            >
              Двигатель затоплен!
            </div>
          )}

          <button
            type="button"
            data-testid="touch-btn-exit-car"
            aria-label={isVehicleFlooded ? 'Выплыть из затопленного автомобиля' : 'Выйти из автомобиля'}
            title={isVehicleFlooded ? 'Выплыть (F)' : 'Выйти из автомобиля (F)'}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.currentTarget.blur();
              onInteract?.();
            }}
            onContextMenu={(e) => e.preventDefault()}
            className={
              isVehicleFlooded
                ? 'inline-flex h-10 min-w-[104px] items-center justify-center gap-1.5 rounded-lg border border-cyan-300/80 bg-[#072634]/95 px-3 font-mono text-xs font-extrabold text-cyan-100 shadow-xl transition-transform duration-75 active:scale-95 active:bg-cyan-500/40 touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400'
                : 'inline-flex h-10 min-w-[98px] items-center justify-center gap-1.5 rounded-lg border border-amber-400/50 bg-[#1b150d]/88 px-3 font-mono text-xs font-bold text-amber-200 shadow-lg transition-transform duration-75 active:scale-95 active:border-amber-300 active:bg-amber-500/35 touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400'
            }
          >
            <LogOut
              className={`h-3.5 w-3.5 shrink-0 ${isVehicleFlooded ? 'text-cyan-300' : 'text-amber-300'}`}
              aria-hidden="true"
            />
            <span>{isVehicleFlooded ? 'Выплыть' : 'Выйти'}</span>
          </button>
        </div>

        {/* Bottom-left: Compact Horn button above ergonomic steering buttons [ ◀ ] [ ▶ ] */}
        <div className="fixed safe-bottom-left z-20 pointer-events-auto flex flex-col items-start gap-2.5">
          <TouchDriveHoldControl
            testId="touch-btn-horn"
            ariaLabel="Автомобильный клаксон"
            onActiveChange={(active) => inputRef.current?.setVirtualHorn(active)}
            className="flex h-12 w-12 sm:h-13 sm:w-13 items-center justify-center rounded-full border border-amber-300/55 bg-[#1a150c]/82 text-amber-200 shadow-lg transition-transform duration-75 touch-none select-none data-[pressed=true]:scale-95 data-[pressed=true]:border-amber-200 data-[pressed=true]:bg-amber-500/45 data-[pressed=true]:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <Megaphone className="h-5 w-5" strokeWidth={2.2} aria-hidden="true" />
          </TouchDriveHoldControl>

          <div className="flex items-center gap-3.5 sm:gap-4">
            <TouchDriveHoldControl
              testId="touch-btn-steer-left"
              ariaLabel="Повернуть руль влево"
              onActiveChange={(active) => inputRef.current?.setVirtualSteerLeft(active)}
              className="flex h-16 w-[68px] sm:h-[72px] sm:w-[76px] items-center justify-center rounded-2xl border border-white/25 bg-[#0d1117]/74 text-zinc-100 shadow-lg transition-transform duration-75 touch-none select-none data-[pressed=true]:scale-95 data-[pressed=true]:border-sky-300/90 data-[pressed=true]:bg-sky-500/35 data-[pressed=true]:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <ChevronLeft className="h-8 w-8" strokeWidth={2.5} aria-hidden="true" />
            </TouchDriveHoldControl>

            <TouchDriveHoldControl
              testId="touch-btn-steer-right"
              ariaLabel="Повернуть руль вправо"
              onActiveChange={(active) => inputRef.current?.setVirtualSteerRight(active)}
              className="flex h-16 w-[68px] sm:h-[72px] sm:w-[76px] items-center justify-center rounded-2xl border border-white/25 bg-[#0d1117]/74 text-zinc-100 shadow-lg transition-transform duration-75 touch-none select-none data-[pressed=true]:scale-95 data-[pressed=true]:border-sky-300/90 data-[pressed=true]:bg-sky-500/35 data-[pressed=true]:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <ChevronRight className="h-8 w-8" strokeWidth={2.5} aria-hidden="true" />
            </TouchDriveHoldControl>
          </div>
        </div>

        {/* Bottom-right: GTA-mobile right thumb cluster — [ P / DRIFT ], [ ТОРМОЗ / R ] & tall [ ГАЗ ] */}
        <div className="fixed safe-bottom-right z-20 pointer-events-auto flex items-end gap-3 sm:gap-3.5">
          <div className="flex flex-col items-center gap-2.5">
            {/* Compact Handbrake / Drift button */}
            <TouchDriveHoldControl
              testId="touch-btn-handbrake"
              ariaLabel="Ручной тормоз и дрифт"
              onActiveChange={(active) => inputRef.current?.setVirtualHandbrake(active)}
              className="flex h-[54px] w-[54px] sm:h-[60px] sm:w-[60px] flex-col items-center justify-center rounded-full border border-orange-400/55 bg-[#1c130d]/82 text-orange-100 shadow-lg transition-transform duration-75 touch-none select-none data-[pressed=true]:scale-95 data-[pressed=true]:border-orange-300 data-[pressed=true]:bg-orange-500/45 data-[pressed=true]:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
            >
              <span className="font-mono text-xs font-extrabold tracking-tight text-orange-300 leading-none">
                P
              </span>
              <span className="mt-0.5 font-mono text-[8px] font-bold tracking-wider uppercase text-orange-200/90 leading-none">
                DRIFT
              </span>
            </TouchDriveHoldControl>

            {/* Brake / Reverse Pedal */}
            <TouchDriveHoldControl
              testId="touch-btn-brake"
              ariaLabel="Тормоз и задний ход"
              onActiveChange={(active) => inputRef.current?.setVirtualBrake(active ? 1 : 0)}
              className="flex h-[88px] w-[62px] sm:h-28 sm:w-[74px] flex-col items-center justify-between rounded-xl border border-rose-400/45 bg-[#1b1014]/78 px-1.5 py-2 sm:py-2.5 text-rose-100 shadow-lg transition-transform duration-75 touch-none select-none data-[pressed=true]:scale-95 data-[pressed=true]:border-rose-300 data-[pressed=true]:bg-rose-500/42 data-[pressed=true]:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              <span className="font-mono text-[9px] font-bold tracking-wider uppercase text-rose-300/90 leading-none">
                ТОРМОЗ
              </span>
              <div aria-hidden="true" className="flex w-7 sm:w-8 flex-col gap-1.5 opacity-60">
                <span className="h-0.5 w-full rounded-full bg-rose-300" />
                <span className="h-0.5 w-full rounded-full bg-rose-300" />
                <span className="h-0.5 w-full rounded-full bg-rose-300" />
              </div>
              <span className="font-mono text-[11px] font-bold tracking-wide text-rose-200 leading-none">
                R
              </span>
            </TouchDriveHoldControl>
          </div>

          {/* Tall Accelerator Pedal */}
          <TouchDriveHoldControl
            testId="touch-btn-gas"
            ariaLabel="Газ"
            onActiveChange={(active) => inputRef.current?.setVirtualThrottle(active ? 1 : 0)}
            className="flex h-32 w-[66px] sm:h-36 sm:w-[76px] flex-col items-center justify-between rounded-xl border border-emerald-400/50 bg-[#0d1a14]/78 px-1.5 py-3 text-emerald-100 shadow-lg transition-transform duration-75 touch-none select-none data-[pressed=true]:scale-95 data-[pressed=true]:border-emerald-300 data-[pressed=true]:bg-emerald-500/42 data-[pressed=true]:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <span className="font-mono text-[11px] font-bold tracking-widest uppercase text-emerald-200 leading-none">
              ГАЗ
            </span>
            <div aria-hidden="true" className="flex w-8 flex-col gap-2 opacity-65">
              <span className="h-0.5 w-full rounded-full bg-emerald-300" />
              <span className="h-0.5 w-full rounded-full bg-emerald-300" />
              <span className="h-0.5 w-full rounded-full bg-emerald-300" />
              <span className="h-0.5 w-full rounded-full bg-emerald-300" />
            </div>
            <ArrowUp className="h-4 w-4 text-emerald-300" aria-hidden="true" />
          </TouchDriveHoldControl>
        </div>
      </div>
    );
  }

  const isOnFoot = mode === 'onfoot';

  return (
    <div
      data-testid="touch-controls-layer"
      data-touch-mode={isOnFoot ? 'onfoot' : 'freecam'}
      className="fixed inset-0 z-10 pointer-events-none select-none touch-none"
    >
      {/* Right half of viewport: invisible swipe zone for camera rotation */}
      <div
        data-testid="touch-look-zone"
        aria-label="Зона обзора камеры"
        onPointerDown={handleLookDown}
        onPointerMove={handleLookMove}
        onPointerUp={handleLookUp}
        onPointerCancel={handleLookUp}
        onLostPointerCapture={handleLookUp}
        onContextMenu={(e) => e.preventDefault()}
        className="fixed top-0 right-0 h-full w-1/2 z-10 pointer-events-auto touch-none"
      />

      {/* Bottom-left: virtual analog movement joystick */}
      <div className="fixed safe-bottom-left z-20 pointer-events-auto">
        <div
          ref={joystickBaseRef}
          data-testid="touch-joystick"
          data-active="false"
          role="slider"
          aria-label="Виртуальный джойстик движения"
          aria-valuemin={-1}
          aria-valuemax={1}
          aria-valuenow={0}
          onPointerDown={handleJoystickDown}
          onPointerMove={handleJoystickMove}
          onPointerUp={handleJoystickUp}
          onPointerCancel={handleJoystickUp}
          onLostPointerCapture={handleJoystickUp}
          onContextMenu={(e) => e.preventDefault()}
          className="relative flex h-28 w-28 sm:h-32 sm:w-32 items-center justify-center rounded-full border border-white/22 bg-[#0d1117]/58 shadow-lg touch-none transition-colors data-[active=true]:border-white/45 data-[active=true]:bg-[#0d1117]/72"
        >
          {/* Subtle inner guide ring & directional pips */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-3 rounded-full border border-white/10"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2 left-1/2 h-1.5 w-0.5 -translate-x-1/2 rounded-full bg-white/30"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2 left-1/2 h-1.5 w-0.5 -translate-x-1/2 rounded-full bg-white/30"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-2 top-1/2 h-0.5 w-1.5 -translate-y-1/2 rounded-full bg-white/30"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-2 top-1/2 h-0.5 w-1.5 -translate-y-1/2 rounded-full bg-white/30"
          />

          {/* Movable thumb stick (transform mutated directly via ref) */}
          <div
            ref={joystickKnobRef}
            data-testid="touch-joystick-knob"
            aria-hidden="true"
            className="pointer-events-none h-12 w-12 sm:h-14 sm:w-14 rounded-full border border-white/55 bg-zinc-200/82 shadow-md will-change-transform"
          />
        </div>
      </div>

      {/* Bottom-right: On-Foot (Enter Car, Sprint, Jump) or FreeCam (Boost, Up, Down) */}
      {isOnFoot ? (
        <div className="fixed safe-bottom-right z-20 pointer-events-auto flex flex-col items-end gap-2.5">
          {canEnterVehicle && (
            <button
              type="button"
              data-testid="touch-btn-enter-car"
              aria-label={`Сесть в ${nearbyVehicleName ?? 'автомобиль'}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.currentTarget.blur();
                onInteract?.();
              }}
              onContextMenu={(e) => e.preventDefault()}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-amber-300/80 bg-[#1f1609]/92 px-4 py-2 font-mono text-xs font-extrabold tracking-wide text-amber-100 shadow-xl transition-transform duration-75 active:scale-95 active:bg-amber-500/45 touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <Car className="h-4 w-4 text-amber-300 shrink-0" aria-hidden="true" />
              <span>СЕСТЬ · {nearbyVehicleName ?? 'Авто'}</span>
            </button>
          )}
          <div className="flex items-end gap-3">
            <TouchActionButton
              action="boost"
              label="Бег"
              ariaLabel="Бег персонажа"
              accent="boost"
              icon="boost"
              inputRef={inputRef}
            />
            <TouchActionButton
              action="jump"
              label="Прыжок"
              ariaLabel="Прыжок персонажа"
              icon="up"
              inputRef={inputRef}
            />
          </div>
        </div>
      ) : (
        <div className="fixed safe-bottom-right z-20 pointer-events-auto flex items-end gap-3">
          <TouchActionButton
            action="boost"
            label="Boost"
            ariaLabel="Ускорение камеры"
            accent="boost"
            icon="boost"
            inputRef={inputRef}
          />
          <div className="flex flex-col gap-2.5">
            <TouchActionButton
              action="up"
              label="Up"
              ariaLabel="Поднять камеру вверх"
              icon="up"
              inputRef={inputRef}
            />
            <TouchActionButton
              action="down"
              label="Down"
              ariaLabel="Опустить камеру вниз"
              icon="down"
              inputRef={inputRef}
            />
          </div>
        </div>
      )}
    </div>
  );
}
