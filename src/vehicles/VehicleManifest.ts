import {
  SUPERCAR_PAINT_PALETTE,
  VEHICLE_CATALOG,
  type VehicleClassId,
} from './VehicleCatalog';
import { CAR_PAINT_PRESETS, type CarPaintPreset } from './vehicleMath';

export interface RaycastSuspensionSpec {
  readonly suspensionStiffness: number; // 30..44
  readonly suspensionRestLength: number; // 0.30..0.44 m
  readonly maxSuspensionTravel: number; // ~0.26..0.32 m
  readonly dampingRelaxation: number; // ~2.2..2.8
  readonly dampingCompression: number; // ~3.8..4.6
  readonly maxSuspensionForce: number; // 100000..130000 N
  readonly rollInfluence: number; // 0.08..0.15 (critical anti-flip)
  readonly antiRollStiffness: number; // N per normalized axle travel diff (anti-roll sway bar)
  readonly frictionSlip: number; // 2.8..3.4 front/reference normal cornering grip
  readonly rearFrictionSlip: number; // 2.65..3.10 baseline rear axle grip (planted, never icy)
  readonly driftRearFrictionSlip: number; // 0.85..1.18 handbrake drift rear grip
  readonly customSlidingRotationalSpeed: number;
}

export interface RaycastDrivetrainSpec {
  readonly mass: number; // 1380..2550 kg
  readonly maxEngineForce: number; // N total drive force budget
  readonly maxBrakeForce: number; // N per wheel brake force
  readonly reverseEngineForce: number; // N reverse total budget
  readonly handbrakeRearBrakeForce: number; // N moderate rear brake during drift
  readonly maxSpeedKmh: number;
  readonly maxReverseSpeedKmh: number;
  readonly maxSteerLowSpeedRad: number;
  readonly maxSteerHighSpeedRad: number;
  readonly steerResponseRate: number;
  readonly driveType: 'RWD' | 'AWD' | 'FWD';
  readonly linearDamping: number;
  readonly angularDamping: number;
  readonly aeroDragCoeff: number;
}

export interface VehicleOpticsMount {
  readonly headlightPositions: readonly [readonly [number, number, number], readonly [number, number, number]];
  readonly taillightPositions: readonly [readonly [number, number, number], readonly [number, number, number]];
  readonly reversePositions: readonly [readonly [number, number, number], readonly [number, number, number]];
  readonly turnFrontPositions: readonly [readonly [number, number, number], readonly [number, number, number]];
  readonly turnRearPositions: readonly [readonly [number, number, number], readonly [number, number, number]];
  readonly headlightSize: readonly [number, number, number];
  readonly taillightSize: readonly [number, number, number];
}

export interface VehicleManifestEntry {
  readonly id: string;
  readonly vehicleClass: VehicleClassId;
  readonly displayName: string;
  /** Optional GLB URLs (empty by default: all 6 vehicles are built 100% in-house in pure Three.js). */
  readonly modelUrls: readonly string[];
  /** Optional local public path if a custom user .glb override is ever dropped in. */
  readonly localOverridePath: string;
  /** Yaw rotation applied during normalization so any optional model faces +Z. */
  readonly modelYawOffsetRad: number;
  /** Real-world target dimensions in meters. */
  readonly targetLength: number;
  readonly targetWidth: number;
  readonly targetHeight: number;
  /** Chassis physics box half-extents (meters) & upward shape offset (lowers effective CoM!). */
  readonly chassisHalfExtents: readonly [number, number, number];
  readonly chassisComOffsetY: number;
  /** Visual offset applied to chassis mesh relative to CANNON.Body center so tires sit flush on y = 0. */
  readonly visualOffsetY: number;
  /** Wheel layout matching each procedural rig's exact axle & track dimensions. */
  readonly wheelRadius: number;
  readonly frontAxleZ: number;
  readonly rearAxleZ: number;
  readonly frontHalfTrack: number;
  readonly rearHalfTrack: number;
  readonly wheelConnectionY: number;
  readonly defaultPaintHex: number;
  readonly paintPalette: readonly CarPaintPreset[];
  readonly suspension: RaycastSuspensionSpec;
  readonly drivetrain: RaycastDrivetrainSpec;
  readonly optics: VehicleOpticsMount;
}

