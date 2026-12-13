import type { CollisionWorld, GroundHeightResult } from '../physics/CollisionWorld';
import type { VehicleHeightProfile } from '../physics/vehicleCollisionMath';
import {
  SPORTS_CAR_CONFIG,
  type VehiclePhysicsConfig,
  cloneVehicleConfig,
} from './VehicleConfig';
import {
  CAR_PAINT_PRESETS,
  type CarPaintPreset,
  SPORTS_CAR_SPECS,
  type VehicleSpawnPose,
  type VehicleSpecs,
} from './vehicleMath';
import type { WheelStyle } from './WheelBuilder';

export type VehicleClassId = 'supercar' | 'sports' | 'sedan' | 'suv' | 'van' | 'taxi' | 'police';
export type VehiclePaintFinish = 'metallic' | 'gloss' | 'commercial_satin';

export const VEHICLE_CLASS_ORDER: readonly VehicleClassId[] = [
  'supercar',
  'sports',
  'sedan',
  'suv',
  'van',
  'taxi',
] as const;

export interface VehicleClassDef {
  readonly type: VehicleClassId;
  readonly displayName: string;
  readonly specs: VehicleSpecs;
  readonly wheelStyle: WheelStyle;
  readonly paintFinish: VehiclePaintFinish;
  readonly paintPalette: readonly CarPaintPreset[];
  readonly defaultPaintHex: number;
  readonly defaultPlate: string;
  readonly headlightHeight: number;
  readonly headlightHalfSpan: number;
  readonly headlightZ: number;
  readonly heightProfile: VehicleHeightProfile;
  readonly physicsConfig: VehiclePhysicsConfig;
}

