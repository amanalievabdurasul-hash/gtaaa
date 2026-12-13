import * as THREE from 'three';

export interface MenuCameraShot {
  readonly id: string;
  readonly durationSec: number;
  readonly startPos: readonly [number, number, number];
  readonly endPos: readonly [number, number, number];
  readonly startTarget: readonly [number, number, number];
  readonly endTarget: readonly [number, number, number];
  readonly fov: number;
}

export interface MenuCameraPoseSample {
  posX: number;
  posY: number;
  posZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  fov: number;
  shotIndex: number;
}

export interface MenuCameraAnchors {
  readonly heroCarX: number;
  readonly heroCarY: number;
  readonly heroCarZ: number;
  readonly heroCarYaw: number;
  readonly waterLineZ: number;
  readonly pierCenterX: number;
  readonly parkCenterX: number;
  readonly parkCenterZ: number;
}

export const MENU_CAMERA_DEFAULT_FOV = 52;

function smoothstep01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * Builds 4 picturesque GTA-style cinematic shots around the living 3D city:
 * 1) Hero Coastal Boulevard & parked Ferrari framed against Downtown sunset + palms
 * 2) Palm Waterfront & Ocean Pier sweeping over shimmering waves
 * 3) Downtown Skyscraper Skyline & moving avenue traffic
 * 4) Central Park & City Basin panorama
 */
export function buildMenuCameraShots(anchors: MenuCameraAnchors): readonly MenuCameraShot[] {
  const hx = anchors.heroCarX;
  const hy = anchors.heroCarY;
  const hz = anchors.heroCarZ;
  const sinY = Math.sin(anchors.heroCarYaw);
  const cosY = Math.cos(anchors.heroCarYaw);
  const waterZ = anchors.waterLineZ;
  const pierX = anchors.pierCenterX;

  return [
    {
      id: 'coastal_hero_showcase',
      durationSec: 11.5,
      // Frame the hero Ferrari cleanly in the open right 65% of the viewport so desktop left rail never clips it
      startPos: [hx - cosY * 12 - sinY * 14, hy + 6.4, hz + sinY * 12 - cosY * 14],
      endPos: [hx - cosY * 16 + sinY * 10, hy + 9.2, hz + sinY * 16 + cosY * 10],
      startTarget: [hx - cosY * 7 + sinY * 4, hy + 1.4, hz + sinY * 7 + cosY * 4],
      endTarget: [hx - cosY * 4 + sinY * 16, hy + 3.2, hz + sinY * 4 + cosY * 16],
      fov: 48,
    },
    {
      id: 'waterfront_pier_sweep',
      durationSec: 12.0,
      startPos: [pierX - 68, 22, waterZ + 38],
      endPos: [pierX + 54, 16, waterZ + 12],
      startTarget: [pierX + 18, 6, waterZ - 42],
      endTarget: [pierX - 15, 11, waterZ - 95],
      fov: 52,
    },
    {
      id: 'downtown_skyline_cruise',
      durationSec: 11.5,
      startPos: [-115, 48, 120],
      endPos: [98, 42, 72],
      startTarget: [8, 26, -10],
      endTarget: [-12, 22, -40],
      fov: 53,
    },
    {
      id: 'central_park_panorama',
      durationSec: 11.0,
      startPos: [anchors.parkCenterX - 92, 34, anchors.parkCenterZ + 78],
      endPos: [anchors.parkCenterX + 82, 28, anchors.parkCenterZ + 44],
      startTarget: [anchors.parkCenterX, 6, anchors.parkCenterZ - 14],
      endTarget: [anchors.parkCenterX - 18, 12, anchors.parkCenterZ - 35],
      fov: 52,
    },
  ];
}

/**
 * Pure deterministic zero-GC sampler for the looping menu camera reel.
 * Blends smoothly during the final 1.4 seconds of each shot into the start of the next shot
 * so camera cuts feel like a single continuous drone flight.
 */
