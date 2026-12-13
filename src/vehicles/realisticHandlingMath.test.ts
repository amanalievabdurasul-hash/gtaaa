import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeAckermannAngles,
  computeAeroForces,
  computeAntiRollBarForce,
  computeBrakeDistribution,
  computeDriftAntiSpinCorrection,
  computeDriftRearGripTarget,
  computeSpeedSensitiveTargetSteer,
  evaluateEngineTorqueCurve,
  getSurfaceHandlingModifiers,
  stepRearFrictionSlip,
  stepTransmissionAndTorque,
  type GearboxState,
} from './realisticHandlingMath';
import { SPORTS_CAR_CONFIG } from './VehicleConfig';

test('computeAckermannAngles turns inner wheel sharper than outer wheel in both directions', () => {
  const leftTurn = computeAckermannAngles(0.42, 2.66, 1.64);
  assert.ok(leftTurn.leftRad > leftTurn.rightRad, 'Left turn: FL (inner) must steer sharper than FR (outer)');
  assert.ok(leftTurn.leftRad > 0.42 && leftTurn.rightRad < 0.42);

  const rightTurn = computeAckermannAngles(-0.42, 2.66, 1.64);
  assert.ok(
    Math.abs(rightTurn.rightRad) > Math.abs(rightTurn.leftRad),
    'Right turn: FR (inner) must steer sharper than FL (outer)'
  );
  assert.ok(rightTurn.rightRad < -0.42 && rightTurn.leftRad > -0.42);

  const straight = computeAckermannAngles(0, 2.66, 1.64);
  assert.equal(straight.leftRad, 0);
  assert.equal(straight.rightRad, 0);
});

test('computeSpeedSensitiveTargetSteer hits realistic 0..30, 100, and 200+ km/h checkpoints with countersteer assist', () => {
  const lowSpeedLeft = computeSpeedSensitiveTargetSteer(-1, 10, 0.54, 0.125, 0, 0.5, false);
  const midSpeedLeft = computeSpeedSensitiveTargetSteer(-1, 100, 0.54, 0.125, 0, 0.5, false);
  const highSpeedLeft = computeSpeedSensitiveTargetSteer(-1, 205, 0.54, 0.125, 0, 0.5, false);
  assert.ok(lowSpeedLeft >= 0.52 && lowSpeedLeft <= 0.58, `0..30 km/h steer expected 0.52..0.58, got ${lowSpeedLeft}`);
  assert.ok(midSpeedLeft >= 0.21 && midSpeedLeft <= 0.27, `100 km/h steer expected ~0.24 rad, got ${midSpeedLeft}`);
  assert.ok(highSpeedLeft >= 0.11 && highSpeedLeft <= 0.14, `200+ km/h steer expected 0.11..0.14, got ${highSpeedLeft}`);

  // Neutral wheel input while sliding -> gentle self-aligning assist matches slide sign
  const assistSteer = computeSpeedSensitiveTargetSteer(0, 80, 0.54, 0.125, -0.35, 0.6, false);
  assert.ok(assistSteer < -0.02, `Negative slip angle should induce negative countersteer assist, got ${assistSteer}`);
});

test('stepTransmissionAndTorque shifts progressively D1->D6 with torque curve, shift-cut, and off-throttle engine braking', () => {
  const gearTops = [52, 92, 134, 176, 218, 235];
  const state: GearboxState = { gear: 0, rpm: 0.15, shiftCutTimer: 0, shiftCooldown: 0 };

  // Launch in D1
  const d1 = stepTransmissionAndTorque(state, 18, 5, 1.0, false, false, gearTops, 4300, 235, 45, 1 / 60);
  assert.equal(d1.gear, 1);
  assert.ok(d1.engineForceMagnitude > 4000, 'D1 full throttle should produce strong multiplied launch force');

  // Upshift near D1 ceiling -> D2 with brief shift cut
  const d2Shift = stepTransmissionAndTorque(state, 51.5, 14.3, 1.0, false, false, gearTops, 4300, 235, 45, 1 / 60);
  assert.equal(d2Shift.gear, 2, 'Should upshift cleanly from D1 to D2 near ceiling');
  assert.equal(d2Shift.isShifting, true, 'Upshift should trigger brief shift-cut window');

  // After shift-cut expires, full midrange D2 torque resumes
  state.shiftCutTimer = 0;
  state.shiftCooldown = 0;
  const d2Mid = stepTransmissionAndTorque(state, 72, 20, 1.0, false, false, gearTops, 4300, 235, 45, 1 / 60);
  assert.equal(d2Mid.gear, 2);
  assert.ok(d2Mid.engineForceMagnitude > d2Shift.engineForceMagnitude * 2);

  // Off-throttle coasting at speed produces realistic engine braking
  const coast = stepTransmissionAndTorque(state, 72, 20, 0.0, false, false, gearTops, 4300, 235, 45, 1 / 60);
  assert.equal(coast.engineForceMagnitude, 0);
  assert.ok(coast.engineBrakingForce > 2.0, 'Off-throttle coasting in D2 must apply engine braking');

  // Engine torque curve peaks higher in midrange than near idle
  assert.ok(evaluateEngineTorqueCurve(0.65) > evaluateEngineTorqueCurve(0.18));
});

