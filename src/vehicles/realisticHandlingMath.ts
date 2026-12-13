import type { GroundSurfaceType } from '../physics/CollisionWorld';
import type { VehicleClassId } from './VehicleCatalog';
import type { RaycastDrivetrainSpec } from './VehicleManifest';
import type { VehiclePhysicsConfig } from './VehicleConfig';

export type VehicleDriveType = RaycastDrivetrainSpec['driveType'];

/**
 * Pure, deterministic, zero-GC vehicle dynamics math for realistic steering,
 * Ackermann geometry, 6-speed gearbox torque curves, normalized anti-roll bars,
 * ABS front-biased trail-braking, controlled power-slide drift grip envelopes,
 * anti-spin yaw stabilization, class-aware surface grip, and aerodynamic stability.
 */

export interface AckermannOutput {
  leftRad: number;
  rightRad: number;
}

export interface GearboxState {
  gear: number; // -1 = R, 0 = N, 1..6 = D1..D6
  rpm: number; // 0.15 .. 0.99
  shiftCutTimer: number; // seconds remaining of brief upshift torque cut
  shiftCooldown: number; // prevents rapid oscillation / gear hunting
}

export interface GearboxStepResult {
  engineForceMagnitude: number; // >= 0 forward propulsion force magnitude
  engineBrakingForce: number; // >= 0 off-throttle compression braking force
  rpm: number;
  gear: number;
  isShifting: boolean;
}

export interface BrakeDistributionOutput {
  frontBrake: number;
  rearBrake: number;
  absActive: boolean;
}

export interface AeroForcesOutput {
  dragForceN: number;
  downforceN: number;
}

export interface SurfaceHandlingModifiers {
  gripMultiplier: number;
  rollingDragMultiplier: number;
}

const GEAR_TORQUE_MULTIPLIERS = [0, 1.28, 1.1, 0.97, 0.86, 0.77, 0.7] as const;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

/**
 * Computes physically accurate Ackermann front wheel steering angles so the inner front
 * wheel turns at a tighter radius than the outer wheel around the shared corner center.
 * Convention: +steerRad turns LEFT (+Y yaw in Three.js/cannon-es); FL is +X, FR is -X.
 */
export function computeAckermannAngles(
  steerRad: number,
  wheelbase: number,
  frontTrackWidth: number,
  out: AckermannOutput = { leftRad: 0, rightRad: 0 }
): AckermannOutput {
  if (!Number.isFinite(steerRad) || Math.abs(steerRad) < 1e-4) {
    out.leftRad = 0;
    out.rightRad = 0;
    return out;
  }

  const safeWheelbase = Math.max(1.2, wheelbase);
  const halfTrack = Math.max(0.3, frontTrackWidth * 0.5);
  const absAngle = Math.min(Math.abs(steerRad), 0.72);
  const turnRadius = safeWheelbase / Math.tan(absAngle);

  const innerAngle = Math.atan(safeWheelbase / Math.max(0.7, turnRadius - halfTrack));
  const outerAngle = Math.atan(safeWheelbase / (turnRadius + halfTrack));

  if (steerRad > 0) {
    // Turning left: FL (+X) is inside wheel, FR (-X) is outside wheel
    out.leftRad = innerAngle;
    out.rightRad = outerAngle;
  } else {
    // Turning right: FR (-X) is inside wheel, FL (+X) is outside wheel
    out.leftRad = -outerAngle;
    out.rightRad = -innerAngle;
  }
  return out;
}

/**
 * Computes realistic speed-sensitive steering target with calibrated urban/highway curve:
 * - 0..25 km/h: full nimble city steering (~0.52..0.58 rad)
 * - 100 km/h: smooth progressive compression (~0.24 rad)
 * - 200+ km/h: planted highway precision (~0.11..0.14 rad)
 * Plus gentle velocity-aligned pneumatic-trail countersteer during slides.
 */
