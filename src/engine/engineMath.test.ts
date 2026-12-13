import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_DELTA_TIME,
  MAX_PITCH_RADIANS,
  MetricsSampler,
  clampDeltaTime,
  clampPitch,
  combineMoveAxes,
  computeFreeFlyVelocity,
  computeJoystickOutput,
  dampValue,
} from './engineMath';

test('clampDeltaTime clamps spikes, negatives, and NaN safely', () => {
  assert.equal(clampDeltaTime(0.016), 0.016);
  assert.equal(clampDeltaTime(0.5), MAX_DELTA_TIME);
  assert.equal(clampDeltaTime(-0.1), 0);
  assert.equal(clampDeltaTime(Number.NaN), 0);
});

test('clampPitch restricts vertical look within +/-85 degrees', () => {
  assert.equal(clampPitch(0.5), 0.5);
  assert.equal(clampPitch(Math.PI), MAX_PITCH_RADIANS);
  assert.equal(clampPitch(-Math.PI), -MAX_PITCH_RADIANS);
  assert.equal(clampPitch(Number.NaN), 0);
});

test('computeJoystickOutput enforces deadzone, forward-up inversion, and circular clamping', () => {
  const maxR = 50;

  // Inside deadzone (3px / 50px = 0.06 < 0.1) -> zero axis
  const dead = computeJoystickOutput(3, 0, maxR, 0.1);
  assert.equal(dead.axisX, 0);
  assert.equal(dead.axisY, 0);

  // Full upward push (screen dy = -50) -> moveY = +1 (forward)
  const up = computeJoystickOutput(0, -50, maxR, 0.1);
  assert.ok(Math.abs(up.axisX) < 1e-6);
  assert.ok(Math.abs(up.axisY - 1) < 1e-6);
  assert.equal(up.knobY, -50);

  // Far diagonal drag (200, 200) -> knob clamped to maxRadius, axis magnitude == 1
  const farDiag = computeJoystickOutput(200, 200, maxR, 0.1);
  assert.ok(Math.abs(Math.hypot(farDiag.knobX, farDiag.knobY) - maxR) < 1e-5);
  assert.ok(Math.abs(Math.hypot(farDiag.axisX, farDiag.axisY) - 1) < 1e-5);

  // Halfway push (dx = 27.5 -> raw 0.55 -> scaled (0.55 - 0.1) / 0.9 = 0.5)
  const half = computeJoystickOutput(27.5, 0, maxR, 0.1);
  assert.ok(Math.abs(half.axisX - 0.5) < 1e-5);
});

test('combineMoveAxes clamps digital + virtual axes into the unit circle', () => {
  const diagKb = combineMoveAxes(1, 1, 0, 0);
  assert.ok(Math.abs(Math.hypot(diagKb.x, diagKb.y) - 1) < 1e-6);

  const partialTouch = combineMoveAxes(0, 0, 0.4, 0.3);
  assert.ok(Math.abs(partialTouch.x - 0.4) < 1e-6);
  assert.ok(Math.abs(partialTouch.y - 0.3) < 1e-6);

  const combined = combineMoveAxes(1, 0, 1, 0);
  assert.ok(Math.abs(combined.x - 1) < 1e-6);
});

test('computeFreeFlyVelocity supports analog speed scaling, diagonal clamping, and boost', () => {
  const baseSpeed = 20;
  const boostMultiplier = 3;

  // Forward at yaw=0, pitch=0 should point along -Z
  const forward = computeFreeFlyVelocity(
    0,
    0,
    { moveX: 0, moveY: 1, vertical: 0, boost: false },
    baseSpeed,
    boostMultiplier
  );
  assert.ok(Math.abs(forward.x) < 1e-6);
  assert.ok(Math.abs(forward.y) < 1e-6);
  assert.ok(Math.abs(forward.z + 20) < 1e-6);

  // Half-stick analog moveY = 0.5 should fly at exactly half speed (10 m/s)
  const halfForward = computeFreeFlyVelocity(
    0,
    0,
    { moveX: 0, moveY: 0.5, vertical: 0, boost: false },
    baseSpeed,
    boostMultiplier
  );
  assert.ok(Math.abs(halfForward.z + 10) < 1e-6);

  // Full diagonal + boost should clamp magnitude to baseSpeed * boostMultiplier (60 m/s)
  const diagonalBoost = computeFreeFlyVelocity(
    0,
    0,
    { moveX: 1, moveY: 1, vertical: 0, boost: true },
    baseSpeed,
    boostMultiplier
  );
  const mag = Math.hypot(diagonalBoost.x, diagonalBoost.y, diagonalBoost.z);
  assert.ok(Math.abs(mag - 60) < 1e-5);
});

test('dampValue approaches target smoothly and handles zero dt', () => {
  assert.equal(dampValue(10, 20, 8, 0), 10);
  const next = dampValue(0, 100, 10, 0.1);
  assert.ok(next > 60 && next < 70);
});

test('MetricsSampler emits at most once per configured interval', () => {
  const sampler = new MetricsSampler(250);
  const pos = { x: 12.34, y: 5.67, z: -8.91 };

  for (let i = 0; i < 14; i++) {
    const res = sampler.sample(16.67, 12, 4200, pos, 18.2);
    assert.equal(res, null);
  }

  const emitted = sampler.sample(16.67, 12, 4200, pos, 18.2);
  assert.ok(emitted !== null);
  assert.equal(emitted.fps, 60);
  assert.equal(emitted.drawCalls, 12);
  assert.equal(emitted.triangles, 4200);
  assert.deepEqual(emitted.cameraPosition, { x: 12.3, y: 5.7, z: -8.9 });
});
