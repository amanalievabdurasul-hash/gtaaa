import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ShadowSnapOutput,
  computeSunDirection,
  snapShadowCameraToTexelGrid,
} from './environmentMath';

test('computeSunDirection produces a unit vector matching elevation and azimuth angles', () => {
  const dir = { x: 0, y: 0, z: 0 };
  computeSunDirection(30, 135, dir);

  const len = Math.hypot(dir.x, dir.y, dir.z);
  assert.ok(Math.abs(len - 1) < 1e-6, `Expected unit vector, got length ${len}`);
  // sin(30°) = 0.5
  assert.ok(Math.abs(dir.y - 0.5) < 1e-6, `Expected y=0.5 at 30° elevation, got ${dir.y}`);
  // At azimuth 135°, x > 0 and z < 0 with |x| == |z|
  assert.ok(dir.x > 0 && dir.z < 0);
  assert.ok(Math.abs(Math.abs(dir.x) - Math.abs(dir.z)) < 1e-6);
});

test('snapShadowCameraToTexelGrid eliminates sub-texel shimmer and steps cleanly by whole texels', () => {
  const sun = { x: 0, y: 0, z: 0 };
  computeSunDirection(30, 135, sun);

  const shadowExtent = 130;
  const shadowMapSize = 2048;
  const expectedTexel = (shadowExtent * 2) / shadowMapSize; // ~0.126953m
  const sunDistance = 260;

  const a: ShadowSnapOutput = {
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    lightX: 0,
    lightY: 0,
    lightZ: 0,
    texelSize: 0,
  };
  const b: ShadowSnapOutput = { ...a };

  // Two camera positions differing by less than 0.2 texels must snap to the EXACT same texel!
  snapShadowCameraToTexelGrid(
    {
      focusX: 40.0,
      focusY: 0,
      focusZ: -25.0,
      sunDirX: sun.x,
      sunDirY: sun.y,
      sunDirZ: sun.z,
      shadowExtent,
      shadowMapSize,
      sunDistance,
    },
    a
  );
  snapShadowCameraToTexelGrid(
    {
      focusX: 40.0 + expectedTexel * 0.12,
      focusY: 0,
      focusZ: -25.0 - expectedTexel * 0.1,
      sunDirX: sun.x,
      sunDirY: sun.y,
      sunDirZ: sun.z,
      shadowExtent,
      shadowMapSize,
      sunDistance,
    },
    b
  );

  assert.ok(Math.abs(a.texelSize - expectedTexel) < 1e-6);
  assert.ok(Math.abs(a.targetX - b.targetX) < 1e-6);
  assert.ok(Math.abs(a.targetY - b.targetY) < 1e-6);
  assert.ok(Math.abs(a.targetZ - b.targetZ) < 1e-6);

  // Light vector from target to light must strictly equal sunDirection * sunDistance
  const lx = a.lightX - a.targetX;
  const ly = a.lightY - a.targetY;
  const lz = a.lightZ - a.targetZ;
  assert.ok(Math.abs(lx - sun.x * sunDistance) < 1e-5);
  assert.ok(Math.abs(ly - sun.y * sunDistance) < 1e-5);
  assert.ok(Math.abs(lz - sun.z * sunDistance) < 1e-5);

  // Large camera movement (100m away) must follow focus within <= 1 texel error
  snapShadowCameraToTexelGrid(
    {
      focusX: 140.0,
      focusY: 0,
      focusZ: 75.0,
      sunDirX: sun.x,
      sunDirY: sun.y,
      sunDirZ: sun.z,
      shadowExtent,
      shadowMapSize,
      sunDistance,
    },
    b
  );
  const drift = Math.hypot(b.targetX - 140.0, b.targetY - 0, b.targetZ - 75.0);
  assert.ok(
    drift <= expectedTexel * Math.SQRT2,
    `Snapped target drifted ${drift}m from focus (max allowed ${(expectedTexel * Math.SQRT2).toFixed(4)}m)`
  );
});
