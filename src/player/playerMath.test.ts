import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PLAYER_RADIUS,
  PLAYER_SWIM_CHEST_OFFSET,
  type CircleVsOBBResult,
  type PlayerMoveVector,
  computeCameraRelativeMove,
  computePlayerSpawnBesideCar,
  computeSwimBuoyancyStep,
  computeWadingSpeedFactor,
  resolveCircleVsOBB,
} from './playerMath';

test('resolveCircleVsOBB pushes circle out cleanly from rotated vehicle OBB and ignores clear points', () => {
  const out: CircleVsOBBResult = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
  };

  // Vehicle centered at (10, 20), yaw = 0, halfWidth = 1.0, halfLength = 2.3
  resolveCircleVsOBB(10 + 1.15, 20, PLAYER_RADIUS, 10, 20, 0, 1.0, 2.3, out);
  assert.equal(out.collided, true);
  assert.ok(out.pushX > 0.15, `Expected outward +X push, got ${out.pushX}`);
  assert.ok(Math.abs(out.pushZ) < 1e-5);

  // Far away circle should not collide
  resolveCircleVsOBB(15, 20, PLAYER_RADIUS, 10, 20, 0, 1.0, 2.3, out);
  assert.equal(out.collided, false);

  // Rotated 90 degrees (yaw = PI/2): local +Z points along +X, local +X points along -Z
  // Front bumper is at x = 10 + 2.3 = 12.3
  resolveCircleVsOBB(12.45, 20, PLAYER_RADIUS, 10, 20, Math.PI / 2, 1.0, 2.3, out);
  assert.equal(out.collided, true);
  assert.ok(out.pushX > 0.1, `Expected push along +X on rotated front bumper, got ${out.pushX}`);
});

test('computeCameraRelativeMove maps screen-forward and screen-right consistently for Y-up world', () => {
  const out: PlayerMoveVector = { x: 0, z: 0, magnitude: 0 };

  // Camera looking toward +Z (yaw = 0)
  computeCameraRelativeMove(0, 1, 0, out);
  assert.ok(Math.abs(out.x) < 1e-6);
  assert.ok(Math.abs(out.z - 1) < 1e-6);

  // Pressing D (right = +1) while looking +Z moves along -X in Three.js right-handed Y-up space
  computeCameraRelativeMove(1, 0, 0, out);
  assert.ok(Math.abs(out.x + 1) < 1e-6);
  assert.ok(Math.abs(out.z) < 1e-6);

  // Diagonal input clamps magnitude to 1
  computeCameraRelativeMove(1, 1, Math.PI / 4, out);
  assert.ok(Math.abs(out.magnitude - 1) < 1e-6);
  assert.ok(Math.abs(Math.hypot(out.x, out.z) - 1) < 1e-6);
});

test('computePlayerSpawnBesideCar places player outside vehicle chassis facing the car', () => {
  const spawn = computePlayerSpawnBesideCar(10, 0, 20, -Math.PI / 2, 2.65);
  const dist = Math.hypot(spawn.x - 10, spawn.z - 20);
  assert.ok(dist > 2.4 && dist < 3.0, `Expected spawn ~2.65m from car, got ${dist}`);
  assert.equal(spawn.y, 0);
});

test('computeWadingSpeedFactor slows player smoothly with water depth and computeSwimBuoyancyStep floats chest to wave surface', () => {
  assert.equal(computeWadingSpeedFactor(0.0), 1.0);
  const kneeFactor = computeWadingSpeedFactor(0.5);
  const waistFactor = computeWadingSpeedFactor(1.0);
  assert.ok(kneeFactor < 1.0 && kneeFactor > waistFactor, `Expected smooth wading slowdown: ${kneeFactor} -> ${waistFactor}`);
  assert.ok(waistFactor >= 0.48 && waistFactor <= 0.68, `Unexpected waist wading factor: ${waistFactor}`);

  // Simulate diving 1.5m under surface and floating smoothly up to chest-level target
  const state = { y: -0.45 - PLAYER_SWIM_CHEST_OFFSET - 1.4, vy: -2.0 };
  const surfaceY = -0.45;
  const seabedY = -7.5;
  for (let i = 0; i < 180; i++) {
    computeSwimBuoyancyStep(state.y, state.vy, surfaceY, seabedY, 1 / 60, state);
  }
  const targetY = surfaceY - PLAYER_SWIM_CHEST_OFFSET;
  assert.ok(
    Math.abs(state.y - targetY) < 0.08,
    `Expected buoyant swimmer to settle near ${targetY}, got ${state.y}`
  );
});
