import type { NavigationGraph } from '../ai/NavigationGraph';
import type { GPSPathfinder, GPSRoute } from '../navigation/GPSPathfinder';
import type { CollisionWorld, RaycastHit } from '../physics/CollisionWorld';
import type { VehicleInstance } from '../vehicles/VehicleFactory';
import type { VehicleControlInput } from '../vehicles/VehiclePhysics';
import type { WaterQueryResult } from '../world/waterMath';
import type { WaterSystem } from '../world/WaterSystem';
import type { WantedLevel, WantedPhase } from './WantedSystem';

export type PoliceAIMode =
  | 'PURSUIT_PATH'
  | 'INTERCEPT_DIRECT'
  | 'FLANK_BLOCK'
  | 'SEARCH_PATROL';

export interface PolicePeerPose {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly active: boolean;
}

export interface PoliceAIContext {
  readonly dt: number;
  readonly unitIndex: number;
  readonly wantedLevel: WantedLevel;
  readonly wantedPhase: WantedPhase;
  readonly playerX: number;
  readonly playerZ: number;
  readonly playerVx: number;
  readonly playerVz: number;
  readonly playerYaw: number;
  readonly playerSpeedKmh: number;
  readonly playerInVehicle: boolean;
  readonly lastKnownX: number;
  readonly lastKnownZ: number;
  readonly hasDirectLosToPlayer: boolean;
  readonly peers: readonly PolicePeerPose[];
  readonly collisionWorld: CollisionWorld;
  readonly waterSystem: WaterSystem | null;
  readonly pathfinder: GPSPathfinder;
  readonly navGraph: NavigationGraph;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngleRad(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/**
 * Step 28: Tactical Pursuit & Patrol AI driving a real 3D cannon-es RaycastCar
 * via standard VehicleControlInput (throttle, brake, steer, handbrake).
 * Implements PURSUIT_PATH (A*), INTERCEPT_DIRECT (PIT & box-in), FLANK_BLOCK
 * (multi-unit pincer + peer repulsion), SEARCH_PATROL, Anti-Stuck reverse, and Water Guard.
 * Strictly zero heap allocations during per-frame steering (only staggered 1.4s A* replan).
 */
export class PoliceAI {
  public mode: PoliceAIMode = 'PURSUIT_PATH';
  public wantsAirhorn = false;

  public readonly controlOutput: VehicleControlInput = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  };

  private route: GPSRoute | null = null;
  private routePointIndex = 0;
  private replanTimerSec = 0;

  // Search patrol waypoint when EVADING
  private hasPatrolTarget = false;
  private patrolTargetX = 0;
  private patrolTargetZ = 0;

  // Anti-stuck tracker
  private stuckCheckTimerSec = 0;
  private stuckAnchorX = 0;
  private stuckAnchorZ = 0;
  private reverseRecoveryTimerSec = 0;
  private reverseSteerSign: 1 | -1 = 1;

  // Airhorn cadence
  private airhornCooldownSec = 2.0;

  // Pre-allocated scratch structs (0 GC)
  private readonly rayCenterScratch: RaycastHit = {
    hit: false,
    distance: 20,
    hitX: 0,
    hitZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
    colliderId: null,
  };
  private readonly rayLeftScratch: RaycastHit = {
    hit: false,
    distance: 20,
    hitX: 0,
    hitZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
    colliderId: null,
  };
  private readonly rayRightScratch: RaycastHit = {
    hit: false,
    distance: 20,
    hitX: 0,
    hitZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
    colliderId: null,
  };
  private readonly waterScratch: WaterQueryResult = {
    isWater: false,
    isPond: false,
    surfaceY: -0.45,
    seabedY: -0.05,
    depth: 0,
  };

  public reset(x: number, z: number, staggerOffsetSec = 0): void {
    this.mode = 'PURSUIT_PATH';
    this.route = null;
    this.routePointIndex = 0;
    this.replanTimerSec = staggerOffsetSec;
    this.hasPatrolTarget = false;
    this.stuckCheckTimerSec = 0;
    this.stuckAnchorX = x;
    this.stuckAnchorZ = z;
    this.reverseRecoveryTimerSec = 0;
    this.airhornCooldownSec = 1.5 + staggerOffsetSec;
    this.wantsAirhorn = false;
    this.controlOutput.throttle = 0;
    this.controlOutput.brake = 0;
    this.controlOutput.steer = 0;
    this.controlOutput.handbrake = false;
  }

  public update(vehicle: VehicleInstance, ctx: PoliceAIContext): VehicleControlInput {
    const out = this.controlOutput;
    this.wantsAirhorn = false;
    const dt = Math.max(0.001, Math.min(0.05, ctx.dt));

    if (this.airhornCooldownSec > 0) {
      this.airhornCooldownSec -= dt;
    }

    const carX = vehicle.physics.getPositionX();
    const carZ = vehicle.physics.getPositionZ();
    const carYaw = vehicle.physics.getYaw();
    const speedKmh = vehicle.physics.getSpeedKmh();
    const fwdX = Math.sin(carYaw);
    const fwdZ = Math.cos(carYaw);

    // 1. Water Guard: probe 12m ahead so patrol cruisers brake at pier/beach edge instead of driving into ocean
    if (ctx.waterSystem) {
      const probeX = carX + fwdX * 12.0;
      const probeZ = carZ + fwdZ * 12.0;
      const w = ctx.waterSystem.getWaterInfo(probeX, probeZ, this.waterScratch);
      if (w.isWater && w.depth > 0.45) {
        // Hard brake & reverse away from water edge
        if (speedKmh > 6) {
          out.throttle = 0;
          out.brake = 1.0;
          out.handbrake = true;
          out.steer = 0;
        } else {
          out.throttle = 0;
          out.brake = 0.85;
          out.handbrake = false;
          out.steer = ctx.unitIndex % 2 === 0 ? 0.85 : -0.85;
        }
        this.reverseRecoveryTimerSec = Math.max(this.reverseRecoveryTimerSec, 0.7);
        return out;
      }
    }

    // 2. Active Anti-Stuck reverse recovery maneuver
    if (this.reverseRecoveryTimerSec > 0) {
      this.reverseRecoveryTimerSec -= dt;
      out.throttle = 0;
      out.brake = 0.92; // RaycastCar interprets brake at low/zero speed as reverse gear
      out.steer = this.reverseSteerSign * 0.85;
      out.handbrake = false;
      this.stuckAnchorX = carX;
      this.stuckAnchorZ = carZ;
      this.stuckCheckTimerSec = 0;
      return out;
    }

    const distToPlayer = Math.hypot(ctx.playerX - carX, ctx.playerZ - carZ);

    // 3. Determine tactical mode & target world point (goalX, goalZ)
    let goalX = ctx.lastKnownX;
    let goalZ = ctx.lastKnownZ;
    let targetSpeedKmh = this.getMaxSpeedForWanted(ctx.wantedLevel);
    let useDirectSteering = false;

    if (ctx.wantedPhase === 'EVADING') {
      this.mode = 'SEARCH_PATROL';
      targetSpeedKmh = 44;

      if (!this.hasPatrolTarget) {
        this.patrolTargetX = ctx.lastKnownX;
        this.patrolTargetZ = ctx.lastKnownZ;
        this.hasPatrolTarget = true;
      }
      const distToPatrol = Math.hypot(this.patrolTargetX - carX, this.patrolTargetZ - carZ);
      if (distToPatrol < 18) {
        this.pickNearbyPatrolNode(ctx.navGraph, ctx.lastKnownX, ctx.lastKnownZ, carX, carZ);
        this.replanTimerSec = 0; // Immediately route to next patrol node
      }
      goalX = this.patrolTargetX;
      goalZ = this.patrolTargetZ;
    } else {
      // ACTIVE_CHASE
      this.hasPatrolTarget = false;

      if (ctx.hasDirectLosToPlayer && distToPlayer < 48) {
        // Close-range direct intercept, PIT maneuver, or arrest box-in
        this.mode = 'INTERCEPT_DIRECT';
        useDirectSteering = true;

        // Close arrest box-in if player is slow/stopped
        if (ctx.playerSpeedKmh < 15 && distToPlayer < 16) {
          // Stop cleanly right beside/in front of player at ~4.8m so arrest timer runs smoothly
          const sideSign = ctx.unitIndex % 2 === 0 ? 1 : -1;
          const pRightX = Math.cos(ctx.playerYaw);
          const pRightZ = -Math.sin(ctx.playerYaw);
          const pFwdX = Math.sin(ctx.playerYaw);
          const pFwdZ = Math.cos(ctx.playerYaw);
          goalX = ctx.playerX + pFwdX * 3.8 + pRightX * sideSign * 2.8;
          goalZ = ctx.playerZ + pFwdZ * 3.8 + pRightZ * sideSign * 2.8;

          const distToBoxSpot = Math.hypot(goalX - carX, goalZ - carZ);
          if (distToBoxSpot < 3.6 || distToPlayer < 5.6) {
            out.throttle = 0;
            out.brake = 1.0;
            out.handbrake = speedKmh > 8;
            out.steer = 0;
            this.stuckCheckTimerSec = 0;
            return out;
          }
          targetSpeedKmh = clamp(distToBoxSpot * 4.2, 16, 52);
        } else {
          // High-speed pursuit intercept with predictive lead
          const leadSec = clamp(distToPlayer / 35, 0.1, 0.85);
          goalX = ctx.playerX + ctx.playerVx * leadSec;
          goalZ = ctx.playerZ + ctx.playerVz * leadSec;

          // Tactical PIT maneuver on 2–3★ when close to moving player car: target rear quarter panel!
          if (
            ctx.wantedLevel >= 2 &&
            ctx.playerInVehicle &&
            ctx.playerSpeedKmh > 32 &&
            distToPlayer < 19 &&
            distToPlayer > 5.0
          ) {
            const pFwdX = Math.sin(ctx.playerYaw);
            const pFwdZ = Math.cos(ctx.playerYaw);
            const pRightX = Math.cos(ctx.playerYaw);
            const pRightZ = -Math.sin(ctx.playerYaw);
            // Pick whichever rear side the cruiser is already leaning toward
            const relSide = (carX - ctx.playerX) * pRightX + (carZ - ctx.playerZ) * pRightZ >= 0 ? 1 : -1;
            goalX = ctx.playerX - pFwdX * 1.45 + pRightX * relSide * 1.15 + ctx.playerVx * 0.25;
            goalZ = ctx.playerZ - pFwdZ * 1.45 + pRightZ * relSide * 1.15 + ctx.playerVz * 0.25;
          }

          // Close aggressive airhorn burst when tailgating fast
          if (distToPlayer < 17 && speedKmh > 40 && this.airhornCooldownSec <= 0) {
            this.wantsAirhorn = true;
            this.airhornCooldownSec = 4.2 + (ctx.unitIndex % 2) * 1.5;
          }
        }
      } else if (ctx.unitIndex >= 1 && ctx.wantedLevel >= 2 && ctx.playerSpeedKmh > 25) {
        // Coordinated flanking / ahead-of-vector intercept for 2nd and 3rd units
        this.mode = 'FLANK_BLOCK';
        const pSpeedMs = Math.hypot(ctx.playerVx, ctx.playerVz);
        const dirX = pSpeedMs > 1 ? ctx.playerVx / pSpeedMs : Math.sin(ctx.playerYaw);
        const dirZ = pSpeedMs > 1 ? ctx.playerVz / pSpeedMs : Math.cos(ctx.playerYaw);
        const aheadDist = ctx.unitIndex === 1 ? 30 : 42;
        const flankSide = ctx.unitIndex === 1 ? 8 : -8;
        goalX = ctx.playerX + dirX * aheadDist + -dirZ * flankSide;
        goalZ = ctx.playerZ + dirZ * aheadDist + dirX * flankSide;
      } else {
        this.mode = 'PURSUIT_PATH';
        goalX = ctx.playerX;
        goalZ = ctx.playerZ;
      }
    }

    // 4. Staggered A* Route Following when not in close direct LOS intercept
    let steerTargetX = goalX;
    let steerTargetZ = goalZ;
    let upcomingTurnFactor01 = 0;

    if (!useDirectSteering) {
      this.replanTimerSec -= dt;
      if (this.replanTimerSec <= 0 || !this.route) {
        this.replanTimerSec = 1.35 + (ctx.unitIndex % 3) * 0.18;
        this.route = ctx.pathfinder.computeRoute(carX, carZ, goalX, goalZ);
        this.routePointIndex = 0;
      }

      if (this.route && this.route.points.length >= 2) {
        const pts = this.route.points;
        const lookaheadM = clamp(10 + speedKmh * 0.1, 10, 22);

        // Advance along route polyline cleanly
        while (this.routePointIndex < pts.length - 1) {
          const p = pts[this.routePointIndex];
          const d = Math.hypot(p.x - carX, p.z - carZ);
          if (d < lookaheadM) {
            this.routePointIndex++;
          } else {
            break;
          }
        }

        const wp = pts[Math.min(this.routePointIndex, pts.length - 1)];
        steerTargetX = wp.x;
        steerTargetZ = wp.z;

        // Corner speed lookahead: detect sharp turns 1–2 waypoints ahead so police brake realistically
        if (this.routePointIndex < pts.length - 1) {
          const nextWp = pts[this.routePointIndex + 1];
          const s1x = wp.x - carX;
          const s1z = wp.z - carZ;
          const s2x = nextWp.x - wp.x;
          const s2z = nextWp.z - wp.z;
          const l1 = Math.hypot(s1x, s1z);
          const l2 = Math.hypot(s2x, s2z);
          if (l1 > 1 && l2 > 1) {
            const dot = (s1x * s2x + s1z * s2z) / (l1 * l2);
            upcomingTurnFactor01 = clamp((0.78 - dot) / 0.85, 0, 1);
          }
        }
      }
    }

    // 5. Inter-cruiser separation repulsion (8m) so multiple units spread cleanly instead of clumping
    let repulseX = 0;
    let repulseZ = 0;
    for (let i = 0; i < ctx.peers.length; i++) {
      const peer = ctx.peers[i];
      if (!peer.active || peer.id === vehicle.id) continue;
      const dx = carX - peer.x;
      const dz = carZ - peer.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > 0.01 && dSq < 64) {
        const d = Math.sqrt(dSq);
        const w = (8 - d) / 8;
        repulseX += (dx / d) * w * 6.5;
        repulseZ += (dz / d) * w * 6.5;
      }
    }

    const finalTargetX = steerTargetX + repulseX;
    const finalTargetZ = steerTargetZ + repulseZ;

    // 6. Compute heading error -> steering [-1, +1] (in RaycastCar, steer > 0 turns LEFT = +yaw)
    const toTargetYaw = Math.atan2(finalTargetX - carX, finalTargetZ - carZ);
    const angleErr = wrapAngleRad(toTargetYaw - carYaw);
    let steer = clamp(angleErr / 0.58, -1, 1);

    // 7. Three short forward obstacle avoidance rays against static buildings/walls (0 GC)
    const rayOriginX = carX + fwdX * 2.1;
    const rayOriginZ = carZ + fwdZ * 2.1;
    const centerRayLen = clamp(8 + speedKmh * 0.08, 8, 15);
    const sideRayLen = clamp(6.5 + speedKmh * 0.06, 6.5, 11);

    const sinL = Math.sin(carYaw + 0.38);
    const cosL = Math.cos(carYaw + 0.38);
    const sinR = Math.sin(carYaw - 0.38);
    const cosR = Math.cos(carYaw - 0.38);

    const hitC = ctx.collisionWorld.raycast(
      rayOriginX,
      rayOriginZ,
      fwdX,
      fwdZ,
      centerRayLen,
      this.rayCenterScratch
    );
    const hitL = ctx.collisionWorld.raycast(
      rayOriginX,
      rayOriginZ,
      sinL,
      cosL,
      sideRayLen,
      this.rayLeftScratch
    );
    const hitR = ctx.collisionWorld.raycast(
      rayOriginX,
      rayOriginZ,
      sinR,
      cosR,
      sideRayLen,
      this.rayRightScratch
    );

    let obstacleBrake = 0;
    if (hitL.hit && !hitR.hit) {
      steer -= (1 - hitL.distance / sideRayLen) * 0.9;
    } else if (hitR.hit && !hitL.hit) {
      steer += (1 - hitR.distance / sideRayLen) * 0.9;
    } else if (hitC.hit) {
      // Steer toward whichever side has more clearance
      const leftClear = hitL.hit ? hitL.distance : sideRayLen;
      const rightClear = hitR.hit ? hitR.distance : sideRayLen;
      const evadeDir = leftClear >= rightClear ? 1 : -1;
      const urgency = 1 - hitC.distance / centerRayLen;
      steer = clamp(steer * 0.4 + evadeDir * (0.65 + urgency * 0.35), -1, 1);
      if (hitC.distance < 5.2 && speedKmh > 18) {
        obstacleBrake = clamp((5.2 - hitC.distance) / 4.0, 0.35, 1.0);
      }
    }

    steer = clamp(steer, -1, 1);

    // 8. Corner speed modulation & throttle/brake synthesis
    const turnAngleBrake = clamp((Math.abs(angleErr) - 0.42) / 1.05, 0, 1);
    const combinedCornerFactor = Math.max(turnAngleBrake, upcomingTurnFactor01 * 0.85);
    const desiredSpeedKmh = Math.max(
      28,
      targetSpeedKmh * (1 - combinedCornerFactor * 0.56)
    );

    let throttle = 0;
    let brake = obstacleBrake;
    let handbrake = false;

    if (Math.abs(angleErr) > 2.25 && speedKmh < 24) {
      // Quick J-turn / reverse if target is directly behind us at low speed
      this.reverseRecoveryTimerSec = 0.72;
      this.reverseSteerSign = angleErr > 0 ? -1 : 1;
      out.throttle = 0;
      out.brake = 0.9;
      out.steer = this.reverseSteerSign * 0.85;
      out.handbrake = false;
      return out;
    }

    if (speedKmh > desiredSpeedKmh + 10) {
      brake = Math.max(brake, clamp((speedKmh - desiredSpeedKmh) / 38, 0.25, 0.95));
      handbrake = Math.abs(angleErr) > 0.95 && speedKmh > 46;
    } else if (obstacleBrake < 0.45) {
      const speedGap = desiredSpeedKmh - speedKmh;
      throttle = clamp(0.38 + speedGap / 26, 0.22, 1.0);
    }

    // 9. Anti-Stuck monitor: if trying to accelerate but moving < 1.2m in 1.45s -> reverse out!
    if (throttle > 0.2) {
      this.stuckCheckTimerSec += dt;
      if (this.stuckCheckTimerSec >= 1.45) {
        const moved = Math.hypot(carX - this.stuckAnchorX, carZ - this.stuckAnchorZ);
        this.stuckAnchorX = carX;
        this.stuckAnchorZ = carZ;
        this.stuckCheckTimerSec = 0;
        if (moved < 1.2) {
          this.reverseRecoveryTimerSec = 1.15;
          const leftClear = hitL.hit ? hitL.distance : sideRayLen;
          const rightClear = hitR.hit ? hitR.distance : sideRayLen;
          // Invert steer toward more open side while reversing
          this.reverseSteerSign = leftClear >= rightClear ? -1 : 1;
        }
      }
    } else {
      this.stuckCheckTimerSec = Math.max(0, this.stuckCheckTimerSec - dt * 0.5);
    }

    out.throttle = throttle;
    out.brake = brake;
    out.steer = steer;
    out.handbrake = handbrake;
    return out;
  }