export function computeSpeedSensitiveTargetSteer(
  steerInput: number, // -1 (A/left) .. +1 (D/right)
  speedKmh: number,
  maxLowSpeedRad: number,
  maxHighSpeedRad: number,
  slipAngleRad: number,
  countersteerAssist: number,
  isHandbrake: boolean
): number {
  const clampedIn = clamp(steerInput, -1, 1);
  // Subtle nonlinear input shaping makes light taps crisp for highway lane changes
  // while preserving full lock at 1.0 input
  const shapedIn = Math.sign(clampedIn) * Math.pow(Math.abs(clampedIn), 1.15);

  const midSteer = lerp(maxHighSpeedRad, maxLowSpeedRad, 0.28);
  let maxSteer: number;
  if (speedKmh <= 25) {
    maxSteer = lerp(maxLowSpeedRad, maxLowSpeedRad * 0.96, smoothstep01(speedKmh / 25));
  } else if (speedKmh <= 100) {
    maxSteer = lerp(maxLowSpeedRad * 0.96, midSteer, smoothstep01((speedKmh - 25) / 75));
  } else {
    maxSteer = lerp(midSteer, maxHighSpeedRad, smoothstep01((speedKmh - 100) / 105));
  }

  let targetSteer = -shapedIn * maxSteer;

  // Natural caster self-aligning torque + countersteer assist when tail steps out at speed
  if (speedKmh > 18 && countersteerAssist > 0.01 && Math.abs(slipAngleRad) > 0.04) {
    // If rear kicks right (-X), car nose points left (+yaw) while velocity trails right
    // (-X -> lateralSpeed < 0 -> slipAngleRad < 0). Countersteering right needs negative steerRad
    // -> assist shares the exact sign of slipAngleRad!
    const speedFactor = clamp01((speedKmh - 18) / 48);
    const assistScale = clamp(countersteerAssist, 0, 1) * (isHandbrake ? 0.44 : 0.36);
    const assistRad = clamp(
      slipAngleRad * assistScale * speedFactor,
      -maxLowSpeedRad * 0.52,
      maxLowSpeedRad * 0.52
    );
    targetSteer = clamp(targetSteer + assistRad, -maxLowSpeedRad * 1.05, maxLowSpeedRad * 1.05);
  }

  return targetSteer;
}

/**
 * Evaluates a realistic internal-combustion engine torque curve across normalized RPM [0..1].
 * Low RPM builds smoothly, midrange [0.42..0.84] peaks strongly, and near-redline tapers cleanly.
 */
export function evaluateEngineTorqueCurve(rpmNormalized: number): number {
  const r = clamp(rpmNormalized, 0.12, 1.0);
  if (r < 0.45) {
    // Smooth rise from idle (~0.72) up to peak midrange torque (1.04)
    const t = (r - 0.12) / 0.33;
    return 0.74 + (0.3 * (1 - Math.pow(1 - t, 2)));
  }
  if (r <= 0.84) {
    // Broad meaty powerband plateau peaking at 1.06 around 0.68 RPM
    const t = (r - 0.45) / 0.39;
    return 1.04 + Math.sin(t * Math.PI) * 0.05;
  }
  // Gentle rev-limiter taper from 0.84..1.0
  const t = (r - 0.84) / 0.16;
  return Math.max(0.68, 1.04 - t * 0.32);
}

/**
 * Advances the 6-speed automatic gearbox with hysteresis upshifts/downshifts,
 * brief upshift torque-cut feel, realistic RPM calculation, and off-throttle engine braking.
 */
