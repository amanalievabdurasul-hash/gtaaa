import assert from 'node:assert/strict';
import test from 'node:test';
import { CityIncidentBus } from '../gameplay/CityIncidentBus';
import { AudioEngine } from './AudioEngine';
import { AudioManager, type AudioManagerFrameInput } from './AudioManager';
import {
  AUDIO_STORAGE_KEY,
  type AmbientAudioTargets,
  type Spatial2DResult,
  VEHICLE_AUDIO_PROFILES,
  type VehicleEngineSynthTargets,
  type VehicleTireAudioTargets,
  computeAmbientTargets,
  computeSpatial2D,
  computeVehicleEngineTargets,
  computeVehicleTireTargets,
  createWarmSaturationCurve,
  detectPhaseStepCrossing,
  loadStoredAudioSettings,
  resolveVehicleEngineProfile,
  saveStoredAudioSettings,
} from './audioMath';

test('resolveVehicleEngineProfile maps supercars, sedans, and heavy vehicles cleanly', () => {
  assert.equal(resolveVehicleEngineProfile('sports', 'ferrari_458').id, 'supercar');
  assert.equal(resolveVehicleEngineProfile('muscle', 'v8_coupe').id, 'supercar');
  assert.equal(resolveVehicleEngineProfile('sedan', 'city_sedan').id, 'sedan');
  assert.equal(resolveVehicleEngineProfile('suv', 'urban_suv').id, 'heavy');
  assert.equal(resolveVehicleEngineProfile('van', 'delivery_van').id, 'heavy');
  assert.equal(resolveVehicleEngineProfile('truck', 'cargo_truck').id, 'heavy');
});

test('createWarmSaturationCurve returns monotonic soft-clipped Float32Array in [-1, 1]', () => {
  const curve = createWarmSaturationCurve(1.65, 257);
  assert.equal(curve.length, 257);
  assert.ok(Math.abs(curve[0] + 1) < 1e-4, 'left endpoint should reach -1');
  assert.ok(Math.abs(curve[128]) < 1e-4, 'midpoint should cross 0');
  assert.ok(Math.abs(curve[256] - 1) < 1e-4, 'right endpoint should reach +1');
  for (let i = 1; i < curve.length; i++) {
    assert.ok(curve[i] >= curve[i - 1], 'curve must remain monotonically increasing');
  }
});

test('computeSpatial2D attenuates smoothly with distance and pans left/right accurately', () => {
  const out: Spatial2DResult = { gain: 0, pan: 0 };

  // Directly to listener right (+X) at 10m within 50m maxDist
  computeSpatial2D(10, 0, 0, 0, 1, 0, 50, out);
  assert.ok(out.gain > 0.6 && out.gain < 0.85);
  assert.ok(out.pan > 0.75 && out.pan <= 0.85);

  // Directly to listener left (-X) at 20m
  computeSpatial2D(-20, 0, 0, 0, 1, 0, 50, out);
  assert.ok(out.pan < -0.75 && out.pan >= -0.85);

  // Beyond maxDist -> completely silent
  computeSpatial2D(60, 0, 0, 0, 1, 0, 50, out);
  assert.equal(out.gain, 0);
  assert.equal(out.pan, 0);

  // Very close source (< 1m) pulls stereo gently toward center
  computeSpatial2D(0.8, 0, 0, 0, 1, 0, 50, out);
  assert.ok(Math.abs(out.pan) < 0.25);
});

test('computeVehicleEngineTargets scales RPM pitch, filter cutoff, turbo whistle, and speed wind', () => {
  const out: VehicleEngineSynthTargets = {
    mainHz: 0,
    subHz: 0,
    harmHz: 0,
    harmGain: 0,
    subGain: 0,
    exhaustFreqHz: 0,
    exhaustGain: 0,
    filterCutoffHz: 0,
    turboHz: 0,
    turboGain: 0,
    masterGain: 0,
    windGain: 0,
    windFreqHz: 0,
  };

  // Engine off -> silent
  computeVehicleEngineTargets(0.5, 50, 0.5, false, false, VEHICLE_AUDIO_PROFILES.supercar, out);
  assert.equal(out.masterGain, 0);
  assert.equal(out.windGain, 0);

  // Supercar at idle vs redline
  computeVehicleEngineTargets(0.12, 0, 0, false, true, VEHICLE_AUDIO_PROFILES.supercar, out);
  const idleHz = out.mainHz;
  const idleCutoff = out.filterCutoffHz;
  assert.equal(out.turboGain, 0);

  computeVehicleEngineTargets(0.95, 190, 1.0, false, true, VEHICLE_AUDIO_PROFILES.supercar, out);
  assert.ok(out.mainHz > idleHz * 2.5, 'redline pitch should climb dramatically');
  assert.ok(out.filterCutoffHz > idleCutoff * 3.0, 'filter cutoff should open under full load');
  assert.ok(out.turboGain > 0.01, 'supercar should engage subtle intake/turbo whistle above 68% RPM');
  assert.ok(out.windGain > 0.03, 'high-speed aerodynamic wind should emerge above 65 km/h');

  // Heavy profile stays deeper and has no turbo whistle
  computeVehicleEngineTargets(0.95, 95, 1.0, false, true, VEHICLE_AUDIO_PROFILES.heavy, out);
  assert.equal(out.turboGain, 0);
  assert.ok(out.mainHz < 120);
});

