import { Vec2Like, clampToUnitCircle, combineMoveAxes } from './engineMath';

export type InputActionName =
  | 'up'
  | 'down'
  | 'boost'
  | 'jump'
  | 'interact'
  | 'reset'
  | 'resetCar'
  | 'turnLeft'
  | 'turnRight'
  | 'horn'
  | (string & {});

/**
 * Unified device-agnostic input manager for PC (keyboard + mouse) and Mobile (multi-touch).
 * Exposes normalized virtual axes for On-Foot / FreeCam (moveX, moveY, vertical, boost, lookDelta)
 * and Driving (throttle, brake, steer, resetCar, turnLeft, turnRight) with zero React re-renders.
 */
export class InputManager {
  private readonly targetElement: HTMLElement;
  private readonly pressedKeys = new Set<string>();
  private readonly virtualActions = new Set<string>();
  private readonly pendingActionPresses = new Set<string>();

  // Public unified FreeCam / On-Foot axes refreshed each frame before systems update
  public moveX = 0; // -1..1 (left/right)
  public moveY = 0; // -1..1 (backward/forward)
  public vertical = 0; // -1..1 (down/up)
  public boost = false;
  public lookDeltaX = 0;
  public lookDeltaY = 0;

  // Public unified Driving axes refreshed each frame before physics update
  public throttle = 0; // 0..1
  public brake = 0; // 0..1 (brake while moving forward, reverse when stopped)
  public steer = 0; // -1 (left) .. +1 (right)
  public handbrake = false; // Space / Touch [DRIFT]
  public lookBack = false; // KeyB or Middle Mouse Button hold
  public horn = false; // KeyG / Shift (drive mode) / Touch [📢]
  public hornHoldSec = 0;

  // Virtual analog stick input (-1..1) for FreeCam / On-Foot
  private virtualMoveX = 0;
  private virtualMoveY = 0;

  // Independent virtual multi-touch driving inputs (separate state so steer never clears gas!)
  private virtualThrottle = 0;
  private virtualBrake = 0;
  private virtualSteerLeft = false;
  private virtualSteerRight = false;
  private virtualHandbrake = false;
  private virtualHorn = false;

  // Mouse drag & middle-click look-back state on desktop canvas
  private activePointerButtons = 0;
  private middleMouseHeld = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pendingLookX = 0;
  private pendingLookY = 0;
  private wheelDeltaY = 0;
  private disposed = false;

  // Pre-allocated scratch buffers (zero GC per frame)
  private readonly combinedMoveScratch: Vec2Like = { x: 0, y: 0 };
  private readonly virtualClampScratch: Vec2Like = { x: 0, y: 0 };

  constructor(targetElement: HTMLElement) {
    this.targetElement = targetElement;
    this.bindEvents();
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target) {
      const isRangeInput =
        target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'range';
      if (isRangeInput) {
        if (
          event.code === 'ArrowUp' ||
          event.code === 'ArrowDown' ||
          event.code === 'ArrowLeft' ||
          event.code === 'ArrowRight' ||
          event.code === 'Space'
        ) {
          event.preventDefault();
        }
        target.blur();
      } else if (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable
      ) {
        return;
      }
    }

    if (event.code === 'Space') {
      event.preventDefault();
    }

    const wasDown = this.pressedKeys.has(event.code);
    this.pressedKeys.add(event.code);

    if (!wasDown) {
      if (event.code === 'KeyF' || event.code === 'KeyE') {
        this.pendingActionPresses.add('interact');
      } else if (event.code === 'Space') {
        this.pendingActionPresses.add('jump');
      } else if (event.code === 'KeyR') {
        this.pendingActionPresses.add('reset');
        this.pendingActionPresses.add('resetCar');
      } else if (event.code === 'KeyZ') {
        this.pendingActionPresses.add('turnLeft');
      } else if (event.code === 'KeyX') {
        this.pendingActionPresses.add('turnRight');
      } else if (
        event.code === 'KeyG' ||
        event.code === 'ShiftLeft' ||
        event.code === 'ShiftRight'
      ) {
        this.pendingActionPresses.add('horn');
      }
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };

