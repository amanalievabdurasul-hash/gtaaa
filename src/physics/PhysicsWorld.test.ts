import assert from 'node:assert/strict';
import test from 'node:test';
import * as CANNON from 'cannon-es';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { createWaterBoundsConfig } from '../world/waterMath';
import { PhysicsWorld, PHYSICS_WORLD_GRAVITY_Y } from './PhysicsWorld';

test('PhysicsWorld initializes SAPBroadphase, sleep, gravity, and static AABBs from CityData', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const pw = new PhysicsWorld(city);

  try {
    assert.ok(pw.world.broadphase instanceof CANNON.SAPBroadphase);
    assert.equal(pw.world.allowSleep, true);
    assert.equal(pw.world.gravity.y, PHYSICS_WORLD_GRAVITY_Y);
    assert.ok(pw.getStaticBodyCount() > city.buildings.length + city.sidewalks.length);

    // Raycast down onto a flat road intersection: must hit y === 0.0 cleanly (verifies updateAABB!)
    const hit = new CANNON.RaycastResult();
    const intersection = city.intersections[Math.floor(city.intersections.length / 2)];
    pw.world.rayTest(
      new CANNON.Vec3(intersection.x, 5, intersection.z),
      new CANNON.Vec3(intersection.x, -5, intersection.z),
      hit
    );
    assert.equal(hit.hasHit, true, 'Road raycast must hit static ground slab');
    assert.ok(
      Math.abs(hit.hitPointWorld.y - 0.0) < 0.02,
      `Expected road top at y=0.0, got ${hit.hitPointWorld.y}`
    );

    // Raycast down onto a raised urban sidewalk: must hit y === 0.18
    const sw = city.sidewalks[0];
    const swHit = new CANNON.RaycastResult();
    const swX = sw.minX + 1.0;
    const swZ = sw.minZ + 1.0;
    pw.world.rayTest(
      new CANNON.Vec3(swX, 5, swZ),
      new CANNON.Vec3(swX, -5, swZ),
      swHit
    );
    assert.equal(swHit.hasHit, true, 'Sidewalk raycast must hit sidewalk slab');
    assert.ok(
      Math.abs(swHit.hitPointWorld.y - 0.18) < 0.02,
      `Expected sidewalk top at y=0.18, got ${swHit.hitPointWorld.y}`
    );
  } finally {
    pw.dispose();
  }
});

test('PhysicsWorld.addJumpRamp creates an exact sloped static collider from groundY to peakHeight', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const pw = new PhysicsWorld(city);

  try {
    const rampX = 0;
    const rampZ = 0;
    const length = 10.0;
    const peakHeight = 1.6;
    pw.addJumpRamp({
      id: 'test_ramp',
      x: rampX,
      z: rampZ,
      yaw: 0, // rises toward +Z
      width: 6.0,
      length,
      peakHeight,
      groundY: 0,
    });

    // Raycast near entry (z = -4.5) should hit low (~0.08m), midpoint (z = 0) ~0.80m, lip (z = +4.5) ~1.52m
    const sampleY = (z: number): number => {
      const res = new CANNON.RaycastResult();
      pw.world.rayTest(new CANNON.Vec3(rampX, 6, z), new CANNON.Vec3(rampX, -2, z), res);
      assert.equal(res.hasHit, true, `Ramp raycast at z=${z} must hit`);
      return res.hitPointWorld.y;
    };

    const yEntry = sampleY(-4.5);
    const yMid = sampleY(0);
    const yLip = sampleY(4.5);

    assert.ok(yEntry > 0.02 && yEntry < 0.2, `Expected entry y near 0.08, got ${yEntry}`);
    assert.ok(Math.abs(yMid - 0.8) < 0.08, `Expected midpoint y near 0.80, got ${yMid}`);
    assert.ok(yLip > 1.38 && yLip < 1.62, `Expected launch lip y near 1.52, got ${yLip}`);
    assert.ok(yLip > yMid && yMid > yEntry, 'Ramp height must increase monotonically along +Z');
  } finally {
    pw.dispose();
  }
});

test('PhysicsWorld streams only nearby obstacle cells into SAPBroadphase while preserving real building collisions', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const pw = new PhysicsWorld(city);

  try {
    // Hundreds of buildings/barriers registered, yet active SAPBroadphase stays lean (< 250 bodies)
    assert.ok(pw.getStaticBodyCount() > city.buildings.length + city.sidewalks.length);
    assert.ok(
      pw.getActiveWorldBodyCount() < pw.getStaticBodyCount(),
      `Expected streamed world bodies (${pw.getActiveWorldBodyCount()}) < total static (${pw.getStaticBodyCount()})`
    );

    // Place a dynamic vehicle body right beside the first building and drive it into the building
    const bldg = city.buildings[0].aabb;
    let collided = false;
    const carBody = new CANNON.Body({
      mass: 1400,
      material: pw.chassisMaterial,
    });
    carBody.addShape(new CANNON.Box(new CANNON.Vec3(0.95, 0.4, 2.2)));
    carBody.position.set(bldg.minX - 2.0, 0.6, (bldg.minZ + bldg.maxZ) * 0.5);
    carBody.velocity.set(16, 0, 0);
    pw.world.addBody(carBody);
    pw.addVehicleBody(carBody, (ev) => {
      if (ev.impactVelocity > 2.0) collided = true;
    });

    for (let i = 0; i < 30; i++) {
      pw.step(1 / 60);
    }

    assert.equal(collided, true, 'Streamed building collider must stop and report impact for nearby awake car');
    assert.ok(
      carBody.position.x < bldg.minX + 0.2,
      `Car must not penetrate streamed building (x=${carBody.position.x}, wall=${bldg.minX})`
    );
    pw.removeVehicleBody(carBody);
  } finally {
    pw.dispose();
  }
});

test('PhysicsWorld constructs sloped ocean seabed down to -7.5m and Central Park pond basin floor at -1.96m', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const pw = new PhysicsWorld(city);

  try {
    const sampleY = (x: number, z: number): number => {
      const res = new CANNON.RaycastResult();
      pw.world.rayTest(new CANNON.Vec3(x, 6, z), new CANNON.Vec3(x, -14, z), res);
      assert.equal(res.hasHit, true, `Expected static seabed/ground hit at (${x}, ${z})`);
      return res.hitPointWorld.y;
    };

    // 1. Sloped ocean seabed descends continuously into deep water (-7.5m)
    const waterBounds = createWaterBoundsConfig(city);
    const yShore = sampleY(0, waterBounds.waterLineZ + 2);
    const yMid = sampleY(0, waterBounds.waterLineZ + 40);
    const yDeep = sampleY(0, waterBounds.waterLineZ + 125);
    assert.ok(yShore < -0.35 && yShore > -1.2, `Unexpected shoreline seabed Y: ${yShore}`);
    assert.ok(yMid < yShore - 1.0 && yMid > -7.0, `Unexpected mid-ocean seabed Y: ${yMid}`);
    assert.ok(Math.abs(yDeep - (-7.5)) < 0.2, `Expected deep ocean floor near -7.5m, got ${yDeep}`);

    // 2. Central Park pond cutout has real sunken floor (~-1.96m) without inland ground slab blocking it
    const pond = city.park.pond;
    const pondCx = (pond.minX + pond.maxX) * 0.5;
    const pondCz = (pond.minZ + pond.maxZ) * 0.5;
    const yPond = sampleY(pondCx, pondCz);
    assert.ok(yPond < -1.5 && yPond > -2.3, `Expected pond floor near -1.96m, got ${yPond}`);
  } finally {
    pw.dispose();
  }
});