test('computeVehicleTireTargets differentiates asphalt screech, loose sand/park gravel, and shallow water spray', () => {
  const out: VehicleTireAudioTargets = {
    asphaltScreechGain: 0,
    asphaltLowHz: 0,
    asphaltHighHz: 0,
    asphaltToneHz: 0,
    asphaltToneGain: 0,
    gravelGain: 0,
    gravelHz: 0,
    waterSprayGain: 0,
    waterSprayHz: 0,
  };

  // Asphalt drift
  computeVehicleTireTargets(0.85, 0.45, true, false, 78, 'road', false, true, out);
  assert.ok(out.asphaltScreechGain > 0.1);
  assert.ok(out.asphaltToneGain > 0);
  assert.equal(out.gravelGain, 0);
  assert.equal(out.waterSprayGain, 0);

  // Beach sand slide -> gravel rustle only (no asphalt screech)
  computeVehicleTireTargets(0.7, 0.35, true, false, 45, 'sand', false, true, out);
  assert.equal(out.asphaltScreechGain, 0);
  assert.ok(out.gravelGain > 0.08);
  assert.equal(out.waterSprayGain, 0);

  // Shallow water splash spray
  computeVehicleTireTargets(0.5, 0.1, false, false, 40, 'sand', true, true, out);
  assert.equal(out.asphaltScreechGain, 0);
  assert.equal(out.gravelGain, 0);
  assert.ok(out.waterSprayGain > 0.05);
});

test('computeAmbientTargets modulates city bed, Pacific surf by shoreline proximity, altitude wind, and underwater low-pass', () => {
  const out: AmbientAudioTargets = {
    cityBedGain: 0,
    cityBedFilterHz: 0,
    oceanSurfGain: 0,
    altitudeWindGain: 0,
    altitudeWindHz: 0,
    worldLowpassHz: 20000,
    worldLowpassQ: 0.7,
    underwaterRumbleGain: 0,
  };

  // Downtown daytime far inland (waterLineZ = 240, camZ = -40 -> 280m inland)
  computeAmbientTargets(0, 3, -40, 240, 0, true, false, false, out);
  const downtownDayCity = out.cityBedGain;
  assert.ok(downtownDayCity > 0.03);
  assert.equal(out.oceanSurfGain, 0);
  assert.equal(out.altitudeWindGain, 0);
  assert.equal(out.worldLowpassHz, 20000);

  // Park at night -> significantly quieter city hum
  computeAmbientTargets(0, 3, -40, 240, 1, false, true, false, out);
  assert.ok(out.cityBedGain < downtownDayCity * 0.25);

  // On the beach promenade right by the surf (camZ = 236, waterLineZ = 240)
  computeAmbientTargets(10, 2.5, 236, 240, 0.2, false, false, false, out);
  assert.ok(out.oceanSurfGain > 0.11);

  // Skyscraper roof / FreeCam altitude > 25m -> wind rises
  computeAmbientTargets(0, 85, 0, 240, 0, true, false, false, out);
  assert.ok(out.altitudeWindGain > 0.025);

  // Underwater -> 395 Hz muffled world filter + brown noise submarine rumble, dry layers muted
  computeAmbientTargets(0, -1.5, 260, 240, 0, false, false, true, out);
  assert.equal(out.worldLowpassHz, 395);
  assert.ok(out.worldLowpassQ > 1.5);
  assert.ok(out.underwaterRumbleGain > 0.08);
  assert.equal(out.oceanSurfGain, 0);
  assert.equal(out.cityBedGain, 0);
});

test('detectPhaseStepCrossing fires strictly once per PI radian footstep crossing', () => {
  assert.equal(detectPhaseStepCrossing(0.1, 2.9, Math.PI), false);
  assert.equal(detectPhaseStepCrossing(2.9, 3.2, Math.PI), true);
  assert.equal(detectPhaseStepCrossing(3.2, 6.2, Math.PI), false);
  assert.equal(detectPhaseStepCrossing(6.2, 6.35, Math.PI), true);
  assert.equal(detectPhaseStepCrossing(4.0, 3.5, Math.PI), false);
});

