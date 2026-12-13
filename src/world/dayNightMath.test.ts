import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_NIGHT_KEYFRAME_HOURS,
  DEFAULT_HOURS_PER_SECOND,
  DEFAULT_START_HOUR,
  IBL_REFRESH_INTERVAL_HOURS,
  TIME_PRESETS,
  createDayNightSample,
  cyclicHourDistance,
  evaluateDayNightSample,
  formatGameClock,
  getNextPreset,
  normalizeHours,
} from './dayNightMath';

test('normalizeHours, cyclicHourDistance, and slow cinematic default pace constants are exact', () => {
  assert.equal(normalizeHours(25.5), 1.5);
  assert.equal(normalizeHours(-1.5), 22.5);
  assert.ok(Math.abs(cyclicHourDistance(23.5, 0.5) - 1.0) < 1e-6);
  assert.ok(Math.abs(cyclicHourDistance(1.0, 23.0) - 2.0) < 1e-6);
  assert.equal(formatGameClock(DEFAULT_START_HOUR), '16:45');
  assert.equal(formatGameClock(19.5), '19:30');
  assert.equal(formatGameClock(20.75), '20:45');

  // 1 game hour = 75 real seconds (24h = 30 min)
  const secondsPerGameHour = 1 / DEFAULT_HOURS_PER_SECOND;
  assert.ok(
    secondsPerGameHour >= 60 && secondsPerGameHour <= 90,
    `Expected slow 60-90s per game hour, got ${secondsPerGameHour}`
  );
  assert.equal(DAY_NIGHT_KEYFRAME_HOURS.length, 9);
  assert.ok(
    IBL_REFRESH_INTERVAL_HOURS >= 0.5 && IBL_REFRESH_INTERVAL_HOURS <= 0.75,
    `IBL refresh cadence should be 0.5..0.75 game hours, got ${IBL_REFRESH_INTERVAL_HOURS}`
  );
});

test('All 9 atmospheric keyframes produce expected dawn, morning, noon, golden hour, sunset, blue hour, and midnight states', () => {
  const sample = createDayNightSample();

  // 08:30 Morning: crisp light-blue sky, streetlamps off, nightFactor = 0
  evaluateDayNightSample(8.5, sample);
  assert.equal(sample.nightFactor, 0);
  assert.equal(sample.streetLightFactor, 0);
  assert.ok(sample.sunElevationDeg > 20 && sample.sunElevationDeg < 40);

  // 13:00 Noon: zero nightFactor, high sun, zero stars
  evaluateDayNightSample(13.0, sample);
  assert.equal(sample.nightFactor, 0);
  assert.equal(sample.isMoonActive, false);
  assert.ok(sample.sunElevationDeg > 50, 'Midday sun should be high');
  assert.equal(sample.starOpacity, 0);

  // 18:30 Golden Hour: low-mid warm amber sun, long shadows
  evaluateDayNightSample(18.5, sample);
  assert.ok(sample.sunElevationDeg > 10 && sample.sunElevationDeg < 22);
  assert.ok(sample.keyLightColor.r > sample.keyLightColor.b);

  // 19:30 Sunset: low crimson-orange sun right over the ocean bay, nightFactor ~0.45
  evaluateDayNightSample(19.5, sample);
  assert.ok(sample.sunElevationDeg > 1 && sample.sunElevationDeg < 8, `Sunset sun should be low, got ${sample.sunElevationDeg}`);
  assert.ok(sample.keyLightColor.r > sample.keyLightColor.b * 1.6, 'Sunset light must be warm crimson-orange');
  assert.ok(sample.nightFactor >= 0.4 && sample.nightFactor <= 0.55, `Sunset nightFactor expected ~0.45, got ${sample.nightFactor}`);

  // 20:45 Blue Hour: sun below horizon, deep cobalt sky, stars emerging, city lights near 95-100%
  evaluateDayNightSample(20.75, sample);
  assert.equal(sample.isMoonActive, true);
  assert.ok(sample.sunElevationDeg < -5, 'Sun must be below horizon during Blue Hour');
  assert.ok(sample.nightFactor >= 0.94, `Blue Hour nightFactor expected >=0.94, got ${sample.nightFactor}`);
  assert.ok(sample.starOpacity >= 0.7 && sample.streetLightFactor >= 0.95);
  assert.ok(sample.fogColor.b > sample.fogColor.r, 'Blue hour atmosphere must have deep cobalt tint');

  // 00:00 Midnight: full nightFactor, moon active with readable elevation, 100% stars
  evaluateDayNightSample(0.0, sample);
  assert.equal(sample.nightFactor, 1.0);
  assert.equal(sample.isMoonActive, true);
  assert.ok(sample.keyLightElevationDeg >= 30, 'Moon must stay high enough for readable shadows');
  assert.ok(sample.keyLightIntensity >= 0.8, 'Moonlight must keep night city readable');
  assert.ok(sample.starOpacity >= 0.95, 'Stars must be 100% visible at midnight');
  assert.ok(sample.keyLightColor.b > sample.keyLightColor.r, 'Moonlight must have cool blue tint');
});