export const DRACO_DECODER_URL =
  'https://www.gstatic.com/draco/versioned/decoders/1.5.7/';

/**
 * Complete 6-vehicle custom procedural fleet manifest powered by real 3D cannon-es RaycastVehicle physics.
 * Zero external .glb downloads — all 6 vehicles (the new 458-inspired Supercar + all 5 upgraded
 * returning vehicles: Sports GT, Sedan, SUV, Cargo Van, and Metro Taxi) render instantaneously on frame 1.
 */
export const VEHICLE_MANIFEST: Record<string, VehicleManifestEntry> = {
  supercar_458: {
    id: 'supercar_458',
    vehicleClass: 'supercar',
    displayName: 'Суперкар 458',
    modelUrls: [],
    localOverridePath: '/models/supercar_458.glb',
    modelYawOffsetRad: 0,
    targetLength: 4.54,
    targetWidth: 1.96,
    targetHeight: 1.21,
    chassisHalfExtents: [0.94, 0.34, 2.2],
    chassisComOffsetY: 0.28,
    visualOffsetY: -0.44,
    wheelRadius: 0.34,
    frontAxleZ: 1.32,
    rearAxleZ: -1.34,
    frontHalfTrack: 0.84,
    rearHalfTrack: 0.88,
    wheelConnectionY: 0.14,
    defaultPaintHex: SUPERCAR_PAINT_PALETTE[0].hex, // Iconic Rosso Corsa
    paintPalette: SUPERCAR_PAINT_PALETTE,
    suspension: {
      suspensionStiffness: 42,
      suspensionRestLength: 0.33,
      maxSuspensionTravel: 0.26,
      dampingRelaxation: 2.7,
      dampingCompression: 4.5,
      maxSuspensionForce: 105000,
      rollInfluence: 0.085,
      antiRollStiffness: 6200,
      frictionSlip: 3.35,
      rearFrictionSlip: 3.05,
      driftRearFrictionSlip: 0.94,
      customSlidingRotationalSpeed: -32,
    },
    drivetrain: {
      mass: 1380,
      maxEngineForce: 11800,
      maxBrakeForce: 78,
      reverseEngineForce: 5400,
      handbrakeRearBrakeForce: 28,
      maxSpeedKmh: 235,
      maxReverseSpeedKmh: 46,
      maxSteerLowSpeedRad: 0.54,
      maxSteerHighSpeedRad: 0.125,
      steerResponseRate: 7.2,
      driveType: 'RWD',
      linearDamping: 0.02,
      angularDamping: 0.28,
      aeroDragCoeff: 0.36,
    },
    optics: {
      headlightPositions: [
        [0.72, 0.56, 2.02],
        [-0.72, 0.56, 2.02],
      ],
      taillightPositions: [
        [0.64, 0.72, -2.23],
        [-0.64, 0.72, -2.23],
      ],
      reversePositions: [
        [0.34, 0.65, -2.23],
        [-0.34, 0.65, -2.23],
      ],
      turnFrontPositions: [
        [0.76, 0.52, 2.08],
        [-0.76, 0.52, 2.08],
      ],
      turnRearPositions: [
        [0.8, 0.71, -2.23],
        [-0.8, 0.71, -2.23],
      ],
      headlightSize: [0.22, 0.08, 0.08],
      taillightSize: [0.16, 0.16, 0.06],
    },
  },

  sports_gt: {
    id: 'sports_gt',
    vehicleClass: 'sports',
    displayName: 'Спорткар GT',
    modelUrls: [],
    localOverridePath: '/models/sports_gt.glb',
    modelYawOffsetRad: 0,
    targetLength: 4.5,
    targetWidth: 1.98,
    targetHeight: 1.24,
    chassisHalfExtents: [0.95, 0.35, 2.18],
    chassisComOffsetY: 0.28,
    visualOffsetY: -0.45,
    wheelRadius: 0.35,
    frontAxleZ: 1.33,
    rearAxleZ: -1.33,
    frontHalfTrack: 0.84,
    rearHalfTrack: 0.86,
    wheelConnectionY: 0.14,
    defaultPaintHex: CAR_PAINT_PRESETS[1].hex, // Deep Cobalt Blue metallic next to Rosso Corsa 458
    paintPalette: CAR_PAINT_PRESETS,
    suspension: {
      suspensionStiffness: 39,
      suspensionRestLength: 0.34,
      maxSuspensionTravel: 0.28,
      dampingRelaxation: 2.6,
      dampingCompression: 4.3,
      maxSuspensionForce: 100000,
      rollInfluence: 0.095,
      antiRollStiffness: 5500,
      frictionSlip: 3.2,
      rearFrictionSlip: 2.92,
      driftRearFrictionSlip: 0.96,
      customSlidingRotationalSpeed: -30,
    },
    drivetrain: {
      mass: 1440,
      maxEngineForce: 10900,
      maxBrakeForce: 74,
      reverseEngineForce: 5200,
      handbrakeRearBrakeForce: 28,
      maxSpeedKmh: 225,
      maxReverseSpeedKmh: 45,
      maxSteerLowSpeedRad: 0.54,
      maxSteerHighSpeedRad: 0.12,
      steerResponseRate: 6.8,
      driveType: 'RWD',
      linearDamping: 0.02,
      angularDamping: 0.28,
      aeroDragCoeff: 0.39,
    },
    optics: {
      headlightPositions: [
        [0.72, 0.56, 2.1],
        [-0.72, 0.56, 2.1],
      ],
      taillightPositions: [
        [0.74, 0.66, -2.24],
        [-0.74, 0.66, -2.24],
      ],
      reversePositions: [
        [0.44, 0.6, -2.25],
        [-0.44, 0.6, -2.25],
      ],
      turnFrontPositions: [
        [0.84, 0.47, 2.09],
        [-0.84, 0.47, 2.09],
      ],
      turnRearPositions: [
        [0.76, 0.6, -2.25],
        [-0.76, 0.6, -2.25],
      ],
      headlightSize: [0.24, 0.08, 0.08],
      taillightSize: [0.3, 0.08, 0.06],
    },
  },

  city_sedan: {
    id: 'city_sedan',
    vehicleClass: 'sedan',
    displayName: 'Городской седан',
    modelUrls: [],
    localOverridePath: '/models/sedan.glb',
    modelYawOffsetRad: 0,
    targetLength: 4.72,
    targetWidth: 1.88,
    targetHeight: 1.44,
    chassisHalfExtents: [0.91, 0.38, 2.28],
    chassisComOffsetY: 0.28,
    visualOffsetY: -0.48,
    wheelRadius: 0.34,
    frontAxleZ: 1.42,
    rearAxleZ: -1.4,
    frontHalfTrack: 0.81,
    rearHalfTrack: 0.81,
    wheelConnectionY: 0.14,
    defaultPaintHex: VEHICLE_CATALOG.sedan.defaultPaintHex,
    paintPalette: VEHICLE_CATALOG.sedan.paintPalette,
    suspension: {
      suspensionStiffness: 35,
      suspensionRestLength: 0.36,
      maxSuspensionTravel: 0.28,
      dampingRelaxation: 2.5,
      dampingCompression: 4.1,
      maxSuspensionForce: 100000,
      rollInfluence: 0.105,
      antiRollStiffness: 4400,
      frictionSlip: 3.05,
      rearFrictionSlip: 2.85,
      driftRearFrictionSlip: 1.02,
      customSlidingRotationalSpeed: -30,
    },
    drivetrain: {
      mass: 1620,
      maxEngineForce: 9800,
      maxBrakeForce: 70,
      reverseEngineForce: 4800,
      handbrakeRearBrakeForce: 28,
      maxSpeedKmh: 180,
      maxReverseSpeedKmh: 44,
      maxSteerLowSpeedRad: 0.53,
      maxSteerHighSpeedRad: 0.115,
      steerResponseRate: 6.2,
      driveType: 'AWD',
      linearDamping: 0.025,
      angularDamping: 0.3,
      aeroDragCoeff: 0.45,
    },
    optics: {
      headlightPositions: [
        [0.68, 0.69, 2.33],
        [-0.68, 0.69, 2.33],
      ],
      taillightPositions: [
        [0.68, 0.78, -2.35],
        [-0.68, 0.78, -2.35],
      ],
      reversePositions: [
        [0.56, 0.71, -2.36],
        [-0.56, 0.71, -2.36],
      ],
      turnFrontPositions: [
        [0.84, 0.65, 2.32],
        [-0.84, 0.65, 2.32],
      ],
      turnRearPositions: [
        [0.8, 0.71, -2.36],
        [-0.8, 0.71, -2.36],
      ],
      headlightSize: [0.22, 0.1, 0.06],
      taillightSize: [0.24, 0.12, 0.06],
    },
  },

  urban_suv: {
    id: 'urban_suv',
    vehicleClass: 'suv',
    displayName: 'Внедорожник SUV',
    modelUrls: [],
    localOverridePath: '/models/suv.glb',
    modelYawOffsetRad: 0,
    targetLength: 4.78,
    targetWidth: 2.06,
    targetHeight: 1.88,
    chassisHalfExtents: [0.99, 0.46, 2.3],
    chassisComOffsetY: 0.34,
    visualOffsetY: -0.58,
    wheelRadius: 0.43,
    frontAxleZ: 1.48,
    rearAxleZ: -1.46,
    frontHalfTrack: 0.88,
    rearHalfTrack: 0.88,
    wheelConnectionY: 0.16,
    defaultPaintHex: VEHICLE_CATALOG.suv.defaultPaintHex,
    paintPalette: VEHICLE_CATALOG.suv.paintPalette,
    suspension: {
      suspensionStiffness: 32,
      suspensionRestLength: 0.42,
      maxSuspensionTravel: 0.3,
      dampingRelaxation: 2.3,
      dampingCompression: 3.9,
      maxSuspensionForce: 120000,
      rollInfluence: 0.125,
      antiRollStiffness: 4200,
      frictionSlip: 2.95,
      rearFrictionSlip: 2.78,
      driftRearFrictionSlip: 1.12,
      customSlidingRotationalSpeed: -28,
    },
    drivetrain: {
      mass: 2150,
      maxEngineForce: 12200,
      maxBrakeForce: 78,
      reverseEngineForce: 6000,
      handbrakeRearBrakeForce: 34,
      maxSpeedKmh: 165,
      maxReverseSpeedKmh: 40,
      maxSteerLowSpeedRad: 0.52,
      maxSteerHighSpeedRad: 0.11,
      steerResponseRate: 5.4,
      driveType: 'AWD',
      linearDamping: 0.03,
      angularDamping: 0.34,
      aeroDragCoeff: 0.58,
    },
    optics: {
      headlightPositions: [
        [0.78, 0.96, 2.41],
        [-0.78, 0.96, 2.41],
      ],
      taillightPositions: [
        [0.88, 1.04, -2.4],
        [-0.88, 1.04, -2.4],
      ],
      reversePositions: [
        [0.88, 0.83, -2.4],
        [-0.88, 0.83, -2.4],
      ],
      turnFrontPositions: [
        [0.92, 0.86, 2.4],
        [-0.92, 0.86, 2.4],
      ],
      turnRearPositions: [
        [0.88, 0.92, -2.4],
        [-0.88, 0.92, -2.4],
      ],
      headlightSize: [0.24, 0.12, 0.06],
      taillightSize: [0.22, 0.24, 0.06],
    },
  },

  cargo_van: {
    id: 'cargo_van',
    vehicleClass: 'van',
    displayName: 'Фургон доставки',
    modelUrls: [],
    localOverridePath: '/models/van.glb',
    modelYawOffsetRad: 0,
    targetLength: 5.16,
    targetWidth: 2.04,
    targetHeight: 2.28,
    chassisHalfExtents: [0.98, 0.56, 2.48],
    chassisComOffsetY: 0.42,
    visualOffsetY: -0.62,
    wheelRadius: 0.37,
    frontAxleZ: 1.62,
    rearAxleZ: -1.54,
    frontHalfTrack: 0.87,
    rearHalfTrack: 0.87,
    wheelConnectionY: 0.16,
    defaultPaintHex: VEHICLE_CATALOG.van.defaultPaintHex,
    paintPalette: VEHICLE_CATALOG.van.paintPalette,
    suspension: {
      suspensionStiffness: 31,
      suspensionRestLength: 0.4,
      maxSuspensionTravel: 0.3,
      dampingRelaxation: 2.2,
      dampingCompression: 3.8,
      maxSuspensionForce: 130000,
      rollInfluence: 0.13,
      antiRollStiffness: 4000,
      frictionSlip: 2.8,
      rearFrictionSlip: 2.68,
      driftRearFrictionSlip: 1.18,
      customSlidingRotationalSpeed: -26,
    },
    drivetrain: {
      mass: 2550,
      maxEngineForce: 11600,
      maxBrakeForce: 76,
      reverseEngineForce: 5400,
      handbrakeRearBrakeForce: 36,
      maxSpeedKmh: 140,
      maxReverseSpeedKmh: 35,
      maxSteerLowSpeedRad: 0.52,
      maxSteerHighSpeedRad: 0.11,
      steerResponseRate: 4.8,
      driveType: 'RWD',
      linearDamping: 0.035,
      angularDamping: 0.36,
      aeroDragCoeff: 0.72,
    },
    optics: {
      headlightPositions: [
        [0.78, 0.9, 2.57],
        [-0.78, 0.9, 2.57],
      ],
      taillightPositions: [
        [0.9, 1.28, -2.61],
        [-0.9, 1.28, -2.61],
      ],
      reversePositions: [
        [0.9, 0.96, -2.61],
        [-0.9, 0.96, -2.61],
      ],
      turnFrontPositions: [
        [0.9, 0.8, 2.56],
        [-0.9, 0.8, 2.56],
      ],
      turnRearPositions: [
        [0.9, 1.07, -2.61],
        [-0.9, 1.07, -2.61],
      ],
      headlightSize: [0.24, 0.12, 0.06],
      taillightSize: [0.16, 0.34, 0.06],
    },
  },

  metro_taxi: {
    id: 'metro_taxi',
    vehicleClass: 'taxi',
    displayName: 'Городское такси',
    modelUrls: [],
    localOverridePath: '/models/taxi.glb',
    modelYawOffsetRad: 0,
    targetLength: 4.72,
    targetWidth: 1.88,
    targetHeight: 1.44,
    chassisHalfExtents: [0.91, 0.38, 2.28],
    chassisComOffsetY: 0.28,
    visualOffsetY: -0.48,
    wheelRadius: 0.34,
    frontAxleZ: 1.42,
    rearAxleZ: -1.4,
    frontHalfTrack: 0.81,
    rearHalfTrack: 0.81,
    wheelConnectionY: 0.14,
    defaultPaintHex: VEHICLE_CATALOG.taxi.defaultPaintHex,
    paintPalette: VEHICLE_CATALOG.taxi.paintPalette,
    suspension: {
      suspensionStiffness: 36,
      suspensionRestLength: 0.35,
      maxSuspensionTravel: 0.28,
      dampingRelaxation: 2.5,
      dampingCompression: 4.2,
      maxSuspensionForce: 100000,
      rollInfluence: 0.105,
      antiRollStiffness: 4400,
      frictionSlip: 3.05,
      rearFrictionSlip: 2.85,
      driftRearFrictionSlip: 0.98,
      customSlidingRotationalSpeed: -30,
    },
    drivetrain: {
      mass: 1580,
      maxEngineForce: 9600,
      maxBrakeForce: 70,
      reverseEngineForce: 4600,
      handbrakeRearBrakeForce: 26,
      maxSpeedKmh: 180,
      maxReverseSpeedKmh: 43,
      maxSteerLowSpeedRad: 0.56,
      maxSteerHighSpeedRad: 0.12,
      steerResponseRate: 6.6,
      driveType: 'FWD',
      linearDamping: 0.025,
      angularDamping: 0.3,
      aeroDragCoeff: 0.46,
    },
    optics: {
      headlightPositions: [
        [0.68, 0.69, 2.33],
        [-0.68, 0.69, 2.33],
      ],
      taillightPositions: [
        [0.72, 0.76, -2.33],
        [-0.72, 0.76, -2.33],
      ],
      reversePositions: [
        [0.52, 0.74, -2.34],
        [-0.52, 0.74, -2.34],
      ],
      turnFrontPositions: [
        [0.78, 0.68, 2.28],
        [-0.78, 0.68, 2.28],
      ],
      turnRearPositions: [
        [0.8, 0.75, -2.3],
        [-0.8, 0.75, -2.3],
      ],
      headlightSize: [0.22, 0.1, 0.06],
      taillightSize: [0.22, 0.14, 0.06],
    },
  },

  police_interceptor: {
    id: 'police_interceptor',
    vehicleClass: 'police',
    displayName: 'Полицейский перехватчик',
    modelUrls: [],
    localOverridePath: '/models/police_interceptor.glb',
    modelYawOffsetRad: 0,
    targetLength: 4.78,
    targetWidth: 1.92,
    targetHeight: 1.44,
    chassisHalfExtents: [0.93, 0.38, 2.32],
    chassisComOffsetY: 0.24, // Lower center of gravity for high-speed PIT & corner stability
    visualOffsetY: -0.46,
    wheelRadius: 0.35,
    frontAxleZ: 1.42,
    rearAxleZ: -1.4,
    frontHalfTrack: 0.82,
    rearHalfTrack: 0.82,
    wheelConnectionY: 0.14,
    defaultPaintHex: VEHICLE_CATALOG.police.defaultPaintHex,
    paintPalette: VEHICLE_CATALOG.police.paintPalette,
    suspension: {
      suspensionStiffness: 42,
      suspensionRestLength: 0.35,
      maxSuspensionTravel: 0.27,
      dampingRelaxation: 2.7,
      dampingCompression: 4.5,
      maxSuspensionForce: 120000,
      rollInfluence: 0.085,
      antiRollStiffness: 8800, // Heavy pursuit anti-roll bar prevents flipping in tight turns
      frictionSlip: 3.25,
      rearFrictionSlip: 3.05,
      driftRearFrictionSlip: 1.08,
      customSlidingRotationalSpeed: -30,
    },
    drivetrain: {
      mass: 1820,
      maxEngineForce: 13800,
      maxBrakeForce: 92,
      reverseEngineForce: 6200,
      handbrakeRearBrakeForce: 34,
      maxSpeedKmh: 215,
      maxReverseSpeedKmh: 52,
      maxSteerLowSpeedRad: 0.56,
      maxSteerHighSpeedRad: 0.125,
      steerResponseRate: 7.4,
      driveType: 'AWD',
      linearDamping: 0.02,
      angularDamping: 0.34,
      aeroDragCoeff: 0.38,
    },
    optics: {
      headlightPositions: [
        [0.68, 0.69, 2.33],
        [-0.68, 0.69, 2.33],
      ],
      taillightPositions: [
        [0.68, 0.78, -2.35],
        [-0.68, 0.78, -2.35],
      ],
      reversePositions: [
        [0.56, 0.71, -2.36],
        [-0.56, 0.71, -2.36],
      ],
      turnFrontPositions: [
        [0.84, 0.65, 2.32],
        [-0.84, 0.65, 2.32],
      ],
      turnRearPositions: [
        [0.8, 0.71, -2.36],
        [-0.8, 0.71, -2.36],
      ],
      headlightSize: [0.22, 0.1, 0.06],
      taillightSize: [0.24, 0.12, 0.06],
    },
  },
};

export const DEFAULT_FLEET_MANIFEST_IDS: readonly string[] = [
  'supercar_458',
  'sports_gt',
  'city_sedan',
  'urban_suv',
  'cargo_van',
  'metro_taxi',
] as const;

export const GARAGE_MANIFEST_IDS: readonly string[] = [
  'supercar_458',
  'sports_gt',
  'police_interceptor',
  'city_sedan',
  'urban_suv',
  'cargo_van',
  'metro_taxi',
] as const;

export function getManifestForClass(vehicleClass: VehicleClassId): VehicleManifestEntry {
  for (const key of Object.keys(VEHICLE_MANIFEST)) {
    const entry = VEHICLE_MANIFEST[key];
    if (entry.vehicleClass === vehicleClass) {
      return entry;
    }
  }
  return VEHICLE_MANIFEST.supercar_458;
}
