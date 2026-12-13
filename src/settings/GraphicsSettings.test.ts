import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GRAPHICS_STORAGE_KEY,
  applyManualGraphicsPatch,
  buildPresetGraphicsSettings,
  clampCameraSensitivity,
  fogDistanceToExp2Density,
  formatGraphicsSummaryLabel,
  loadStoredGraphicsSettings,
  recommendGraphicsPreset,
  saveStoredGraphicsSettings,
  type DeviceHardwareProbe,
} from './GraphicsSettings';

test('recommendGraphicsPreset classifies budget mobile, standard laptop, and high-end desktop', () => {
  const budgetPhone: DeviceHardwareProbe = {
    isMobile: true,
    hardwareConcurrency: 4,
    deviceMemoryGb: 3,
    maxTextureSize: 4096,
    isSoftwareGl: false,
  };
  assert.equal(recommendGraphicsPreset(budgetPhone), 'low');

  const modernPhone: DeviceHardwareProbe = {
    isMobile: true,
    hardwareConcurrency: 8,
    deviceMemoryGb: 6,
    maxTextureSize: 8192,
    isSoftwareGl: false,
  };
  assert.equal(recommendGraphicsPreset(modernPhone), 'medium');

  const standardLaptop: DeviceHardwareProbe = {
    isMobile: false,
    hardwareConcurrency: 6,
    deviceMemoryGb: 8,
    maxTextureSize: 16384,
    isSoftwareGl: false,
  };
  assert.equal(recommendGraphicsPreset(standardLaptop), 'medium');

  const highDesktop: DeviceHardwareProbe = {
    isMobile: false,
    hardwareConcurrency: 12,
    deviceMemoryGb: 16,
    maxTextureSize: 16384,
    isSoftwareGl: false,
  };
  assert.equal(recommendGraphicsPreset(highDesktop), 'high');
});

test('applyManualGraphicsPatch scales city densities and marks custom override cleanly', () => {
  const base = buildPresetGraphicsSettings('medium', false, { isAutoPreset: true });
  assert.equal(base.trafficDensity, 16);
  assert.equal(base.pedestrianDensity, 42);
  assert.equal(formatGraphicsSummaryLabel(base), 'Medium (Авто)');

  const patched = applyManualGraphicsPatch(
    base,
    { bloomEnabled: false, cityDensity: 'low', cameraSensitivity: 1.65 },
    false
  );
  assert.equal(patched.bloomEnabled, false);
  assert.equal(patched.trafficDensity, 8);
  assert.equal(patched.pedestrianDensity, 18);
  assert.equal(patched.parkedDensity, 4);
  assert.equal(patched.cameraSensitivity, 1.65);
  assert.equal(patched.isCustomOverride, true);
  assert.equal(formatGraphicsSummaryLabel(patched), 'Medium (Свои)');
});

test('localStorage persistence round-trips settings and recovers from malformed JSON', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  const probe: DeviceHardwareProbe = {
    isMobile: false,
    hardwareConcurrency: 8,
    deviceMemoryGb: 16,
    maxTextureSize: 16384,
    isSoftwareGl: false,
  };

  // Fresh install defaults to recommended 'high'
  const fresh = loadStoredGraphicsSettings(probe, mockStorage);
  assert.equal(fresh.preset, 'high');
  assert.equal(fresh.isAutoPreset, true);

  // Save custom Low with Bloom ON + sensitivity 1.4
  const custom = applyManualGraphicsPatch(
    buildPresetGraphicsSettings('low', false),
    { bloomEnabled: true, cameraSensitivity: 1.4, showFps: false },
    false
  );
  saveStoredGraphicsSettings(custom, mockStorage);

  const reloaded = loadStoredGraphicsSettings(probe, mockStorage);
  assert.equal(reloaded.preset, 'low');
  assert.equal(reloaded.bloomEnabled, true);
  assert.equal(reloaded.shadowQuality, 'off');
  assert.equal(reloaded.cameraSensitivity, 1.4);
  assert.equal(reloaded.showFps, false);

  // Corrupted storage falls back cleanly without throwing
  store.set(GRAPHICS_STORAGE_KEY, '{not-valid-json');
  const recovered = loadStoredGraphicsSettings(probe, mockStorage);
  assert.equal(recovered.preset, 'high');
});

test('fogDistanceToExp2Density and clampCameraSensitivity stay within safe numeric bounds', () => {
  assert.ok(fogDistanceToExp2Density(420) > fogDistanceToExp2Density(680));
  assert.ok(fogDistanceToExp2Density(680) > fogDistanceToExp2Density(980));
  assert.equal(clampCameraSensitivity(0.1), 0.5);
  assert.equal(clampCameraSensitivity(9.0), 2.0);
  assert.equal(clampCameraSensitivity(Number.NaN), 1.0);
});