test('localStorage helpers roundtrip muted & masterVolume under gta_sandbox_audio_v1', () => {
  const mem = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };

  assert.deepEqual(loadStoredAudioSettings(mockStorage), {
    muted: false,
    masterVolume: 0.75,
    engineVolume: 1,
    sfxVolume: 1,
    ambientVolume: 1,
  });
  saveStoredAudioSettings({ muted: true, masterVolume: 0.42 }, mockStorage);
  assert.ok(mem.has(AUDIO_STORAGE_KEY));
  assert.deepEqual(loadStoredAudioSettings(mockStorage), {
    muted: true,
    masterVolume: 0.42,
    engineVolume: 1,
    sfxVolume: 1,
    ambientVolume: 1,
  });

  // Corrupted JSON falls back cleanly
  mem.set(AUDIO_STORAGE_KEY, '{broken');
  assert.deepEqual(loadStoredAudioSettings(mockStorage), {
    muted: false,
    masterVolume: 0.75,
    engineVolume: 1,
    sfxVolume: 1,
    ambientVolume: 1,
  });
});

test('AudioEngine enforces mobile vs desktop polyphony cap cleanly in headless Node', () => {
  const desktop = new AudioEngine({ isMobile: false });
  const mobile = new AudioEngine({ isMobile: true });
  assert.equal(desktop.maxOneShotVoices, 12);
  assert.equal(mobile.maxOneShotVoices, 7);
  assert.equal(desktop.isUnlocked(), false);
  desktop.dispose();
  mobile.dispose();
});

test('AudioManager runs headless smoke lifecycle with CityIncidentBus, interactions, and Step 28 siren hook without throwing', () => {
  const bus = new CityIncidentBus();
  let stateChanges = 0;
  const manager = new AudioManager(bus, {
    isMobile: false,
    onStateChange: () => {
      stateChanges++;
    },
  });

  assert.equal(manager.isMuted(), false);
  assert.equal(manager.toggleMuted(), true);
  assert.equal(manager.setMasterVolume(0.6), 0.6);
  // Setting volume > 0 auto-unmutes
  assert.equal(manager.isMuted(), false);
  assert.ok(stateChanges >= 2);

  const frame: AudioManagerFrameInput = {
    dt: 0.016,
    listenerX: 0,
    listenerY: 2.4,
    listenerZ: 10,
    camRightX: 1,
    camRightZ: 0,
    waterLineZ: 240,
    nightFactor: 0.1,
    inDowntown: true,
    inPark: false,
    isUnderwater: false,
    isDriving: false,
    isOnFoot: true,
    interactionState: 'ON_FOOT',
    enterSubPhase: 'approach',
    exitSubPhase: 'open_door',
    playerX: 0,
    playerZ: 10,
    playerSpeedMs: 4.5,
    playerVelocityY: 0,
    playerGrounded: true,
    playerSprinting: true,
    playerSwimming: false,
    playerBailingOut: false,
    playerStridePhase: 0,
    playerSwimPhase: 0,
    playerSurface: 'sidewalk',
    vehicleX: 3,
    vehicleZ: 10,
    vehicleEngineRunning: true,
    vehicleClass: 'sports',
    vehicleId: 'ferrari_458',
    speedKmh: 0,
    rpm01: 0.15,
    throttle: 0,
    gearLabel: 'N',
    isReversing: false,
    isDrifting: false,
    isBurnout: false,
    slipIntensity: 0,
    slipAngleRad: 0,
    vehicleSurface: 'road',
    vehicleInShallowWater: false,
    vehicleHornActive: false,
  };

  // Walk steps, enter vehicle, drive, trigger incidents, activate police siren hook
  for (let i = 0; i < 6; i++) {
    frame.playerStridePhase += 1.2;
    manager.update(frame);
  }
  frame.interactionState = 'ENTERING';
  frame.enterSubPhase = 'open_door';
  manager.update(frame);
  frame.enterSubPhase = 'close_door';
  manager.update(frame);
  frame.interactionState = 'DRIVING';
  frame.isDriving = true;
  frame.isOnFoot = false;
  frame.speedKmh = 135;
  frame.rpm01 = 0.88;
  frame.throttle = 1;
  frame.gearLabel = 'D3';
  frame.vehicleHornActive = true;
  manager.update(frame);

  bus.emitVehicleCrash(5, 0.8, 12, 0.85, 16, true, 'car_a', 'car_b');
  bus.emitPropDestroyed(6, 0.5, 15, 'streetlight', 45, true);
  bus.emitHydrantBurst(7, 0.5, 16, 12);
  bus.emitTrafficHorn(12, 1.0, 20, 'angry');
  bus.emitPedestrianDodge(1, 4, 1.0, 14, 0.7);
  bus.emitPedestrianHit(2, 4, 1.0, 14, 11, true, true);
  manager.playWaterSplash(0, 240, 0.8, 1.2);
  manager.playEngineFlood(0, 245);
  manager.playUiClick();
  manager.playRepairSound();
  manager.setPoliceSirenState(true, 0.8, 25, 15);
  manager.setPoliceSirenState(false, 0, 25, 15);

  manager.dispose();
  bus.dispose();
});