  private getMaxSpeedForWanted(level: WantedLevel): number {
    if (level >= 3) return 205;
    if (level === 2) return 168;
    return 134;
  }

  private pickNearbyPatrolNode(
    navGraph: NavigationGraph,
    anchorX: number,
    anchorZ: number,
    carX: number,
    carZ: number
  ): void {
    const nodes = navGraph.roadNodes;
    if (nodes.length === 0) return;

    let bestX = anchorX;
    let bestZ = anchorZ;
    let bestScore = -Infinity;

    // Deterministic stride scan over a subset of road nodes (0 GC)
    const stride = Math.max(1, Math.floor(nodes.length / 48));
    const offset = Math.floor(Math.random() * stride);
    for (let i = offset; i < nodes.length; i += stride) {
      const n = nodes[i];
      const dAnchor = Math.hypot(n.x - anchorX, n.z - anchorZ);
      if (dAnchor < 30 || dAnchor > 115) continue;
      const dCar = Math.hypot(n.x - carX, n.z - carZ);
      if (dCar < 32) continue;
      const score = 120 - Math.abs(dAnchor - 65) + Math.random() * 25;
      if (score > bestScore) {
        bestScore = score;
        bestX = n.x;
        bestZ = n.z;
      }
    }

    this.patrolTargetX = bestX;
    this.patrolTargetZ = bestZ;
  }
}
