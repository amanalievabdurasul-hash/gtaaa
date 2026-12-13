import * as THREE from 'three';

/**
 * Pure solar geometry and shadow-frustum texel-snapping math for EnvironmentSystem.
 * Decoupled from WebGLRenderer so every calculation is deterministic and unit-tested.
 */

export interface SunDirectionResult {
  x: number;
  y: number;
  z: number;
}

export interface ShadowSnapInput {
  focusX: number;
  focusY: number;
  focusZ: number;
  sunDirX: number;
  sunDirY: number;
  sunDirZ: number;
  shadowExtent: number; // half-size of orthographic frustum in meters (e.g. 130 desktop, 85 mobile)
  shadowMapSize: number; // shadow map resolution (e.g. 2048 desktop, 1024 mobile)
  sunDistance: number; // distance from snapped target to DirectionalLight position
}

export interface ShadowSnapOutput {
  targetX: number;
  targetY: number;
  targetZ: number;
  lightX: number;
  lightY: number;
  lightZ: number;
  texelSize: number;
}

const DEG_TO_RAD = Math.PI / 180;

/**
 * Converts solar elevation (degrees above horizon) and azimuth (degrees clockwise
 * around +Y from +Z) into a unit direction vector pointing FROM origin TOWARD the sun.
 */
export function computeSunDirection(
  elevationDeg: number,
  azimuthDeg: number,
  out: THREE.Vector3 | SunDirectionResult
): void {
  const phi = (90 - elevationDeg) * DEG_TO_RAD;
  const theta = azimuthDeg * DEG_TO_RAD;
  const sinPhi = Math.sin(phi);
  out.x = sinPhi * Math.sin(theta);
  out.y = Math.cos(phi);
  out.z = sinPhi * Math.cos(theta);
}

/**
 * Snaps a world-space shadow focus point strictly onto the orthographic light-space
 * texel grid so moving the camera never causes shadow edges to shimmer or swim.
 * Zero heap allocations: writes directly into caller-provided `out`.
 */
export function snapShadowCameraToTexelGrid(
  input: ShadowSnapInput,
  out: ShadowSnapOutput
): ShadowSnapOutput {
  const {
    focusX,
    focusY,
    focusZ,
    sunDirX,
    sunDirY,
    sunDirZ,
    shadowExtent,
    shadowMapSize,
    sunDistance,
  } = input;

  // Normalize sun direction defensively
  const sLen = Math.hypot(sunDirX, sunDirY, sunDirZ) || 1;
  const szX = sunDirX / sLen;
  const szY = sunDirY / sLen;
  const szZ = sunDirZ / sLen;

  // Pick stable world-up reference (fallback to +Z only if sun is nearly straight overhead)
  const useFallbackUp = Math.abs(szY) > 0.995;
  const refUpX = 0;
  const refUpY = useFallbackUp ? 0 : 1;
  const refUpZ = useFallbackUp ? 1 : 0;

  // right = normalize(cross(refUp, sunDir))
  let rX = refUpY * szZ - refUpZ * szY;
  let rY = refUpZ * szX - refUpX * szZ;
  let rZ = refUpX * szY - refUpY * szX;
  const rLen = Math.hypot(rX, rY, rZ) || 1;
  rX /= rLen;
  rY /= rLen;
  rZ /= rLen;

  // up = cross(sunDir, right) (already unit length)
  const uX = szY * rZ - szZ * rY;
  const uY = szZ * rX - szX * rZ;
  const uZ = szX * rY - szY * rX;

  // World-space width/height covered by a single shadow-map texel
  const texelSize = (shadowExtent * 2) / Math.max(1, shadowMapSize);

  // Project focus into light-space basis (right, up, sunDir)
  const projRight = focusX * rX + focusY * rY + focusZ * rZ;
  const projUp = focusX * uX + focusY * uY + focusZ * uZ;
  const projDepth = focusX * szX + focusY * szY + focusZ * szZ;

  // Snap lateral (and depth) axes cleanly to exact integer multiples of texelSize
  const snappedRight = Math.round(projRight / texelSize) * texelSize;
  const snappedUp = Math.round(projUp / texelSize) * texelSize;
  const snappedDepth = Math.round(projDepth / texelSize) * texelSize;

  // Reconstruct snapped world target position
  const targetX = rX * snappedRight + uX * snappedUp + szX * snappedDepth;
  const targetY = rY * snappedRight + uY * snappedUp + szY * snappedDepth;
  const targetZ = rZ * snappedRight + uZ * snappedUp + szZ * snappedDepth;

  out.targetX = targetX;
  out.targetY = targetY;
  out.targetZ = targetZ;
  out.lightX = targetX + szX * sunDistance;
  out.lightY = targetY + szY * sunDistance;
  out.lightZ = targetZ + szZ * sunDistance;
  out.texelSize = texelSize;

  return out;
}