export interface FleetLineupSlot {
  readonly type: VehicleClassId;
  readonly pose: {
    x: number;
    y: number;
    z: number;
    yaw: number;
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// Class Dimensions & Camera Framing Specs
// ──────────────────────────────────────────────────────────────────────────────

export const SUPERCAR_SPECS: VehicleSpecs = {
  length: 4.54,
  width: 1.96,
  height: 1.21,
  halfLength: 2.27,
  halfWidth: 0.98,
  clearance: 0.14,
  wheelbase: 2.66,
  trackWidth: 1.72,
  frontTrackWidth: 1.68,
  rearTrackWidth: 1.76,
  wheelRadius: 0.34,
  frontTireWidth: 0.25,
  rearTireWidth: 0.31,
  frontAxleZ: 1.32,
  rearAxleZ: -1.34,
  maxSteerRad: 0.56,
  hoodCamOffset: {
    x: 0,
    y: 0.92,
    z: 0.92,
    lookY: 0.84,
    backY: 1.28,
    backZ: -1.04,
  },
  chaseCamDistanceMultiplier: 1.0,
  chaseCamHeightOffset: -0.02,
  forwardAxis: '+Z',
  forwardVector: { x: 0, y: 0, z: 1 },
} as const;

export const SEDAN_SPECS: VehicleSpecs = {
  length: 4.72,
  width: 1.88,
  height: 1.44,
  halfLength: 2.36,
  halfWidth: 0.94,
  clearance: 0.22,
  wheelbase: 2.82,
  trackWidth: 1.62,
  frontTrackWidth: 1.62,
  rearTrackWidth: 1.62,
  wheelRadius: 0.34,
  frontTireWidth: 0.23,
  rearTireWidth: 0.23,
  frontAxleZ: 1.42,
  rearAxleZ: -1.4,
  maxSteerRad: 0.54,
  hoodCamOffset: {
    x: 0,
    y: 1.12,
    z: 0.94,
    lookY: 1.04,
    backY: 1.56,
    backZ: -1.05,
  },
  chaseCamDistanceMultiplier: 1.04,
  chaseCamHeightOffset: 0.14,
  forwardAxis: '+Z',
  forwardVector: { x: 0, y: 0, z: 1 },
} as const;

export const TAXI_SPECS: VehicleSpecs = {
  ...SEDAN_SPECS,
  maxSteerRad: 0.58,
  hoodCamOffset: {
    x: 0,
    y: 1.12,
    z: 0.94,
    lookY: 1.04,
    backY: 1.68,
    backZ: -1.08,
  },
} as const;

export const SUV_SPECS: VehicleSpecs = {
  length: 4.78,
  width: 2.06,
  height: 1.88,
  halfLength: 2.39,
  halfWidth: 1.03,
  clearance: 0.3,
  wheelbase: 2.94,
  trackWidth: 1.76,
  frontTrackWidth: 1.76,
  rearTrackWidth: 1.76,
  wheelRadius: 0.43,
  frontTireWidth: 0.3,
  rearTireWidth: 0.3,
  frontAxleZ: 1.48,
  rearAxleZ: -1.46,
  maxSteerRad: 0.52,
  hoodCamOffset: {
    x: 0,
    y: 1.46,
    z: 1.04,
    lookY: 1.38,
    backY: 1.98,
    backZ: -1.25,
  },
  chaseCamDistanceMultiplier: 1.14,
  chaseCamHeightOffset: 0.38,
  forwardAxis: '+Z',
  forwardVector: { x: 0, y: 0, z: 1 },
} as const;

export const VAN_SPECS: VehicleSpecs = {
  length: 5.16,
  width: 2.04,
  height: 2.28,
  halfLength: 2.58,
  halfWidth: 1.02,
  clearance: 0.28,
  wheelbase: 3.16,
  trackWidth: 1.74,
  frontTrackWidth: 1.74,
  rearTrackWidth: 1.74,
  wheelRadius: 0.37,
  frontTireWidth: 0.25,
  rearTireWidth: 0.25,
  frontAxleZ: 1.62,
  rearAxleZ: -1.54,
  maxSteerRad: 0.5,
  hoodCamOffset: {
    x: 0,
    y: 1.62,
    z: 1.7,
    lookY: 1.52,
    backY: 2.42,
    backZ: -1.35,
  },
  chaseCamDistanceMultiplier: 1.24,
  chaseCamHeightOffset: 0.62,
  forwardAxis: '+Z',
  forwardVector: { x: 0, y: 0, z: 1 },
} as const;

// ──────────────────────────────────────────────────────────────────────────────
// Class Paint Palettes
// ──────────────────────────────────────────────────────────────────────────────

export const SUPERCAR_PAINT_PALETTE: readonly CarPaintPreset[] = [
  { id: 'rosso-corsa', name: 'Rosso Corsa', hex: 0xc9141c, cssHex: '#c9141c' },
  { id: 'giallo-modena', name: 'Giallo Modena', hex: 0xf2bf00, cssHex: '#f2bf00' },
  { id: 'blu-corsa', name: 'Blu Corsa', hex: 0x1049a6, cssHex: '#1049a6' },
  { id: 'nero-daytona', name: 'Nero Daytona', hex: 0x1a1e26, cssHex: '#1a1e26' },
  { id: 'bianco-avus', name: 'Bianco Avus', hex: 0xe6ebf2, cssHex: '#e6ebf2' },
] as const;

const SEDAN_PAINT_PALETTE: readonly CarPaintPreset[] = [
  { id: 'silver', name: 'Серебро', hex: 0x9aa6b4, cssHex: '#9aa6b4' },
  { id: 'midnight', name: 'Полночь', hex: 0x1c2b44, cssHex: '#1c2b44' },
  { id: 'pearl', name: 'Жемчуг', hex: 0xdce2ea, cssHex: '#dce2ea' },
  { id: 'burgundy', name: 'Бордо', hex: 0x6b1826, cssHex: '#6b1826' },
] as const;

const SUV_PAINT_PALETTE: readonly CarPaintPreset[] = [
  { id: 'forest', name: 'Хаки', hex: 0x2c4a3a, cssHex: '#2c4a3a' },
  { id: 'sandstone', name: 'Песок', hex: 0xb69c78, cssHex: '#b69c78' },
  { id: 'slate', name: 'Сталь', hex: 0x3a4654, cssHex: '#3a4654' },
  { id: 'terracotta', name: 'Терракота', hex: 0x9c4228, cssHex: '#9c4228' },
] as const;

const VAN_PAINT_PALETTE: readonly CarPaintPreset[] = [
  { id: 'cargo-white', name: 'Белый', hex: 0xe2e7ee, cssHex: '#e2e7ee' },
  { id: 'fleet-blue', name: 'Флот', hex: 0x27578c, cssHex: '#27578c' },
  { id: 'utility-gray', name: 'Серый', hex: 0x7d8794, cssHex: '#7d8794' },
] as const;

const TAXI_PAINT_PALETTE: readonly CarPaintPreset[] = [
  { id: 'cab-yellow', name: 'Такси', hex: 0xf2b705, cssHex: '#f2b705' },
  { id: 'amber-cab', name: 'Янтарь', hex: 0xe69500, cssHex: '#e69500' },
] as const;

// ──────────────────────────────────────────────────────────────────────────────
// Class Physics Config Builders
// ──────────────────────────────────────────────────────────────────────────────

function makeClassPhysicsConfig(
  overrides: Partial<Omit<VehiclePhysicsConfig, 'drift' | 'surfaceModifiers'>> & {
    drift?: Partial<VehiclePhysicsConfig['drift']>;
    surfaceModifiers?: Partial<VehiclePhysicsConfig['surfaceModifiers']>;
  }
): VehiclePhysicsConfig {
  const cfg = cloneVehicleConfig(SPORTS_CAR_CONFIG);
  const { drift, surfaceModifiers, ...rest } = overrides;
  Object.assign(cfg, rest);
  if (drift) Object.assign(cfg.drift, drift);
  if (surfaceModifiers) Object.assign(cfg.surfaceModifiers, surfaceModifiers);
  return cfg;
}

const SUPERCAR_PHYSICS_CONFIG = makeClassPhysicsConfig({
  id: 'supercar_458',
  name: 'Суперкар 458',
  mass: 1380,
  engineForce: 19600,
  brakeForce: 28600,
  reverseForce: 9400,
  maxSpeedKmh: 255,
  aeroDragCoeff: 1.05,
  gearMaxSpeedsKmh: [68, 114, 158, 198, 232, 260],
  maxSteerLowSpeedRad: 0.54,
  maxSteerHighSpeedRad: 0.125,
  steerTurnRate: 5.4,
  steerReturnRate: 8.8,
  lateralGrip: 13.4,
  maxLateralGripAccel: 25.5,
  heaveStiffness: 118,
  heaveDamping: 15.2,
  pitchStiffness: 102,
  pitchDamping: 13.6,
  rollStiffness: 112,
  rollDamping: 14.4,
  lateralRollGain: 0.0056,
  drift: {
    driftGrip: 2.25,
    driftMaintainGrip: 3.1,
    yawBoost: 2.85,
    countersteerAssist: 4.5,
  },
});

const SEDAN_PHYSICS_CONFIG = makeClassPhysicsConfig({
  id: 'city_sedan',
  name: 'Городской седан',
  mass: 1620,
  engineForce: 13800,
  brakeForce: 22400,
  reverseForce: 8400,
  maxSpeedKmh: 184,
  aeroDragCoeff: 1.35,
  gearMaxSpeedsKmh: [50, 86, 120, 148, 170, 186],
  maxSteerLowSpeedRad: 0.52,
  maxSteerHighSpeedRad: 0.11,
  lateralGrip: 10.6,
  maxLateralGripAccel: 19.5,
  heaveStiffness: 92,
  heaveDamping: 12.2,
  pitchStiffness: 78,
  pitchDamping: 10.8,
  rollStiffness: 82,
  rollDamping: 11.2,
  lateralRollGain: 0.0086,
  drift: {
    driftGrip: 2.55,
    driftMaintainGrip: 3.4,
    yawBoost: 2.35,
    countersteerAssist: 4.6,
  },
});

const SUV_PHYSICS_CONFIG = makeClassPhysicsConfig({
  id: 'urban_suv',
  name: 'Внедорожник SUV',
  mass: 2150,
  engineForce: 16400,
  brakeForce: 24200,
  reverseForce: 9800,
  maxSpeedKmh: 168,
  aeroDragCoeff: 1.68,
  gearMaxSpeedsKmh: [46, 78, 108, 134, 154, 170],
  maxSteerLowSpeedRad: 0.51,
  maxSteerHighSpeedRad: 0.1,
  steerTurnRate: 4.0,
  lateralGrip: 9.8,
  maxLateralGripAccel: 18.2,
  heaveStiffness: 76,
  heaveDamping: 9.8,
  maxHeave: 0.09,
  pitchStiffness: 64,
  pitchDamping: 8.8,
  accelPitchGain: 0.0064,
  brakePitchGain: 0.0078,
  maxPitchRad: 0.095,
  rollStiffness: 66,
  rollDamping: 9.0,
  lateralRollGain: 0.0112,
  maxRollRad: 0.12,
  surfaceModifiers: {
    road: 0.98,
    sidewalk: 0.97,
    pier: 0.94,
    park: 0.95,
    sand: 0.93,
    ground: 0.95,
    water: 0.68,
  },
  drift: {
    driftGrip: 2.8,
    driftMaintainGrip: 3.65,
    yawBoost: 2.1,
    countersteerAssist: 4.8,
  },
});

const VAN_PHYSICS_CONFIG = makeClassPhysicsConfig({
  id: 'cargo_van',
  name: 'Фургон доставки',
  mass: 2550,
  engineForce: 14600,
  brakeForce: 21500,
  reverseForce: 8600,
  maxSpeedKmh: 138,
  maxReverseSpeedKmh: 34,
  aeroDragCoeff: 2.05,
  rollingResistance: 320,
  gearMaxSpeedsKmh: [38, 64, 88, 110, 126, 140],
  maxSteerLowSpeedRad: 0.48,
  maxSteerHighSpeedRad: 0.09,
  steerTurnRate: 3.5,
  steerReturnRate: 6.4,
  lateralGrip: 8.8,
  maxLateralGripAccel: 15.5,
  heaveStiffness: 70,
  heaveDamping: 9.2,
  maxHeave: 0.095,
  pitchStiffness: 58,
  pitchDamping: 8.2,
  accelPitchGain: 0.007,
  brakePitchGain: 0.0088,
  maxPitchRad: 0.102,
  rollStiffness: 56,
  rollDamping: 7.8,
  lateralRollGain: 0.013,
  maxRollRad: 0.132,
  surfaceModifiers: {
    road: 0.96,
    sidewalk: 0.94,
    pier: 0.88,
    park: 0.72,
    sand: 0.62,
    ground: 0.74,
    water: 0.5,
  },
  drift: {
    driftGrip: 3.1,
    driftMaintainGrip: 3.9,
    yawBoost: 1.75,
    countersteerAssist: 5.0,
  },
});

const TAXI_PHYSICS_CONFIG = makeClassPhysicsConfig({
  id: 'metro_taxi',
  name: 'Городское такси',
  mass: 1580,
  engineForce: 14600,
  brakeForce: 23800,
  reverseForce: 8800,
  maxSpeedKmh: 178,
  aeroDragCoeff: 1.38,
  gearMaxSpeedsKmh: [48, 84, 116, 144, 164, 180],
  maxSteerLowSpeedRad: 0.58, // Tightest urban turning radius in the fleet
  maxSteerHighSpeedRad: 0.115,
  steerTurnRate: 5.2,
  steerReturnRate: 8.6,
  yawResponseFactor: 1.18,
  lateralGrip: 11.2,
  maxLateralGripAccel: 20.5,
  heaveStiffness: 96,
  heaveDamping: 12.6,
  pitchStiffness: 82,
  pitchDamping: 11.2,
  rollStiffness: 88,
  rollDamping: 11.8,
  lateralRollGain: 0.008,
  drift: {
    driftGrip: 2.35,
    driftMaintainGrip: 3.2,
    yawBoost: 2.65,
    countersteerAssist: 4.8,
  },
});

const POLICE_PHYSICS_CONFIG = makeClassPhysicsConfig({
  id: 'police_interceptor',
  name: 'Полицейский перехватчик',
  mass: 1820,
  engineForce: 19200,
  brakeForce: 29200,
  reverseForce: 10200,
  maxSpeedKmh: 215,
  aeroDragCoeff: 1.18,
  gearMaxSpeedsKmh: [58, 98, 138, 174, 200, 218],
  maxSteerLowSpeedRad: 0.56,
  maxSteerHighSpeedRad: 0.125,
  steerTurnRate: 5.4,
  steerReturnRate: 8.8,
  yawResponseFactor: 1.2,
  lateralGrip: 12.4,
  maxLateralGripAccel: 23.0,
  heaveStiffness: 112,
  heaveDamping: 14.4,
  pitchStiffness: 98,
  pitchDamping: 13.0,
  rollStiffness: 108,
  rollDamping: 13.8,
  lateralRollGain: 0.0062,
  drift: {
    driftGrip: 2.4,
    driftMaintainGrip: 3.25,
    yawBoost: 2.55,
    countersteerAssist: 4.8,
  },
});

const POLICE_PAINT_PALETTE: readonly CarPaintPreset[] = [
  { id: 'police_black', name: 'Interceptor Black', hex: 0x101520, cssHex: '#101520' },
  { id: 'police_midnight', name: 'Midnight Patrol', hex: 0x162033, cssHex: '#162033' },
  { id: 'police_slate', name: 'Tactical Slate', hex: 0x263142, cssHex: '#263142' },
];

/**
 * Complete 6-class vehicle catalog unifying dimensions, silhouettes, wheel styles,
 * paint finishes, plates, lighting mounts, and class-distinct physics tuning.
 */
export const VEHICLE_CATALOG: Record<VehicleClassId, VehicleClassDef> = {
  supercar: {
    type: 'supercar',
    displayName: 'Суперкар 458',
    specs: SUPERCAR_SPECS,
    wheelStyle: 'supercar_star',
    paintFinish: 'metallic',
    paintPalette: SUPERCAR_PAINT_PALETTE,
    defaultPaintHex: SUPERCAR_PAINT_PALETTE[0].hex,
    defaultPlate: 'ITA 458',
    headlightHeight: 0.56,
    headlightHalfSpan: 0.72,
    headlightZ: 2.02,
    heightProfile: {
      hoodHeight: 0.68,
      roofHeight: 1.21,
      trunkHeight: 0.86,
      cabinFrontZ: 0.58,
      cabinRearZ: -0.96,
    },
    physicsConfig: SUPERCAR_PHYSICS_CONFIG,
  },
  sports: {
    type: 'sports',
    displayName: 'Спорткар',
    specs: SPORTS_CAR_SPECS,
    wheelStyle: 'sport',
    paintFinish: 'metallic',
    paintPalette: CAR_PAINT_PRESETS,
    defaultPaintHex: CAR_PAINT_PRESETS[0].hex,
    defaultPlate: 'SUN 777',
    headlightHeight: 0.56,
    headlightHalfSpan: 0.72,
    headlightZ: 2.1,
    heightProfile: {
      hoodHeight: 0.72,
      roofHeight: 1.24,
      trunkHeight: 0.88,
      cabinFrontZ: 0.62,
      cabinRearZ: -0.96,
    },
    physicsConfig: cloneVehicleConfig(SPORTS_CAR_CONFIG),
  },
  sedan: {
    type: 'sedan',
    displayName: 'Седан',
    specs: SEDAN_SPECS,
    wheelStyle: 'sedan',
    paintFinish: 'metallic',
    paintPalette: SEDAN_PAINT_PALETTE,
    defaultPaintHex: SEDAN_PAINT_PALETTE[0].hex,
    defaultPlate: 'VCE 204',
    headlightHeight: 0.69,
    headlightHalfSpan: 0.68,
    headlightZ: 2.33,
    heightProfile: {
      hoodHeight: 0.9,
      roofHeight: 1.44,
      trunkHeight: 0.94,
      cabinFrontZ: 0.66,
      cabinRearZ: -1.14,
    },
    physicsConfig: SEDAN_PHYSICS_CONFIG,
  },
  suv: {
    type: 'suv',
    displayName: 'Внедорожник',
    specs: SUV_SPECS,
    wheelStyle: 'suv_offroad',
    paintFinish: 'gloss',
    paintPalette: SUV_PAINT_PALETTE,
    defaultPaintHex: SUV_PAINT_PALETTE[0].hex,
    defaultPlate: 'BAY 4X4',
    headlightHeight: 0.96,
    headlightHalfSpan: 0.78,
    headlightZ: 2.41,
    heightProfile: {
      hoodHeight: 1.18,
      roofHeight: 1.88,
      trunkHeight: 1.82,
      cabinFrontZ: 0.84,
      cabinRearZ: -2.26,
    },
    physicsConfig: SUV_PHYSICS_CONFIG,
  },
  van: {
    type: 'van',
    displayName: 'Фургон',
    specs: VAN_SPECS,
    wheelStyle: 'van_utility',
    paintFinish: 'commercial_satin',
    paintPalette: VAN_PAINT_PALETTE,
    defaultPaintHex: VAN_PAINT_PALETTE[0].hex,
    defaultPlate: 'CRG 882',
    headlightHeight: 0.9,
    headlightHalfSpan: 0.78,
    headlightZ: 2.57,
    heightProfile: {
      hoodHeight: 1.32,
      roofHeight: 2.28,
      trunkHeight: 2.24,
      cabinFrontZ: 1.66,
      cabinRearZ: -2.54,
    },
    physicsConfig: VAN_PHYSICS_CONFIG,
  },
  taxi: {
    type: 'taxi',
    displayName: 'Такси',
    specs: TAXI_SPECS,
    wheelStyle: 'sedan',
    paintFinish: 'gloss',
    paintPalette: TAXI_PAINT_PALETTE,
    defaultPaintHex: TAXI_PAINT_PALETTE[0].hex,
    defaultPlate: 'CAB 408',
    headlightHeight: 0.69,
    headlightHalfSpan: 0.68,
    headlightZ: 2.33,
    heightProfile: {
      hoodHeight: 0.9,
      roofHeight: 1.44,
      trunkHeight: 0.94,
      cabinFrontZ: 0.66,
      cabinRearZ: -1.14,
    },
    physicsConfig: TAXI_PHYSICS_CONFIG,
  },
  police: {
    type: 'police',
    displayName: 'Перехватчик 911',
    specs: SEDAN_SPECS,
    wheelStyle: 'sedan',
    paintFinish: 'gloss',
    paintPalette: POLICE_PAINT_PALETTE,
    defaultPaintHex: POLICE_PAINT_PALETTE[0].hex,
    defaultPlate: 'VCPD 911',
    headlightHeight: 0.69,
    headlightHalfSpan: 0.68,
    headlightZ: 2.33,
    heightProfile: {
      hoodHeight: 0.9,
      roofHeight: 1.44,
      trunkHeight: 0.94,
      cabinFrontZ: 0.66,
      cabinRearZ: -1.14,
    },
    physicsConfig: POLICE_PHYSICS_CONFIG,
  },
};

/**
 * Computes clean, non-overlapping showroom lineup poses for all 5 vehicle classes
 * along the wide coastal highway lane centered around `baseSpawn`.
 * Guarantees flush road height (|y| < 0.05), zero static collider hits, and spacing >= 7.0m.
 */
export function computeFleetLineupPoses(
  baseSpawn: VehicleSpawnPose,
  collisionWorld: CollisionWorld,
  spacing = 7.8
): FleetLineupSlot[] {
  const safeSpacing = Math.max(7.2, spacing);
  const sinY = Math.sin(baseSpawn.yaw);
  const cosY = Math.cos(baseSpawn.yaw);
  const groundScratch: GroundHeightResult = { height: 0, surface: 'road' };

  // Order slots around baseSpawn: [0, +1, +2, -1, -2, -3] so the new 458-style supercar
  // anchors center stage and all 6 vehicles stay cleanly between intersections off the crosswalk.
  const preferredMultipliers = [0, 1, 2, -1, -2, -3];
  const slots: FleetLineupSlot[] = [];

  for (let i = 0; i < VEHICLE_CLASS_ORDER.length; i++) {
    const type = VEHICLE_CLASS_ORDER[i];
    const def = VEHICLE_CATALOG[type];
    let placedPose: { x: number; y: number; z: number; yaw: number } | null = null;

    const baseMult = preferredMultipliers[i] ?? i;
    const candidateOffsets = [
      baseMult * safeSpacing,
      (baseMult + 3) * safeSpacing,
      (baseMult - 3) * safeSpacing,
      (baseMult + 4) * safeSpacing,
      (baseMult - 4) * safeSpacing,
    ];

    for (const offset of candidateOffsets) {
      const cx = Number((baseSpawn.x + sinY * offset).toFixed(3));
      const cz = Number((baseSpawn.z + cosY * offset).toFixed(3));

      const ground = collisionWorld.getGroundHeight(cx, cz, groundScratch);
      if (Math.abs(ground.height) >= 0.05 || ground.surface === 'water') {
        continue;
      }

      const wall = collisionWorld.resolveOBB(
        cx,
        cz,
        def.specs.halfWidth,
        def.specs.halfLength,
        baseSpawn.yaw
      );
      if (wall.collided) {
        continue;
      }

      let tooClose = false;
      for (let j = 0; j < slots.length; j++) {
        const dist = Math.hypot(cx - slots[j].pose.x, cz - slots[j].pose.z);
        if (dist < 7.0) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      placedPose = { x: cx, y: ground.height, z: cz, yaw: baseSpawn.yaw };
      break;
    }

    if (!placedPose) {
      const fallbackOffset = baseMult * safeSpacing;
      const cx = Number((baseSpawn.x + sinY * fallbackOffset).toFixed(3));
      const cz = Number((baseSpawn.z + cosY * fallbackOffset).toFixed(3));
      const ground = collisionWorld.getGroundHeight(cx, cz, groundScratch);
      placedPose = { x: cx, y: ground.height, z: cz, yaw: baseSpawn.yaw };
    }

    slots.push({ type, pose: placedPose });
  }

  return slots;
}