export function sampleMenuCameraReel(
  shots: readonly MenuCameraShot[],
  elapsedSec: number,
  out: MenuCameraPoseSample
): MenuCameraPoseSample {
  if (shots.length === 0) {
    out.posX = 0;
    out.posY = 25;
    out.posZ = 60;
    out.targetX = 0;
    out.targetY = 4;
    out.targetZ = 0;
    out.fov = MENU_CAMERA_DEFAULT_FOV;
    out.shotIndex = 0;
    return out;
  }

  let totalDuration = 0;
  for (let i = 0; i < shots.length; i++) {
    totalDuration += Math.max(1, shots[i].durationSec);
  }

  const wrapped = ((elapsedSec % totalDuration) + totalDuration) % totalDuration;
  let accum = 0;
  let shotIdx = 0;
  let localTime = 0;
  for (let i = 0; i < shots.length; i++) {
    const dur = Math.max(1, shots[i].durationSec);
    if (wrapped < accum + dur || i === shots.length - 1) {
      shotIdx = i;
      localTime = wrapped - accum;
      break;
    }
    accum += dur;
  }

  const shot = shots[shotIdx];
  const nextShot = shots[(shotIdx + 1) % shots.length];
  const dur = Math.max(1, shot.durationSec);
  const progress = smoothstep01(localTime / dur);

  // Subtle vertical breathing sway for organic drone feel
  const breathY = Math.sin(elapsedSec * 0.42) * 0.65;

  let px = shot.startPos[0] + (shot.endPos[0] - shot.startPos[0]) * progress;
  let py = shot.startPos[1] + (shot.endPos[1] - shot.startPos[1]) * progress + breathY;
  let pz = shot.startPos[2] + (shot.endPos[2] - shot.startPos[2]) * progress;

  let tx = shot.startTarget[0] + (shot.endTarget[0] - shot.startTarget[0]) * progress;
  let ty = shot.startTarget[1] + (shot.endTarget[1] - shot.startTarget[1]) * progress;
  let tz = shot.startTarget[2] + (shot.endTarget[2] - shot.startTarget[2]) * progress;

  let fov = shot.fov;

  // Smooth cross-glide during the last 1.6s into next shot's entry pose
  const blendWindow = Math.min(1.6, dur * 0.2);
  const timeLeft = dur - localTime;
  if (shots.length > 1 && timeLeft < blendWindow) {
    const blendT = smoothstep01(1 - timeLeft / blendWindow);
    px += (nextShot.startPos[0] - px) * blendT;
    py += (nextShot.startPos[1] + breathY - py) * blendT;
    pz += (nextShot.startPos[2] - pz) * blendT;
    tx += (nextShot.startTarget[0] - tx) * blendT;
    ty += (nextShot.startTarget[1] - ty) * blendT;
    tz += (nextShot.startTarget[2] - tz) * blendT;
    fov += (nextShot.fov - fov) * blendT;
  }

  out.posX = px;
  out.posY = py;
  out.posZ = pz;
  out.targetX = tx;
  out.targetY = ty;
  out.targetZ = tz;
  out.fov = fov;
  out.shotIndex = shotIdx;
  return out;
}

/**
 * Cinematic live 3D background camera for the Main Menu (`MAIN_MENU` phase).
 * Strictly zero GC allocations per frame.
 */
export class MenuCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private shots: readonly MenuCameraShot[];
  private elapsedSec = 0;

  private readonly sampleScratch: MenuCameraPoseSample = {
    posX: 0,
    posY: 20,
    posZ: 40,
    targetX: 0,
    targetY: 4,
    targetZ: 0,
    fov: MENU_CAMERA_DEFAULT_FOV,
    shotIndex: 0,
  };
  private readonly lookTargetScratch = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera, anchors: MenuCameraAnchors) {
    this.camera = camera;
    this.shots = buildMenuCameraShots(anchors);
  }

  public setAnchors(anchors: MenuCameraAnchors): void {
    this.shots = buildMenuCameraShots(anchors);
  }

  public resetReel(startElapsedSec = 0): void {
    this.elapsedSec = startElapsedSec;
    this.applyCurrentPose();
  }

  public getFocusTarget(out: THREE.Vector3): THREE.Vector3 {
    return out.set(
      this.sampleScratch.targetX,
      this.sampleScratch.targetY,
      this.sampleScratch.targetZ
    );
  }

  public update(dt: number): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    this.elapsedSec += safeDt;
    this.applyCurrentPose();
  }

  private applyCurrentPose(): void {
    const s = sampleMenuCameraReel(this.shots, this.elapsedSec, this.sampleScratch);
    this.camera.up.set(0, 1, 0);
    this.camera.position.set(s.posX, s.posY, s.posZ);
    this.lookTargetScratch.set(s.targetX, s.targetY, s.targetZ);
    this.camera.lookAt(this.lookTargetScratch);
    if (Math.abs(this.camera.fov - s.fov) > 0.04) {
      this.camera.fov = s.fov;
      this.camera.updateProjectionMatrix();
    }
  }
}