test('Preset cycling visits all 4 reference states cleanly', () => {
  assert.equal(TIME_PRESETS.length, 4);

  const visited = new Set<string>();
  let h = TIME_PRESETS[0].hours;
  for (let i = 0; i < 4; i++) {
    const next = getNextPreset(h);
    visited.add(next.id);
    h = next.hours;
  }
  assert.equal(visited.size, 4);
});

test('Day/Night transition is continuous with zero-pop 0-degree sun-to-moon shadow handoff and staggered dusk lights', () => {
  const prev = createDayNightSample();
  const curr = createDayNightSample();

  // Sample every 5 game minutes across the full 24h cycle and verify smooth continuity
  evaluateDayNightSample(0, prev);
  let sawMoonSwitch = false;
  let maxKeyIntensityAtSwitch = 0;
  let maxFogStep = 0;

  for (let m = 5; m <= 24 * 60; m += 5) {
    evaluateDayNightSample(m / 60, curr);

    if (prev.isMoonActive !== curr.isMoonActive) {
      sawMoonSwitch = true;
      maxKeyIntensityAtSwitch = Math.max(
        maxKeyIntensityAtSwitch,
        Math.min(prev.keyLightIntensity, curr.keyLightIntensity)
      );
    }

    const fogDelta = Math.hypot(
      curr.fogColor.r - prev.fogColor.r,
      curr.fogColor.g - prev.fogColor.g,
      curr.fogColor.b - prev.fogColor.b
    );
    if (fogDelta > maxFogStep) maxFogStep = fogDelta;

    evaluateDayNightSample(m / 60, prev);
  }

  assert.equal(sawMoonSwitch, true, '24h cycle must transition between sun and moon');
  assert.ok(
    maxKeyIntensityAtSwitch < 0.12,
    `Key directional light must fade near 0 across sun<->moon shadow flip (got ${maxKeyIntensityAtSwitch})`
  );
  assert.ok(
    maxFogStep < 0.08,
    `Fog color must transition smoothly without abrupt jumps (max 5-min step = ${maxFogStep})`
  );

  // Verify staggered city lighting at sunset (19:30): headlights ramp ahead of streetlamps; moon visible at 23:00
  evaluateDayNightSample(19.5, curr);
  assert.ok(
    curr.headlightFactor > curr.streetLightFactor,
    'Car headlights should ramp ahead of streetlamps during sunset'
  );

  evaluateDayNightSample(23.0, curr);
  assert.ok(curr.moonOpacity > 0.85, 'Moon disc must be clearly visible at night');
  assert.ok(curr.streetLightFactor > 0.95 && curr.windowGlowFactor > 0.95);
});

test('Solar arc is C1-continuous across all 24 hours including midnight wrap with visible Sun disc', () => {
  const prev = createDayNightSample();
  const curr = createDayNightSample();

  evaluateDayNightSample(0, prev);
  let maxElevStep = 0;
  let maxSunOpacityStep = 0;

  for (let m = 1; m <= 24 * 60; m += 1) {
    evaluateDayNightSample(m / 60, curr);
    const elevStep = Math.abs(curr.sunElevationDeg - prev.sunElevationDeg);
    const opStep = Math.abs(curr.sunOpacity - prev.sunOpacity);
    if (elevStep > maxElevStep) maxElevStep = elevStep;
    if (opStep > maxSunOpacityStep) maxSunOpacityStep = opStep;
    evaluateDayNightSample(m / 60, prev);
  }

  assert.ok(maxElevStep < 0.25, `Solar elevation must glide smoothly every minute (max step ${maxElevStep})`);
  assert.ok(maxSunOpacityStep < 0.08, `Sun disc opacity must fade smoothly across horizon (max step ${maxSunOpacityStep})`);

  // Verify midnight wrap exact continuity (23:59 -> 00:00)
  const beforeMid = evaluateDayNightSample(23.999, createDayNightSample());
  const atMid = evaluateDayNightSample(0, createDayNightSample());
  assert.ok(Math.abs(beforeMid.sunElevationDeg - atMid.sunElevationDeg) < 0.05);

  // Verify East -> South -> West natural arc and visible sun opacity during day vs 0 at night
  const morning = evaluateDayNightSample(8.5, createDayNightSample());
  const noon = evaluateDayNightSample(13.0, createDayNightSample());
  const sunset = evaluateDayNightSample(19.5, createDayNightSample());
  const night = evaluateDayNightSample(23.0, createDayNightSample());

  assert.ok(morning.sunAzimuthDeg > 60 && morning.sunAzimuthDeg < 120, 'Morning sun should be in the East');
  assert.ok(noon.sunOpacity === 1 && noon.sunElevationDeg > 50, 'Midday sun must be bright and high');
  assert.ok(sunset.sunAzimuthDeg > 250 && sunset.sunAzimuthDeg < 310, 'Sunset sun should be in the West');
  assert.ok(sunset.sunOpacity > 0.8, 'Sunset sun disc must be visible above horizon');
  assert.equal(night.sunOpacity, 0, 'Sun disc must be hidden at night');
});
