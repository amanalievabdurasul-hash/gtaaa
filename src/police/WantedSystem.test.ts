import assert from 'node:assert/strict';
import test from 'node:test';
import { AudioEngine } from '../audio/AudioEngine';
import { PoliceAudio } from '../audio/PoliceAudio';
import { CityIncidentBus } from '../gameplay/CityIncidentBus';
import {
  WANTED_ARREST_DURATION_SEC,
  WANTED_BUSTED_SCREEN_SEC,
  WANTED_EVASION_DURATION_SEC,
  WANTED_NO_LOS_TO_EVADING_SEC,
  WANTED_PASSIVE_DECAY_DELAY_SEC,
  WANTED_STAR_UPGRADE_COOLDOWN_SEC,
  WantedSystem,
  type PoliceObserverUnit,
} from './WantedSystem';

const ALWAYS_CLEAR_LOS = () => true;
const ALWAYS_BLOCKED_LOS = () => false;

test('WantedSystem starts clean at 0★ and decays sub-threshold heat passively after 10s', () => {
  const bus = new CityIncidentBus();
  const ws = new WantedSystem(bus);

  assert.equal(ws.getWantedLevel(), 0);
  assert.equal(ws.getPhase(), 'NONE');

  // One light prop knock adds sub-threshold heat (< 30) -> stays 0★
  bus.emitPropDestroyed(10, 0, 10, 'streetlight', 120, true);
  assert.equal(ws.getWantedLevel(), 0);
  assert.ok(ws.getHeat() > 0 && ws.getHeat() < 30);

  // Advance 9s: still hasn't started decaying
  const heatBefore = ws.getHeat();
  for (let i = 0; i < 90; i++) {
    ws.update(0.1, 0, 0, 0, 0, [], ALWAYS_CLEAR_LOS);
  }
  assert.equal(ws.getHeat(), heatBefore);

  // Advance past 10s delay + 4s decay -> decays down to 0
  for (let i = 0; i < Math.ceil((WANTED_PASSIVE_DECAY_DELAY_SEC + 5) * 10); i++) {
    ws.update(0.1, 0, 0, 0, 0, [], ALWAYS_CLEAR_LOS);
  }
  assert.equal(ws.getHeat(), 0);
  ws.dispose();
});

test('WantedSystem enforces 2.5s anti-burst star cooldown and escalates 1★ -> 2★ -> 3★ cleanly', () => {
  const bus = new CityIncidentBus();
  const transitions: Array<[number, number]> = [];
  const ws = new WantedSystem(bus, {
    onWantedLevelChanged: (next, prev) => transitions.push([prev, next]),
  });

  // Burst of 3 pedestrian hits in the same frame must NOT jump straight to 3★
  bus.emitPedestrianHit(1, 0, 0, 0, 14, true, true);
  bus.emitPedestrianHit(2, 1, 0, 1, 14, true, true);
  bus.emitPedestrianHit(3, 2, 0, 2, 14, true, true);
  assert.equal(ws.getWantedLevel(), 1);
  assert.equal(ws.getPhase(), 'ACTIVE_CHASE');

  // Wait past star upgrade cooldown -> next crime raises to 2★
  for (let i = 0; i < Math.ceil((WANTED_STAR_UPGRADE_COOLDOWN_SEC + 0.2) * 10); i++) {
    ws.update(0.1, 0, 0, 20, 0, [], ALWAYS_CLEAR_LOS);
  }
  ws.reportPoliceRam(48, 5, 5);
  assert.equal(ws.getWantedLevel(), 2);

  // Wait cooldown again -> heavy ram raises to 3★
  for (let i = 0; i < Math.ceil((WANTED_STAR_UPGRADE_COOLDOWN_SEC + 0.2) * 10); i++) {
    ws.update(0.1, 0, 0, 20, 0, [], ALWAYS_CLEAR_LOS);
  }
  ws.reportPoliceRam(75, 8, 8);
  assert.equal(ws.getWantedLevel(), 3);
  assert.deepEqual(transitions, [
    [0, 1],
    [1, 2],
    [2, 3],
  ]);

  ws.dispose();
});

test('Vehicle theft awards 1★ for civilian car and instant 2★ for police cruiser', () => {
  const ws1 = new WantedSystem();
  ws1.reportVehicleTheft(false, 10, 20);
  assert.equal(ws1.getWantedLevel(), 1);
  ws1.dispose();

  const ws2 = new WantedSystem();
  ws2.reportVehicleTheft(true, 10, 20);
  assert.equal(ws2.getWantedLevel(), 2);
  ws2.dispose();
});