export function stepTransmissionAndTorque(
  state: GearboxState,
  speedKmh: number,
  forwardSpeedMs: number,
  throttle: number,
  isReversing: boolean,
  isBurnout: boolean,
  gearMaxSpeedsKmh: readonly number[],
  maxEngineForce: number,
  maxSpeedKmh: number,
  maxReverseSpeedKmh: number,
  dt: number,
  out: GearboxStepResult = {
    engineForceMagnitude: 0,
    engineBrakingForce: 0,
    rpm: 0.14,
    gear: 0,
    isShifting: false,
  }
): GearboxStepResult {
  const dtSafe = Math.max(0, Math.min(dt, 0.05));
  state.shiftCutTimer = Math.max(0, state.shiftCutTimer - dtSafe);
  state.shiftCooldown = Math.max(0, state.shiftCooldown - dtSafe);

  const numGears = Math.max(1, Math.min(6, gearMaxSpeedsKmh.length));

  if (isReversing || forwardSpeedMs < -0.45) {
    state.gear = -1;
    const revNorm = clamp01(speedKmh / Math.max(10, maxReverseSpeedKmh));
    state.rpm = clamp(0.18 + revNorm * 0.72 + throttle * 0.08, 0.14, 0.96);
    out.engineForceMagnitude = 0;
    out.engineBrakingForce = 0;
    out.rpm = state.rpm;
    out.gear = state.gear;
    out.isShifting = false;
    return out;
  }

  if (isBurnout) {
    state.gear = 1;
    state.rpm = clamp(0.84 + throttle * 0.14, 0.78, 0.98);
    out.engineForceMagnitude = maxEngineForce * throttle;
    out.engineBrakingForce = 0;
    out.rpm = state.rpm;
    out.gear = 1;
    out.isShifting = false;
    return out;
  }

  if (speedKmh < 1.0 && throttle < 0.04) {
    state.gear = 0;
    state.rpm = lerp(state.rpm, 0.14, Math.min(1, dtSafe * 10));
    out.engineForceMagnitude = 0;
    out.engineBrakingForce = 0;
    out.rpm = state.rpm;
    out.gear = 0;
    out.isShifting = false;
    return out;
  }

  // Ensure active drive gear 1..numGears
  if (state.gear < 1) {
    state.gear = 1;
  } else if (state.gear > numGears) {
    state.gear = numGears;
  }

  // Scale gear ceiling speeds proportionally if user tuned maxSpeedKmh via VehicleTuningPanel
  const nominalTop = Math.max(40, gearMaxSpeedsKmh[numGears - 1] ?? maxSpeedKmh);
  const speedScale = clamp(maxSpeedKmh / nominalTop, 0.5, 1.8);

  const curGearTop = (gearMaxSpeedsKmh[state.gear - 1] ?? maxSpeedKmh) * speedScale;
  const prevGearTop = state.gear > 1 ? gearMaxSpeedsKmh[state.gear - 2] * speedScale : 0;

  // Compute wheel-coupled RPM inside current gear
  const gearFloorSpeed = prevGearTop * 0.52;
  const inGearRatio = clamp01(
    (speedKmh - gearFloorSpeed) / Math.max(12, curGearTop - gearFloorSpeed)
  );
  const rawRpm = clamp(0.2 + inGearRatio * 0.76 + throttle * 0.04, 0.15, 0.99);

  // Hysteresis automatic shifting:
  // - Upshift when near top of gear (rpm >= 0.92 or speed >= 96% of gear top)
  // - Downshift when slowing below previous gear sweet spot (prevents lugging & adds corner-exit punch!)
  if (state.shiftCooldown <= 0) {
    if (state.gear < numGears && (rawRpm >= 0.92 || speedKmh >= curGearTop * 0.97)) {
      state.gear += 1;
      state.shiftCutTimer = 0.07; // crisp dual-clutch 70ms upshift torque cut
      state.shiftCooldown = 0.24;
    } else if (
      state.gear > 1 &&
      speedKmh < prevGearTop * (throttle > 0.65 ? 0.86 : 0.74)
    ) {
      state.gear -= 1;
      state.shiftCooldown = 0.2;
    }
  }

  // Recompute RPM smoothly in final selected gear
  const finalTop = (gearMaxSpeedsKmh[state.gear - 1] ?? maxSpeedKmh) * speedScale;
  const finalPrevTop = state.gear > 1 ? gearMaxSpeedsKmh[state.gear - 2] * speedScale : 0;
  const finalFloor = finalPrevTop * 0.52;
  const finalInGear = clamp01((speedKmh - finalFloor) / Math.max(12, finalTop - finalFloor));
  const targetRpm = clamp(
    0.2 + finalInGear * 0.76 + (state.shiftCutTimer > 0 ? -0.06 : throttle * 0.04),
    0.15,
    0.98
  );
  state.rpm = lerp(state.rpm, targetRpm, Math.min(1, dtSafe * 16));

  // Compute wheel force from gear ratio * engine torque curve * top-speed governor
  const speedRatio = clamp01(speedKmh / Math.max(20, maxSpeedKmh));
  const governor =
    speedRatio < 0.9
      ? 1.0
      : Math.max(0, (1.0 - speedRatio) / 0.1);
  const gearMult = GEAR_TORQUE_MULTIPLIERS[state.gear] ?? 0.72;
  const torqueFactor = evaluateEngineTorqueCurve(state.rpm);
  // During the 70ms dual-clutch shift cut, retain 30% driveline momentum so acceleration feels punchy
  const shiftFactor = state.shiftCutTimer > 0 ? 0.3 : 1.0;

  const engineForceMagnitude =
    throttle > 0.02
      ? maxEngineForce * throttle * gearMult * torqueFactor * governor * shiftFactor
      : 0;

  // Natural off-throttle engine compression braking (stronger in low gears / high RPM)
  const engineBrakingForce =
    throttle <= 0.02 && speedKmh > 3.5
      ? (1.8 + state.rpm * 4.4) * (1.35 - state.gear * 0.14)
      : 0;

  out.engineForceMagnitude = engineForceMagnitude;
  out.engineBrakingForce = Math.max(0, engineBrakingForce);
  out.rpm = state.rpm;
  out.gear = state.gear;
  out.isShifting = state.shiftCutTimer > 0;
  return out;
}