  private readonly handleMouseDown = (event: MouseEvent): void => {
    if (event.button === 1) {
      event.preventDefault();
      this.middleMouseHeld = true;
      return;
    }
    if (event.button !== 0 && event.button !== 2) {
      return;
    }

    this.activePointerButtons |= 1 << event.button;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
    this.targetElement.style.cursor = 'grabbing';
  };

  private readonly handleMouseMove = (event: MouseEvent): void => {
    if (this.activePointerButtons === 0) {
      return;
    }

    const dx = event.clientX - this.lastPointerX;
    const dy = event.clientY - this.lastPointerY;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;

    if (Math.abs(dx) < 300 && Math.abs(dy) < 300) {
      this.pendingLookX += dx;
      this.pendingLookY += dy;
    }
  };

  private readonly handleMouseUp = (event: MouseEvent): void => {
    if (event.button === 1) {
      this.middleMouseHeld = false;
      return;
    }
    if (event.button === 0 || event.button === 2) {
      this.activePointerButtons &= ~(1 << event.button);
    }
    if (this.activePointerButtons === 0) {
      this.targetElement.style.cursor = 'grab';
    }
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.wheelDeltaY += Math.sign(event.deltaY);
  };

  private readonly handleWindowBlur = (): void => {
    this.pressedKeys.clear();
    this.activePointerButtons = 0;
    this.middleMouseHeld = false;
    this.lookBack = false;
    this.pendingLookX = 0;
    this.pendingLookY = 0;
    this.resetVirtualInputs();
    this.targetElement.style.cursor = 'grab';
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.handleWindowBlur();
    }
  };

  private bindEvents(): void {
    this.targetElement.style.cursor = 'grab';
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('blur', this.handleWindowBlur);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.targetElement.addEventListener('mousedown', this.handleMouseDown);
    this.targetElement.addEventListener('contextmenu', this.handleContextMenu);
    this.targetElement.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  /**
   * Direct virtual joystick setter (-1..1). Called imperatively from TouchControls.
   */
  public setVirtualMove(x: number, y: number): void {
    clampToUnitCircle(x, y, this.virtualClampScratch);
    this.virtualMoveX = this.virtualClampScratch.x;
    this.virtualMoveY = this.virtualClampScratch.y;
  }

  /**
   * Independent multi-touch driving pedal & steering setters (zero React re-renders).
   */
  public setVirtualThrottle(value: number): void {
    this.virtualThrottle = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  }

  public setVirtualBrake(value: number): void {
    this.virtualBrake = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  }

  public setVirtualSteerLeft(active: boolean): void {
    this.virtualSteerLeft = active;
  }

  public setVirtualSteerRight(active: boolean): void {
    this.virtualSteerRight = active;
  }

  public setVirtualHandbrake(active: boolean): void {
    this.virtualHandbrake = active;
  }

  public setVirtualHorn(active: boolean): void {
    this.virtualHorn = active;
  }

  /**
   * Fires a single-frame edge action trigger (e.g. mobile [R] reset car button).
   */
  public triggerAction(name: InputActionName): void {
    this.pendingActionPresses.add(name);
  }

  /**
   * Accumulates virtual look delta (px) from right-screen touch swipe.
   */
  public addVirtualLook(dx: number, dy: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (Math.abs(dx) < 300 && Math.abs(dy) < 300) {
      this.pendingLookX += dx;
      this.pendingLookY += dy;
    }
  }

  /**
   * Sets a named virtual action state ('up', 'down', 'boost', 'reset', 'resetCar', etc.).
   */
  public setAction(name: InputActionName, isActive: boolean): void {
    const wasActive = this.virtualActions.has(name);
    if (isActive) {
      this.virtualActions.add(name);
      if (!wasActive) {
        this.pendingActionPresses.add(name);
      }
    } else {
      this.virtualActions.delete(name);
    }
  }

  /**
   * Clears all touch/virtual inputs (e.g. when switching Touch -> PC mode, Drive <-> FreeCam, or on blur).
   */
  public resetVirtualInputs(): void {
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
    this.virtualThrottle = 0;
    this.virtualBrake = 0;
    this.virtualSteerLeft = false;
    this.virtualSteerRight = false;
    this.virtualHandbrake = false;
    this.virtualHorn = false;
    this.horn = false;
    this.hornHoldSec = 0;
    this.virtualActions.clear();
    this.pendingActionPresses.clear();
  }

  /**
   * Samples keyboard + virtual inputs into unified public axes at the start of each frame.
   */
  public beginFrame(dt = 0): void {
    const kbRight =
      this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight') ? 1 : 0;
    const kbLeft =
      this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft') ? 1 : 0;
    const kbForward =
      this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp') ? 1 : 0;
    const kbBackward =
      this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown') ? 1 : 0;

    combineMoveAxes(
      kbRight - kbLeft,
      kbForward - kbBackward,
      this.virtualMoveX,
      this.virtualMoveY,
      this.combinedMoveScratch
    );

    this.moveX = this.combinedMoveScratch.x;
    this.moveY = this.combinedMoveScratch.y;

    // Unified Driving inputs: keyboard (W/S/A/D & Arrows) + independent multi-touch pedals/buttons
    this.throttle = Math.max(kbForward, this.virtualThrottle);
    this.brake = Math.max(kbBackward, this.virtualBrake);
    const touchSteer = (this.virtualSteerRight ? 1 : 0) - (this.virtualSteerLeft ? 1 : 0);
    const rawSteer = kbRight - kbLeft + touchSteer;
    this.steer = rawSteer < -1 ? -1 : rawSteer > 1 ? 1 : rawSteer;
    this.handbrake = this.pressedKeys.has('Space') || this.virtualHandbrake;
    this.lookBack = this.pressedKeys.has('KeyB') || this.middleMouseHeld;
    this.horn =
      this.pressedKeys.has('KeyG') ||
      this.pressedKeys.has('ShiftLeft') ||
      this.pressedKeys.has('ShiftRight') ||
      this.virtualHorn ||
      this.virtualActions.has('horn');
    if (this.horn) {
      this.hornHoldSec += dt > 0 ? dt : 0;
    } else {
      this.hornHoldSec = 0;
    }

    const upActive =
      this.pressedKeys.has('KeyE') ||
      this.pressedKeys.has('Space') ||
      this.virtualActions.has('up');
    const downActive =
      this.pressedKeys.has('KeyQ') ||
      this.virtualActions.has('down');

    this.vertical = (upActive ? 1 : 0) - (downActive ? 1 : 0);

    this.boost =
      this.pressedKeys.has('ShiftLeft') ||
      this.pressedKeys.has('ShiftRight') ||
      this.virtualActions.has('boost');

    // Latch accumulated look deltas for this frame
    this.lookDeltaX = this.pendingLookX;
    this.lookDeltaY = this.pendingLookY;
    this.pendingLookX = 0;
    this.pendingLookY = 0;
  }

  /**
   * Resets per-frame look deltas and unconsumed edge triggers at the end of each frame.
   */
  public endFrame(): void {
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    this.wheelDeltaY = 0;
    this.pendingActionPresses.clear();
  }

  public isActionActive(name: InputActionName): boolean {
    if (name === 'boost') return this.boost;
    if (name === 'up') return this.vertical > 0;
    if (name === 'down') return this.vertical < 0;
    return this.virtualActions.has(name);
  }

  public consumeActionPress(name: InputActionName): boolean {
    if (this.pendingActionPresses.has(name)) {
      this.pendingActionPresses.delete(name);
      return true;
    }
    return false;
  }

  public consumeWheelDelta(): number {
    const delta = this.wheelDeltaY;
    this.wheelDeltaY = 0;
    return delta;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);

    this.targetElement.removeEventListener('mousedown', this.handleMouseDown);
    this.targetElement.removeEventListener('contextmenu', this.handleContextMenu);
    this.targetElement.removeEventListener('wheel', this.handleWheel);

    this.pressedKeys.clear();
    this.resetVirtualInputs();
    this.activePointerButtons = 0;
  }
}
