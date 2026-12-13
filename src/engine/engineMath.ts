/**
 * Pure engine math, delta-time clamping, unified analog axis kinematics,
 * virtual joystick normalization, and throttled HUD metric sampling.
 * Decoupled from Three.js DOM/WebGL so all core math is deterministically unit-testable.
 */

export const MAX_DELTA_TIME = 0.05;
export const MAX_PITCH_RADIANS = (85 * Math.PI) / 180;
export const HUD_UPDATE_INTERVAL_MS = 250; // 4 Hz max update rate

export interface Vec2Like {
  x: number;
  y: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/**
 * Device-agnostic movement & camera axes shared across keyboard/mouse and mobile touch.
 */
export interface UnifiedAxisInput {
  moveX: number; // -1 (left) .. +1 (right)
  moveY: number; // -1 (backward) .. +1 (forward)
  vertical: number; // -1 (down) .. +1 (up)
  boost: boolean;
}

export interface PerformanceStats {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  cameraPosition: Vec3Like;
  cameraSpeed: number;
  surface?: string;
  groundHeight?: number;
  timeHours?: number;
  timePaused?: boolean;
  timeScale?: number;
  timePresetLabel?: string;
  bloomEnabled?: boolean;
  activeCars?: number;
  carBudget?: number;
  manualCars?: number;
  trafficActive?: number;
  trafficPool?: number;
  trafficEnabled?: boolean;
  pedsActive?: number;
  pedsPool?: number;
  pedsEnabled?: boolean;
}

/**
 * Clamps frame delta time to [0, maxDt] seconds to prevent physics/camera
 * explosions when returning from a backgrounded browser tab.
 */
export function clampDeltaTime(rawDtSeconds: number, maxDt = MAX_DELTA_TIME): number {
  if (!Number.isFinite(rawDtSeconds) || rawDtSeconds <= 0) {
    return 0;
  }
  return Math.min(rawDtSeconds, maxDt);
}

/**
 * Clamps camera vertical pitch angle to prevent gimbal-lock flip-over.
 */
export function clampPitch(pitchRadians: number, limit = MAX_PITCH_RADIANS): number {
  if (!Number.isFinite(pitchRadians)) {
    return 0;
  }
  return Math.max(-limit, Math.min(limit, pitchRadians));
}

/**
 * Frame-rate-independent exponential damping.
 */
export function dampValue(current: number, target: number, lambda: number, dt: number): number {
  if (dt <= 0) return current;
  const factor = 1 - Math.exp(-lambda * dt);
  return current + (target - current) * factor;
}

/**
 * Normalizes a 2D vector into the unit circle (length <= 1), preserving analog magnitude < 1.
 */
export function clampToUnitCircle(
  x: number,
  y: number,
  out: Vec2Like = { x: 0, y: 0 }
): Vec2Like {
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;
  const lenSq = safeX * safeX + safeY * safeY;
  if (lenSq > 1) {
    const invLen = 1 / Math.sqrt(lenSq);
    out.x = safeX * invLen;
    out.y = safeY * invLen;
  } else {
    out.x = safeX;
    out.y = safeY;
  }
  return out;
}

/**
 * Combines keyboard digital axes with virtual analog stick axes into a single
 * normalized [-1..1] unit-circle vector.
 */
export function combineMoveAxes(
  kbX: number,
  kbY: number,
  virtX: number,
  virtY: number,
  out: Vec2Like = { x: 0, y: 0 }
): Vec2Like {
  // Normalize keyboard diagonals first so W+D alone has magnitude 1
  const kbNorm = clampToUnitCircle(kbX, kbY, { x: 0, y: 0 });
  const virtNorm = clampToUnitCircle(virtX, virtY, { x: 0, y: 0 });
  return clampToUnitCircle(kbNorm.x + virtNorm.x, kbNorm.y + virtNorm.y, out);
}

/**
 * Converts pointer pixel offset (dx, dy from joystick center) into:
 * - knob visual pixel offset clamped inside maxRadius
 * - normalized gameplay axes (x: -1..1 right, y: -1..1 forward/up) with radial deadzone.
 */
export function computeJoystickOutput(
  dx: number,
  dy: number,
  maxRadius: number,
  deadzone = 0.1
): { knobX: number; knobY: number; axisX: number; axisY: number } {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || maxRadius <= 0) {
    return { knobX: 0, knobY: 0, axisX: 0, axisY: 0 };
  }

  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) {
    return { knobX: 0, knobY: 0, axisX: 0, axisY: 0 };
  }

  const clampedDist = Math.min(dist, maxRadius);
  const nx = dx / dist;
  const ny = dy / dist;

  const knobX = nx * clampedDist;
  const knobY = ny * clampedDist;

  const rawMagnitude = clampedDist / maxRadius;
  if (rawMagnitude <= deadzone) {
    return { knobX, knobY, axisX: 0, axisY: 0 };
  }

  // Smoothly rescale [deadzone..1] -> [0..1] so stick exits deadzone without a sudden jump
  const scaledMagnitude = Math.min(1, (rawMagnitude - deadzone) / (1 - deadzone));
  return {
    knobX,
    knobY,
    axisX: nx * scaledMagnitude,
    // Screen Y grows downward, whereas moveY = +1 means pushing stick UP (forward)
    axisY: -ny * scaledMagnitude,
  };
}

