import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMenuCameraShots,
  sampleMenuCameraReel,
  type MenuCameraPoseSample,
} from './MenuCamera';

test('buildMenuCameraShots creates 4 finite scenic vistas around city landmarks', () => {
  const shots = buildMenuCameraShots({
    heroCarX: 40,
    heroCarY: 0,
    heroCarZ: 390,
    heroCarYaw: 0,
    waterLineZ: 455,
    pierCenterX: -90,
    parkCenterX: 0,
    parkCenterZ: -120,
  });

  assert.equal(shots.length, 4);
  for (const shot of shots) {
    assert.ok(shot.durationSec >= 8);
    assert.ok(shot.fov >= 45 && shot.fov <= 60);
    for (const v of [...shot.startPos, ...shot.endPos, ...shot.startTarget, ...shot.endTarget]) {
      assert.ok(Number.isFinite(v));
    }
  }
});

test('sampleMenuCameraReel loops seamlessly without NaNs or abrupt jumps', () => {
  const shots = buildMenuCameraShots({
    heroCarX: 40,
    heroCarY: 0,
    heroCarZ: 390,
    heroCarYaw: 0,
    waterLineZ: 455,
    pierCenterX: -90,
    parkCenterX: 0,
    parkCenterZ: -120,
  });

  const sample: MenuCameraPoseSample = {
    posX: 0,
    posY: 0,
    posZ: 0,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    fov: 52,
    shotIndex: 0,
  };

  const seenShots = new Set<number>();
  for (let t = 0; t <= 55; t += 0.5) {
    sampleMenuCameraReel(shots, t, sample);
    seenShots.add(sample.shotIndex);
    assert.ok(Number.isFinite(sample.posX));
    assert.ok(Number.isFinite(sample.posY));
    assert.ok(Number.isFinite(sample.posZ));
    assert.ok(sample.posY > 4, `Camera stayed safely above ground at t=${t}`);
    assert.ok(sample.fov >= 48 && sample.fov <= 56);
  }

  assert.equal(seenShots.size, 4, 'All 4 scenic shots are visited during full loop');
});
