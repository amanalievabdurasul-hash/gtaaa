import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HorizonMountains,
  computeLandArcMask,
  generateHorizonRingProfile,
  sampleCoastalRidgeNoise,
} from './HorizonMountains';

test('computeLandArcMask keeps South (+Z) Pacific ocean horizon 100% open while framing W/N/E land', () => {
  // Due South (+Z) is angle = +PI/2 (sin = +1)
  assert.equal(computeLandArcMask(Math.PI * 0.5), 0);
  assert.equal(computeLandArcMask(Math.PI * 0.4), 0);
  assert.equal(computeLandArcMask(Math.PI * 0.6), 0);

  // Due North (-Z) is angle = -PI/2 (sin = -1) -> full coastal range
  assert.equal(computeLandArcMask(-Math.PI * 0.5), 1);
  // Northwest & Northeast -> full coastal range
  assert.equal(computeLandArcMask(-Math.PI * 0.25), 1);
  assert.equal(computeLandArcMask(-Math.PI * 0.75), 1);

  // East (0) and West (PI) -> strong coastal headlands (> 0.85)
  assert.ok(computeLandArcMask(0) > 0.85);
  assert.ok(computeLandArcMask(Math.PI) > 0.85);
});

test('sampleCoastalRidgeNoise is periodic across 0..2*PI seam and bounded in (0, 1]', () => {
  const n0 = sampleCoastalRidgeNoise(0, 2.5);
  const n2pi = sampleCoastalRidgeNoise(Math.PI * 2, 2.5);
  assert.ok(Math.abs(n0 - n2pi) < 1e-6);

  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const v = sampleCoastalRidgeNoise(a, 5.3);
    assert.ok(Number.isFinite(v) && v >= 0.04 && v <= 1.0);
  }
});

test('generateHorizonRingProfile produces tall northern peaks and submerged southern ocean arc', () => {
  const profile = generateHorizonRingProfile({
    name: 'test_peaks',
    innerRadius: 1180,
    outerRadius: 1680,
    maxHeight: 220,
    baseY: -10,
    segments: 120,
    seedOffset: 5.3,
    hazeWeight: 0.6,
    lowColor: [0.2, 0.25, 0.3],
    highColor: [0.5, 0.52, 0.55],
  });

  // Due South sample (index 30 out of 120 -> PI/2) must sit strictly below sea level
  const south = profile[30];
  assert.ok(south.ridgeHeight < -2, `Expected south ocean opening < -2m, got ${south.ridgeHeight}`);

  // Due North sample (index 90 out of 120 -> 3*PI/2 = -PI/2) must rise tall behind downtown
  const north = profile[90];
  assert.ok(north.ridgeHeight > 45, `Expected tall northern peaks > 45m, got ${north.ridgeHeight}`);
});

test('HorizonMountains builds valid single-draw-call merged geometry and disposes cleanly', () => {
  const hm = new HorizonMountains();
  const posAttr = hm.mesh.geometry.getAttribute('position');
  const idx = hm.mesh.geometry.getIndex();
  assert.ok(posAttr && posAttr.count > 400);
  assert.ok(idx && idx.count > 1000);
  for (let i = 0; i < posAttr.count; i++) {
    assert.ok(Number.isFinite(posAttr.getX(i)));
    assert.ok(Number.isFinite(posAttr.getY(i)));
    assert.ok(Number.isFinite(posAttr.getZ(i)));
  }
  hm.setVisible(false);
  assert.equal(hm.mesh.visible, false);
  hm.dispose();
});