/**
 * Computes desired world-space velocity vector for a free-fly camera given
 * yaw, pitch, unified analog axes (moveX, moveY, vertical, boost), base speed, and boost multiplier.
 */
export function computeFreeFlyVelocity(
  yaw: number,
  pitch: number,
  input: UnifiedAxisInput,
  baseSpeed: number,
  boostMultiplier: number,
  out: Vec3Like = { x: 0, y: 0, z: 0 }
): Vec3Like {
  const strafeAxis = Number.isFinite(input.moveX) ? input.moveX : 0;
  const forwardAxis = Number.isFinite(input.moveY) ? input.moveY : 0;
  const verticalAxis = Number.isFinite(input.vertical)
    ? Math.max(-1, Math.min(1, input.vertical))
    : 0;

  if (
    Math.abs(forwardAxis) < 1e-5 &&
    Math.abs(strafeAxis) < 1e-5 &&
    Math.abs(verticalAxis) < 1e-5
  ) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    return out;
  }

  // Forward direction in Three.js right-handed YXZ convention (yaw=0 looks down -Z)
  const cosPitch = Math.cos(pitch);
  const fwdX = -Math.sin(yaw) * cosPitch;
  const fwdY = Math.sin(pitch);
  const fwdZ = -Math.cos(yaw) * cosPitch;

  // Right direction lies in horizontal XZ plane perpendicular to forward
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);

  let vx = fwdX * forwardAxis + rightX * strafeAxis;
  let vy = fwdY * forwardAxis + verticalAxis;
  let vz = fwdZ * forwardAxis + rightZ * strafeAxis;

  // Preserve analog magnitude when <= 1 (e.g. half-tilted joystick), clamp if combined > 1
  const rawMag = Math.hypot(vx, vy, vz);
  const clampedMag = Math.min(1, rawMag);
  const speed = baseSpeed * (input.boost ? boostMultiplier : 1);

  if (rawMag > 1e-8) {
    const scale = (clampedMag / rawMag) * speed;
    vx *= scale;
    vy *= scale;
    vz *= scale;
  }

  out.x = vx;
  out.y = vy;
  out.z = vz;
  return out;
}

/**
 * Throttled performance metrics accumulator (default 250ms = 4 Hz max)
 * so React HUD updates stay completely decoupled from the 60fps+ render loop.
 */
export class MetricsSampler {
  private readonly intervalMs: number;
  private elapsedMs = 0;
  private frameCount = 0;
  private lastEmittedFps = 0;

  constructor(intervalMs = HUD_UPDATE_INTERVAL_MS) {
    this.intervalMs = Math.max(50, intervalMs);
  }

  public sample(
    rawFrameMs: number,
    drawCalls: number,
    triangles: number,
    cameraPosition: Vec3Like,
    cameraSpeed: number,
    surface?: string,
    groundHeight?: number
  ): PerformanceStats | null {
    const safeMs = Number.isFinite(rawFrameMs) && rawFrameMs > 0 ? rawFrameMs : 0;
    this.elapsedMs += safeMs;
    this.frameCount += 1;

    if (this.elapsedMs < this.intervalMs) {
      return null;
    }

    const avgFrameMs = this.elapsedMs / this.frameCount;
    const instantFps = avgFrameMs > 0 ? 1000 / avgFrameMs : 0;
    const smoothedFps =
      this.lastEmittedFps === 0
        ? instantFps
        : this.lastEmittedFps * 0.35 + instantFps * 0.65;
    this.lastEmittedFps = smoothedFps;

    const stats: PerformanceStats = {
      fps: Math.round(smoothedFps),
      frameTimeMs: Number(avgFrameMs.toFixed(1)),
      drawCalls,
      triangles,
      cameraPosition: {
        x: Number(cameraPosition.x.toFixed(1)),
        y: Number(cameraPosition.y.toFixed(1)),
        z: Number(cameraPosition.z.toFixed(1)),
      },
      cameraSpeed: Number(cameraSpeed.toFixed(1)),
      surface,
      groundHeight,
    };

    this.elapsedMs = 0;
    this.frameCount = 0;
    return stats;
  }

  public reset(): void {
    this.elapsedMs = 0;
    this.frameCount = 0;
    this.lastEmittedFps = 0;
  }
}