/**
 * Computes anti-roll bar (sway bar) counter-roll vertical force magnitude for one axle.
 * Uses normalized travel difference `(leftCompression - rightCompression) / suspensionRestLength`
 * so body roll stays crisp & physically impossible to flip on flat asphalt across all vehicle classes.
 * When `suspensionRestLength` is omitted it defaults to 1.0 (direct meter difference).
 */
export function computeAntiRollBarForce(
  leftCompression: number,
  rightCompression: number,
  antiRollStiffness: number,
  maxForce: number,
  suspensionRestLength = 1.0
): number {
  const safeRest = Math.max(0.1, suspensionRestLength);
  const travelDiff = (leftCompression - rightCompression) / safeRest;
  if (!Number.isFinite(travelDiff) || Math.abs(travelDiff) < 1e-4) {
    return 0;
  }
  return clamp(travelDiff * antiRollStiffness, -maxForce, maxForce);
}

/**
 * Computes realistic front-biased brake distribution (~64/36) with smooth ABS pulsing
 * during high-speed braking + steering so the driver can trail-brake cleanly into corners.
 */
export function computeBrakeDistribution(
  brakeInput: number,
  maxBrakeForce: number,
  speedKmh: number,
  steerAbs: number,
  elapsedSec: number,
  out: BrakeDistributionOutput = { frontBrake: 0, rearBrake: 0, absActive: false }
): BrakeDistributionOutput {
  const b = clamp01(brakeInput);
  if (b <= 0.01) {
    out.frontBrake = 0;
    out.rearBrake = 0;
    out.absActive = false;
    return out;
  }

  // Front weight transfer under braking gives the front axle ~65/35 stopping capacity
  let frontFactor = 1.18;
  let rearFactor = 0.74;
  let absActive = false;

  // ABS engages under hard braking at speed, especially when trail-braking into a corner
  if (b > 0.72 && speedKmh > 22) {
    absActive = true;
    const pulse = 0.86 + 0.14 * Math.sin(elapsedSec * 52);
    // Slightly ease front lockup when steering hard so the nose still turns in cleanly!
    const steerRelief = 1.0 - clamp01(steerAbs) * 0.16;
    frontFactor *= pulse * steerRelief;
    rearFactor *= pulse;
  }

  out.frontBrake = maxBrakeForce * b * frontFactor;
  out.rearBrake = maxBrakeForce * b * rearFactor;
  out.absActive = absActive;
  return out;
}

/**
 * Looks up class-aware surface grip & rolling resistance modifiers from VehiclePhysicsConfig.
 * Off-road SUVs retain high traction (~0.92) on park/sand/dirt while sports cars slide & kick up dust.
 */
export function getSurfaceHandlingModifiers(
  surface: GroundSurfaceType,
  config: VehiclePhysicsConfig,
  out: SurfaceHandlingModifiers = { gripMultiplier: 1.0, rollingDragMultiplier: 1.0 },
  vehicleClass?: VehicleClassId
): SurfaceHandlingModifiers {
  const mappedSurface: keyof VehiclePhysicsConfig['surfaceModifiers'] =
    surface === 'water_shallow' || surface === 'water_deep' ? 'water' : surface;
  const rawGrip = config.surfaceModifiers[mappedSurface] ?? config.surfaceModifiers.road ?? 1.0;
  let grip = Number.isFinite(rawGrip) ? clamp(rawGrip, 0.35, 1.25) : 1.0;

  const isOffroadSuv = vehicleClass === 'suv';
  if (isOffroadSuv && (surface === 'park' || surface === 'sand' || surface === 'ground')) {
    grip = Math.max(grip, surface === 'sand' ? 0.91 : 0.94);
  }
  out.gripMultiplier = grip;

  switch (surface) {
    case 'sand':
      out.rollingDragMultiplier = isOffroadSuv ? 1.25 : 1.95;
      break;
    case 'water_shallow':
      out.rollingDragMultiplier = 2.6;
      break;
    case 'water_deep':
      out.rollingDragMultiplier = 3.8;
      break;
    case 'water':
      out.rollingDragMultiplier = 2.4;
      break;
    case 'park':
    case 'ground':
      out.rollingDragMultiplier = isOffroadSuv ? 1.12 : 1.38;
      break;
    case 'pier':
      out.rollingDragMultiplier = 1.08;
      break;
    default:
      out.rollingDragMultiplier = 1.0;
      break;
  }
  return out;
}