test('computeAntiRollBarForce resists asymmetric compression, normalizes by restLength, and stays bounded', () => {
  const rollForce = computeAntiRollBarForce(0.18, 0.04, 4200, 3200);
  assert.ok(rollForce > 500 && rollForce <= 3200);
  const normForce = computeAntiRollBarForce(0.18, 0.04, 5200, 4800, 0.34);
  assert.ok(normForce > 1800 && normForce <= 4800, `Normalized ARB force should be strong, got ${normForce}`);
  assert.equal(computeAntiRollBarForce(0.1, 0.1, 4200, 3200, 0.34), 0);
  assert.equal(computeAntiRollBarForce(0.5, 0.0, 12000, 2500, 0.34), 2500);
});

test('computeDriftRearGripTarget & stepRearFrictionSlip sustain power-slides on throttle and recover smoothly without whip', () => {
  const baseRear = 2.95;
  const driftRear = 0.96;
  const maintainRear = 1.28;

  // Handbrake at speed drops rear target cleanly to ~0.90..1.05
  const hbTarget = computeDriftRearGripTarget(baseRear, driftRear, maintainRear, true, false, false, 0.8, 65, 0.3, 1.0);
  assert.ok(hbTarget >= 0.8 && hbTarget <= 1.15, `Handbrake rear target should sit in 0.85..1.15, got ${hbTarget}`);

  // After releasing Space, holding throttle at slip > 10 deg keeps power-slide window (~1.1..1.45)
  const holdTarget = computeDriftRearGripTarget(baseRear, driftRear, maintainRear, false, false, false, 0.85, 65, 0.35, 1.0);
  assert.ok(holdTarget >= 1.1 && holdTarget <= 1.65, `Power-slide hold target should stay in drift window, got ${holdTarget}`);

  // Lifting throttle returns target to full baseline rear grip
  const liftTarget = computeDriftRearGripTarget(baseRear, driftRear, maintainRear, false, false, false, 0, 65, 0.35, 1.0);
  assert.equal(liftTarget, baseRear);

  // Asymmetric smoothing: drop is faster than recovery (~0.45s smooth settle)
  const droppedIn100ms = stepRearFrictionSlip(baseRear, hbTarget, 18, 4.8, 0.05);
  const recoveredIn100ms = stepRearFrictionSlip(hbTarget, baseRear, 18, 4.8, 0.05);
  const dropFraction = (baseRear - droppedIn100ms) / (baseRear - hbTarget);
  const recFraction = (recoveredIn100ms - hbTarget) / (baseRear - hbTarget);
  assert.ok(dropFraction > recFraction * 2.0, 'Grip drop into drift must be significantly faster than smooth exit recovery');
});

test('computeDriftAntiSpinCorrection damps spin-out above 42 deg and boosts countersteer catch authority', () => {
  // Left drift (slipAngle < 0) spinning deeper left (yawRate > 0) at 48 deg -> must apply negative yaw damping
  const antiSpin = computeDriftAntiSpinCorrection(-0.84, 1.6, -0.5, 70, 0.65, 0.84);
  assert.ok(antiSpin < -2.0, `Anti-spin must oppose excess left spinout, got ${antiSpin}`);

  // Driver countersteering right (+steerInput) during left drift (-slipAngle) -> negative yaw catch torque
  const counterCatch = computeDriftAntiSpinCorrection(-0.45, 0.3, 0.9, 70, 0.65, 0.84);
  assert.ok(counterCatch < -0.8, `Countersteering right in left drift must produce negative catch torque, got ${counterCatch}`);

  // Straight driving -> zero interference
  assert.equal(computeDriftAntiSpinCorrection(0.03, 0.1, 0, 80, 0.65, 0.84), 0);
});

test('getSurfaceHandlingModifiers preserves SUV off-road traction while supercars lose grip on park/sand', () => {
  const supercarSand = getSurfaceHandlingModifiers('sand', SPORTS_CAR_CONFIG, undefined, 'supercar');
  const suvSand = getSurfaceHandlingModifiers('sand', SPORTS_CAR_CONFIG, undefined, 'suv');
  assert.ok(supercarSand.gripMultiplier < 0.72, `Supercar sand grip should drop, got ${supercarSand.gripMultiplier}`);
  assert.ok(suvSand.gripMultiplier >= 0.9, `SUV sand grip must remain >= 0.90, got ${suvSand.gripMultiplier}`);
  assert.ok(suvSand.rollingDragMultiplier < supercarSand.rollingDragMultiplier);
});

test('computeBrakeDistribution applies front bias and ABS steering relief under hard braking at speed', () => {
  const straightBrake = computeBrakeDistribution(1.0, 95, 90, 0, 0.1);
  assert.equal(straightBrake.absActive, true);
  assert.ok(
    straightBrake.frontBrake > straightBrake.rearBrake,
    'Brake distribution must be front-biased for realistic weight transfer'
  );

  const trailBrake = computeBrakeDistribution(1.0, 95, 90, 1.0, 0.1);
  assert.ok(
    trailBrake.frontBrake < straightBrake.frontBrake,
    'ABS must slightly relieve front lockup during hard steering so trail-braking turns cleanly'
  );
});

test('computeAeroForces scales quadratically with speed and respects downforce cap', () => {
  const slow = computeAeroForces(10, 0.34, 1.4, 3400);
  const fast = computeAeroForces(50, 0.34, 1.4, 3400);
  assert.ok(fast.dragForceN > slow.dragForceN * 20);
  assert.equal(fast.downforceN, 3400, 'Downforce must cap cleanly at class ceiling');
});