test('LOS transitions ACTIVE_CHASE -> EVADING -> cleared with onEvaded callback, and re-spotting resets timer', () => {
  let evadedFrom = 0;
  const ws = new WantedSystem(null, {
    onEvaded: (lvl) => {
      evadedFrom = lvl;
    },
  });

  ws.addDebugStar(0, 0);
  assert.equal(ws.getWantedLevel(), 1);
  assert.equal(ws.getPhase(), 'ACTIVE_CHASE');

  const unitSeeingPlayer: PoliceObserverUnit[] = [
    { id: 'p1', x: 0, z: -25, yaw: 0, active: true, functional: true }, // facing +Z directly at (0,0)
  ];

  // Police sees player -> clears dispatch grace & stays ACTIVE_CHASE
  ws.update(0.1, 0, 0, 45, 0, unitSeeingPlayer, ALWAYS_CLEAR_LOS);
  assert.equal(ws.getSnapshot().anyPoliceHasLos, true);
  assert.equal(ws.getPhase(), 'ACTIVE_CHASE');

  // Now building blocks LOS -> after 1.6s enters EVADING
  for (let i = 0; i < Math.ceil((WANTED_NO_LOS_TO_EVADING_SEC + 0.3) * 10); i++) {
    ws.update(0.1, 0, 0, 45, 0, unitSeeingPlayer, ALWAYS_BLOCKED_LOS);
  }
  assert.equal(ws.getPhase(), 'EVADING');
  assert.ok(ws.getSnapshot().evasionProgress01 > 0);

  // Re-spotted briefly -> immediately returns to ACTIVE_CHASE and resets evasion progress
  ws.update(0.1, 0, 0, 45, 0, unitSeeingPlayer, ALWAYS_CLEAR_LOS);
  assert.equal(ws.getPhase(), 'ACTIVE_CHASE');
  assert.equal(ws.getSnapshot().evasionProgress01, 0);

  // Hide again for full 1★ evasion duration -> stars clear & onEvaded fires!
  const totalHideTicks = Math.ceil(
    (WANTED_NO_LOS_TO_EVADING_SEC + WANTED_EVASION_DURATION_SEC[1] + 0.5) * 10
  );
  for (let i = 0; i < totalHideTicks; i++) {
    ws.update(0.1, 0, 0, 45, 0, unitSeeingPlayer, ALWAYS_BLOCKED_LOS);
  }
  assert.equal(ws.getWantedLevel(), 0);
  assert.equal(ws.getPhase(), 'NONE');
  assert.equal(evadedFrom, 1);

  ws.dispose();
});

test('Fair BUSTED arrest builds only when <7.5m & <6 km/h, resets immediately on acceleration, and completes cleanly', () => {
  let bustedStarted = false;
  let bustedCompleted = false;
  const ws = new WantedSystem(null, {
    onBustedStart: () => {
      bustedStarted = true;
    },
    onBustedComplete: () => {
      bustedCompleted = true;
    },
  });

  ws.addDebugStar(0, 0);
  const closeUnit: PoliceObserverUnit[] = [
    { id: 'p1', x: 4.5, z: 0, yaw: -Math.PI / 2, active: true, functional: true },
  ];

  // Stand still for 2.0s -> arrest progress builds past 45%
  for (let i = 0; i < 20; i++) {
    ws.update(0.1, 0, 0, 1.5, 0, closeUnit, ALWAYS_CLEAR_LOS);
  }
  assert.ok(ws.getArrestProgress01() > 0.45 && ws.getArrestProgress01() < 0.75);

  // Accelerate > 10 km/h -> arrest progress resets to 0 immediately!
  ws.update(0.1, 0, 0, 14.0, 0, closeUnit, ALWAYS_CLEAR_LOS);
  assert.equal(ws.getArrestProgress01(), 0);
  assert.equal(bustedStarted, false);

  // Stand still again for full 3.8s -> triggers BUSTED
  for (let i = 0; i < Math.ceil((WANTED_ARREST_DURATION_SEC + 0.2) * 10); i++) {
    ws.update(0.1, 0, 0, 0, 0, closeUnit, ALWAYS_CLEAR_LOS);
  }
  assert.equal(ws.getPhase(), 'BUSTED');
  assert.equal(bustedStarted, true);

  // Advance through 2.2s cinematic BUSTED screen -> completes respawn & clears stars
  for (let i = 0; i < Math.ceil((WANTED_BUSTED_SCREEN_SEC + 0.3) * 10); i++) {
    ws.update(0.1, 0, 0, 0, 0, closeUnit, ALWAYS_CLEAR_LOS);
  }
  assert.equal(bustedCompleted, true);
  assert.equal(ws.getWantedLevel(), 0);
  assert.equal(ws.getPhase(), 'NONE');

  ws.dispose();
});

test('PoliceAudio headless smoke test runs without Web Audio API errors', () => {
  const engine = new AudioEngine({ isMobile: false, initialMuted: false, initialVolume: 0.75 });
  const pa = new PoliceAudio(engine);

  pa.update(
    0.016,
    [
      { id: 'police_1', x: 20, z: 0, vx: -10, vz: 0, active: true, mode: 'yelp' },
      { id: 'police_2', x: -50, z: 30, vx: 5, vz: -5, active: true, mode: 'wail' },
    ],
    2,
    0,
    0,
    0,
    0,
    1,
    0
  );
  pa.playAirhorn(10, 0, 0, 0, 1, 0);
  pa.playStarIncreaseRadio(2);
  pa.playEvadedRadio();
  pa.playBustedSfx();
  pa.silenceAll();
  pa.dispose();
  engine.dispose();
  assert.ok(true);
});