/**
 * Computes target rear tire `frictionSlip` for controlled GTA-style drifting:
 * - Normal driving: planted baseline rear grip (~2.7–3.1)
 * - Handbrake (`Space` > 16 km/h): quick drop to `driftRearGrip` (~0.85–1.15) while front stays high
 * - Power-Slide Hold: even AFTER releasing Space, holding throttle while `|slipAngle| > 10°`
 *   keeps rear grip in a controllable drift window (`~1.10–1.45`) for long sweeping slides!
 * - Burnout (< 10 km/h): very low rear traction for smoky stationary wheelspin
 */
export function computeDriftRearGripTarget(
  baseRearGrip: number,
  driftRearGrip: number,
  maintainRearGrip: number,
  isHandbrake: boolean,
  isBurnout: boolean,
  isPowerOversteer: boolean,
  throttle: number,
  speedKmh: number,
  absSlipAngleRad: number,
  surfaceGripMult: number
): number {
  if (isBurnout) {
    return Math.max(0.32, driftRearGrip * 0.42) * surfaceGripMult;
  }

  if (isHandbrake && speedKmh > 14) {
    const throttleBias = throttle > 0.25 ? 0.94 : 1.04;
    return clamp(driftRearGrip * throttleBias, 0.72, 1.45) * surfaceGripMult;
  }

  // Power-Slide Hold: sustain sweeping slide on throttle after releasing Space while slip > 10 deg (0.1745 rad)
  if (!isHandbrake && throttle > 0.25 && speedKmh > 18 && absSlipAngleRad > 0.1745) {
    // Deeper drift angles stay slightly looser; as car straightens toward 10 deg grip builds smoothly
    const angleHold = clamp01((absSlipAngleRad - 0.1745) / 0.32);
    const holdGrip = lerp(
      Math.min(baseRearGrip * 0.76, maintainRearGrip * 1.18),
      maintainRearGrip,
      angleHold
    );
    return clamp(holdGrip, driftRearGrip * 1.02, baseRearGrip) * surfaceGripMult;
  }

  if (isPowerOversteer) {
    const oversteerGrip = lerp(baseRearGrip, maintainRearGrip, 0.56);
    return clamp(oversteerGrip, maintainRearGrip, baseRearGrip) * surfaceGripMult;
  }

  return baseRearGrip * surfaceGripMult;
}

/**
 * Smoothly blends current rear tire grip toward target rear grip with asymmetric rates:
 * - Dropping grip into drift happens crisply (`dropRate ~ 16–20 / s`)
 * - Recovering grip out of drift settles silky-smooth over ~0.45s (`recoveryRate ~ 5.0 / s`)
 *   so there is zero sudden snap-whip when releasing Space or lifting throttle!
 */
export function stepRearFrictionSlip(
  currentRearGrip: number,
  targetRearGrip: number,
  dropRate: number,
  recoveryRate: number,
  dt: number
): number {
  const dtSafe = Math.max(0, Math.min(dt, 0.05));
  const rate = targetRearGrip < currentRearGrip ? Math.max(2, dropRate) : Math.max(1.2, recoveryRate);
  const blend = 1 - Math.exp(-rate * dtSafe);
  return currentRearGrip + (targetRearGrip - currentRearGrip) * blend;
}

/**
 * Anti-Spin Assist & Countersteer Authority for keyboard/touch drift control.
 * Convention:
 * - Left drift: nose points left (+yaw), velocity trails right -> slipAngleRad < 0.
 *   Spinning deeper left means yawRateRad > 0 (slipAngleRad * yawRateRad < 0).
 *   Countersteering right means steerInput > 0 (steerInput * slipAngleRad < 0).
 * Returns yaw angular acceleration (rad/s^2) to apply to chassisBody.angularVelocity.y.
 */
export function computeDriftAntiSpinCorrection(
  slipAngleRad: number,
  yawRateRad: number,
  steerInput: number,
  speedKmh: number,
  countersteerAssist01: number,
  maxSlipAngleRad = 0.84
): number {
  const absSlip = Math.abs(slipAngleRad);
  if (speedKmh < 16 || absSlip < 0.14) {
    return 0;
  }

  const speedGain = clamp01((speedKmh - 16) / 42);
  const assist = clamp01(countersteerAssist01);
  let yawAccel = 0;

  // 1. Soft Anti-Spin Barrier starting at ~41-42 deg (0.72 rad) and ramping strongly past ~48 deg (0.84 rad)
  const softThreshold = Math.min(0.73, maxSlipAngleRad * 0.86);
  const deeperIntoSlide = slipAngleRad * yawRateRad < 0;
  if (absSlip > softThreshold) {
    const excess = absSlip - softThreshold;
    const ramp = clamp01(excess / 0.24);
    if (deeperIntoSlide) {
      // Gently kill excess spin-out angular velocity so the car holds heroic 25..45 deg slides!
      yawAccel += -yawRateRad * (2.2 + 4.4 * ramp) * (0.65 + 0.65 * assist) * speedGain;
    }
    if (absSlip > maxSlipAngleRad) {
      // Gentle nose-realigning restoring torque toward velocity vector (same sign as slipAngleRad!)
      const overMax = absSlip - maxSlipAngleRad;
      yawAccel += Math.sign(slipAngleRad) * overMax * (3.2 + 3.0 * assist) * speedGain;
    }
  }

  // 2. Countersteer Authority Boost: when driver steers opposite to the slide, amplify catch control
  const isCountersteering = steerInput * slipAngleRad < -0.02;
  if (isCountersteering && absSlip > 0.175) {
    const counterEffort = Math.abs(steerInput);
    const slipFactor = clamp01(absSlip / 0.62);
    // -steerInput aligns with the direction the driver wants the nose to rotate back
    yawAccel += -steerInput * counterEffort * (1.25 + 1.85 * assist) * slipFactor * speedGain;
  }

  return clamp(yawAccel, -8.5, 8.5);
}

/**
 * Computes class-scaled aerodynamic drag & speed-squared downforce.
 * High-speed downforce presses the real cannon-es suspension onto the asphalt,
 * naturally increasing physical tire normal load & cornering stability at 120–235 km/h.
 */
export function computeAeroForces(
  speedMs: number,
  aeroDragCoeff: number,
  downforceCoeff: number,
  maxDownforceN: number,
  out: AeroForcesOutput = { dragForceN: 0, downforceN: 0 }
): AeroForcesOutput {
  if (!Number.isFinite(speedMs) || speedMs <= 0.5) {
    out.dragForceN = 0;
    out.downforceN = 0;
    return out;
  }
  const speedSq = speedMs * speedMs;
  out.dragForceN = Math.max(0, aeroDragCoeff) * speedSq;
  out.downforceN = Math.min(maxDownforceN, Math.max(0, downforceCoeff) * speedSq);
  return out;
}

/**
 * Computes subtle drivetrain-authentic cornering yaw damping & stability correction at speed,
 * keeping high-speed sweepers planted while letting RWD power-slides feel responsive.
 */
export function computeHighSpeedYawDamping(
  yawRateRad: number,
  steerInput: number,
  speedKmh: number,
  driveType: VehicleDriveType,
  isHandbrake: boolean
): number {
  if (speedKmh < 24) return 0;
  const speedFactor = clamp01((speedKmh - 24) / 140);
  // When steering is released at high speed, damp residual yaw oscillation firmly so car tracks straight
  const straightness = 1 - clamp01(Math.abs(steerInput) * 1.6);
  const driveGain = driveType === 'AWD' ? 1.2 : driveType === 'FWD' ? 1.15 : 0.95;
  const handbrakeAtten = isHandbrake ? 0.25 : 1.0;
  return -yawRateRad * (0.45 + straightness * 1.1) * speedFactor * driveGain * handbrakeAtten;
}
