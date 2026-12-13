/**
 * Pure vehicle physics configuration objects (clean data-only definitions).
 * Designed for runtime tuning (Step 14 Dev Panel) and future vehicle classes (Step 18).
 */

export interface VehiclePhysicsConfig {
  readonly id: string;
  readonly name: string;

  // Mass & Longitudinal Dynamics
  mass: number; // kg
  engineForce: number; // peak drive force in 1st gear (N)
  brakeForce: number; // max service braking force (N)
  reverseForce: number; // reverse drive force (N)
  maxSpeedKmh: number; // target top forward speed (km/h)
  maxReverseSpeedKmh: number; // target top reverse speed (km/h)

  // Aerodynamic & Rolling Resistance
  aeroDragCoeff: number; // N / (m/s)^2 (quadratic drag ~ v^2)
  linearDragCoeff: number; // N / (m/s) (drivetrain + tire speed drag)
  rollingResistance: number; // N (base tire rolling friction while moving)
  coastEngineBrake: number; // N (subtle engine braking off throttle)

  // 6-Speed Automatic Transmission (R / N / 1..6)
  gearRatios: readonly [number, number, number, number, number, number];
  gearTorqueMultipliers: readonly [number, number, number, number, number, number];
  gearMaxSpeedsKmh: readonly [number, number, number, number, number, number];
  idleRpm: number; // 0..1
  shiftUpRpm: number; // 0..1
  shiftDownRpm: number; // 0..1
  shiftDurationSec: number; // brief torque/RPM dip on upshift

  // Speed-Sensitive Steering
  maxSteerLowSpeedRad: number; // rad (~28.6 deg) at low speed
  maxSteerHighSpeedRad: number; // rad (~6.6 deg) at highway speed
  steerHighSpeedKmh: number; // km/h where high-speed steer limit is reached
  steerTurnRate: number; // rad/s input turn speed at low speed
  steerReturnRate: number; // rad/s crisp self-centering return rate
  steerHighSpeedRateScale: number; // multiplier on steerTurnRate at high speed
  yawResponseFactor: number; // arcade-realistic bicycle yaw gain

  // Lateral Tire Grip & Front/Rear Balance
  lateralGrip: number; // baseline front/overall asphalt grip
  rearGripBalance: number; // rear axle grip ratio relative to front (0.72..1.10)
  maxLateralGripAccel: number; // m/s^2 max lateral cornering force

  // Step 13: Handbrake Drift & Burnout Dynamics
  drift: VehicleDriftConfig;
  surfaceModifiers: SurfaceGripModifiers;

  // Anti-Roll Sway Bar (physical cannon-es roll resistance)
  antiRollStiffness: number; // N per normalized axle compression diff (2000..9000)

  // Spring-Damper Ground Following & Visual Chassis Suspension
  groundSpringStiffness: number;
  groundSpringDamping: number;
  heaveStiffness: number;
  heaveDamping: number;
  maxHeave: number; // m
  rideHeightOffset: number; // m visual chassis clearance offset (-0.08..+0.12)
  pitchStiffness: number;
  pitchDamping: number;
  accelPitchGain: number; // rad per m/s^2 forward accel (squat)
  brakePitchGain: number; // rad per m/s^2 braking decel (nose dive)
  maxPitchRad: number; // rad
  rollStiffness: number;
  rollDamping: number;
  lateralRollGain: number; // rad per m/s^2 lateral cornering G
  maxRollRad: number; // rad
  impactHeaveGain: number;
  impactPitchGain: number;
  impactRollGain: number;

  // Collision Response
  collisionRestitution: number; // elastic bounce (~0.2)
  collisionSlideFriction: number; // tangential slowdown on wall scrape
}

export interface VehicleDriftConfig {
  /** Low lateral grip (1/s) while handbrake is actively held */
  driftGrip: number;
  /** Controlled lateral grip (1/s) while sustaining a power-slide on throttle */
  driftMaintainGrip: number;
  /** Rate (1/s) at which lateral grip drops when engaging handbrake */
  gripDropRate: number;
  /** Rate (1/s) at which lateral grip recovers when straightening out */
  gripRecoveryRate: number;
  /** Soft rear-axle braking force (N) applied while handbrake is held in motion */
  handbrakeBrakeForce: number;
  /** Tail-kick rotational impulse (rad/s^2) into steer direction above minDriftSpeedKmh */
  yawBoost: number;
  /** Extra yaw steering authority (rad/s) during an active slide */
  driftYawControl: number;
  /** Stability & countersteer assist gain (prevents uncontrollable 360 spinouts) */
  countersteerAssist: number;
  /** Hard angular velocity cap (rad/s) while drifting */
  maxDriftYawRate: number;
  /** Soft max slip angle (rad) beyond which self-stabilizing torque restores heading */
  maxSlipAngleRad: number;
  /** Minimum speed (km/h) to kick tail / register an active drift */
  minDriftSpeedKmh: number;
  /** Slip angle threshold (rad, ~12 deg) to enter isDrifting state */
  driftSlipEnterRad: number;
  /** Slip angle hysteresis exit threshold (rad, ~7.5 deg) to prevent HUD flicker */
  driftSlipExitRad: number;
  /** Extra rear-drive torque factor while sustaining a power-slide */
  driftThrottleBoost: number;
  /** Visual rear-wheel angular spin speed (rad/s) during stationary burnout */
  burnoutWheelSpinRate: number;
}

export interface SurfaceGripModifiers {
  road: number;
  sidewalk: number;
  pier: number;
  park: number;
  sand: number;
  ground: number;
  water: number;
}

export type VehiclePresetId =
  | 'gta_balanced'
  | 'drift_king'
  | 'grip_racer'
  | 'heavy_muscle';

export interface VehiclePresetDefinition {
  readonly id: VehiclePresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly config: VehiclePhysicsConfig;
}

export type TuningCategoryId = 'engine' | 'steering' | 'drift' | 'suspension';

export interface TuningCategoryDef {
  readonly id: TuningCategoryId;
  readonly label: string;
}

export interface TuningParamSchema {
  readonly key: string;
  readonly category: TuningCategoryId;
  readonly label: string;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly decimals: number;
  readonly hint: string;
  readonly read: (cfg: VehiclePhysicsConfig) => number;
  readonly write: (cfg: VehiclePhysicsConfig, value: number) => void;
}

export interface StoredVehicleTuning {
  version: 1;
  presetId: VehiclePresetId;
  config: VehiclePhysicsConfig;
}

export const TUNING_STORAGE_KEY = 'gta_sandbox_tuning_v1';
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

/**
 * Default tuned supercar configuration (~222 km/h top speed, 6-speed auto,
 * snappy 0-100 launch, high lateral grip, GTA V-style controlled handbrake drift,
 * and lively spring-damper suspension).
 */
export const SPORTS_CAR_CONFIG: VehiclePhysicsConfig = {
  id: 'supercar_gt',
  name: 'Apex GT Supercar',

  mass: 1480,
  engineForce: 16600,
  brakeForce: 25500,
  reverseForce: 9400,
  maxSpeedKmh: 222,
  maxReverseSpeedKmh: 45,

  aeroDragCoeff: 1.22,
  linearDragCoeff: 9.5,
  rollingResistance: 220,
  coastEngineBrake: 420,

  gearRatios: [3.48, 2.38, 1.72, 1.32, 1.05, 0.86],
  gearTorqueMultipliers: [1.0, 0.86, 0.74, 0.63, 0.54, 0.47],
  gearMaxSpeedsKmh: [60, 102, 142, 176, 204, 224],
  idleRpm: 0.14,
  shiftUpRpm: 0.92,
  shiftDownRpm: 0.42,
  shiftDurationSec: 0.11,

  maxSteerLowSpeedRad: 0.5,
  maxSteerHighSpeedRad: 0.115,
  steerHighSpeedKmh: 185,
  steerTurnRate: 4.5,
  steerReturnRate: 7.8,
  steerHighSpeedRateScale: 0.52,
  yawResponseFactor: 1.12,

  lateralGrip: 11.8,
  rearGripBalance: 0.92,
  maxLateralGripAccel: 22.5,

  drift: {
    driftGrip: 2.25,
    driftMaintainGrip: 3.1,
    gripDropRate: 18.0,
    gripRecoveryRate: 4.8,
    handbrakeBrakeForce: 6800,
    yawBoost: 2.9,
    driftYawControl: 1.35,
    countersteerAssist: 4.4,
    maxDriftYawRate: 2.05,
    maxSlipAngleRad: 0.84,
    minDriftSpeedKmh: 16,
    driftSlipEnterRad: 0.175,
    driftSlipExitRad: 0.115,
    driftThrottleBoost: 1.14,
    burnoutWheelSpinRate: 44,
  },

  surfaceModifiers: {
    road: 1.0,
    sidewalk: 0.98,
    pier: 0.9,
    park: 0.7,
    sand: 0.64,
    ground: 0.72,
    water: 0.55,
  },

  antiRollStiffness: 5800,

  groundSpringStiffness: 145,
  groundSpringDamping: 19.0,
  heaveStiffness: 115,
  heaveDamping: 14.5,
  maxHeave: 0.065,
  rideHeightOffset: 0.0,
  pitchStiffness: 92,
  pitchDamping: 13.0,
  accelPitchGain: 0.0044,
  brakePitchGain: 0.0054,
  maxPitchRad: 0.068,
  rollStiffness: 102,
  rollDamping: 13.2,
  lateralRollGain: 0.007,
  maxRollRad: 0.088,
  impactHeaveGain: 0.0042,
  impactPitchGain: 0.0036,
  impactRollGain: 0.004,

  collisionRestitution: 0.2,
  collisionSlideFriction: 0.18,
};

/**
 * Creates a deep mutable copy of a VehiclePhysicsConfig so each vehicle instance
 * or tuning panel state can be edited independently.
 */
export function cloneVehicleConfig(
  base: VehiclePhysicsConfig = SPORTS_CAR_CONFIG
): VehiclePhysicsConfig {
  return {
    ...base,
    gearRatios: [...base.gearRatios] as [number, number, number, number, number, number],
    gearTorqueMultipliers: [...base.gearTorqueMultipliers] as [
      number,
      number,
      number,
      number,
      number,
      number,
    ],
    gearMaxSpeedsKmh: [...base.gearMaxSpeedsKmh] as [
      number,
      number,
      number,
      number,
      number,
      number,
    ],
    drift: { ...base.drift },
    surfaceModifiers: { ...base.surfaceModifiers },
  };
}

function buildPresetConfig(
  overrides: Partial<Omit<VehiclePhysicsConfig, 'drift' | 'surfaceModifiers'>> & {
    drift?: Partial<VehicleDriftConfig>;
    surfaceModifiers?: Partial<SurfaceGripModifiers>;
  }
): VehiclePhysicsConfig {
  const base = cloneVehicleConfig(SPORTS_CAR_CONFIG);
  const { drift, surfaceModifiers, ...rest } = overrides;
  Object.assign(base, rest);
  if (drift) {
    Object.assign(base.drift, drift);
  }
  if (surfaceModifiers) {
    Object.assign(base.surfaceModifiers, surfaceModifiers);
  }
  return base;
}

/**
 * 4 carefully balanced driving physics presets selectable live from the Dev Tuning Panel.
 */
export const VEHICLE_PRESETS: Record<VehiclePresetId, VehiclePresetDefinition> = {
  gta_balanced: {
    id: 'gta_balanced',
    label: 'Сбалансированный GTA',
    shortLabel: 'GTA',
    description: 'Бодрый старт, цепкие повороты и послушный контролируемый дрифт с ручника.',
    config: cloneVehicleConfig(SPORTS_CAR_CONFIG),
  },
  drift_king: {
    id: 'drift_king',
    label: 'Дрифт-спек',
    shortLabel: 'Дрифт',
    description: 'Мягкий срыв задней оси, глубокий угол заноса и сильное контрруление.',
    config: buildPresetConfig({
      id: 'supercar_drift',
      name: 'Apex GT Drift Spec',
      mass: 1420,
      engineForce: 17400,
      brakeForce: 23500,
      maxSpeedKmh: 214,
      maxSteerLowSpeedRad: 0.58,
      maxSteerHighSpeedRad: 0.145,
      steerTurnRate: 5.4,
      steerReturnRate: 8.6,
      lateralGrip: 8.8,
      rearGripBalance: 0.84,
      maxLateralGripAccel: 20.5,
      antiRollStiffness: 6400,
      rideHeightOffset: -0.025,
      heaveStiffness: 132,
      heaveDamping: 16.0,
      rollStiffness: 118,
      lateralRollGain: 0.0085,
      drift: {
        driftGrip: 1.55,
        driftMaintainGrip: 2.15,
        gripDropRate: 22.0,
        gripRecoveryRate: 3.4,
        handbrakeBrakeForce: 5400,
        yawBoost: 3.75,
        driftYawControl: 1.75,
        countersteerAssist: 5.4,
        maxDriftYawRate: 2.25,
        maxSlipAngleRad: 0.94,
        driftThrottleBoost: 1.24,
      },
    }),
  },
  grip_racer: {
    id: 'grip_racer',
    label: 'Трек / Суперкар',
    shortLabel: 'Трек',
    description: 'Максимальный зацеп, жёсткая трековая подвеска, острое руление и высокая максималка.',
    config: buildPresetConfig({
      id: 'supercar_track',
      name: 'Apex GT Track RS',
      mass: 1380,
      engineForce: 19400,
      brakeForce: 31500,
      reverseForce: 9800,
      maxSpeedKmh: 262,
      aeroDragCoeff: 0.98,
      gearMaxSpeedsKmh: [68, 118, 165, 208, 240, 265],
      maxSteerLowSpeedRad: 0.5,
      maxSteerHighSpeedRad: 0.135,
      steerTurnRate: 5.8,
      steerReturnRate: 9.4,
      lateralGrip: 15.8,
      rearGripBalance: 0.98,
      maxLateralGripAccel: 28.0,
      antiRollStiffness: 7800,
      rideHeightOffset: -0.035,
      heaveStiffness: 170,
      heaveDamping: 20.5,
      pitchStiffness: 148,
      pitchDamping: 18.0,
      accelPitchGain: 0.0028,
      brakePitchGain: 0.0036,
      rollStiffness: 162,
      rollDamping: 19.0,
      lateralRollGain: 0.0042,
      drift: {
        driftGrip: 3.2,
        driftMaintainGrip: 4.2,
        gripRecoveryRate: 7.2,
        yawBoost: 2.2,
        countersteerAssist: 5.4,
      },
    }),
  },
  heavy_muscle: {
    id: 'heavy_muscle',
    label: 'Тяжёлый маслкар',
    shortLabel: 'Маслкар',
    description: 'Массивная инерция, мягкая раскачивающаяся подвеска с глубокими клевками и мощью на низах.',
    config: buildPresetConfig({
      id: 'supercar_muscle',
      name: 'Apex V8 Muscle',
      mass: 1860,
      engineForce: 22400,
      brakeForce: 23500,
      reverseForce: 11200,
      maxSpeedKmh: 212,
      aeroDragCoeff: 1.48,
      coastEngineBrake: 340,
      maxSteerLowSpeedRad: 0.53,
      maxSteerHighSpeedRad: 0.11,
      steerTurnRate: 3.8,
      steerReturnRate: 6.4,
      lateralGrip: 9.8,
      rearGripBalance: 0.87,
      maxLateralGripAccel: 19.5,
      antiRollStiffness: 4200,
      rideHeightOffset: 0.035,
      heaveStiffness: 78,
      heaveDamping: 9.2,
      maxHeave: 0.085,
      pitchStiffness: 56,
      pitchDamping: 7.4,
      accelPitchGain: 0.0074,
      brakePitchGain: 0.0086,
      maxPitchRad: 0.105,
      rollStiffness: 60,
      rollDamping: 7.8,
      lateralRollGain: 0.0118,
      maxRollRad: 0.125,
      drift: {
        driftGrip: 1.95,
        driftMaintainGrip: 2.65,
        gripRecoveryRate: 3.8,
        yawBoost: 3.25,
        countersteerAssist: 3.8,
        driftThrottleBoost: 1.2,
      },
    }),
  },
};

export const VEHICLE_PRESET_LIST: readonly VehiclePresetDefinition[] = [
  VEHICLE_PRESETS.gta_balanced,
  VEHICLE_PRESETS.drift_king,
  VEHICLE_PRESETS.grip_racer,
  VEHICLE_PRESETS.heavy_muscle,
];

export const TUNING_CATEGORIES: readonly TuningCategoryDef[] = [
  { id: 'engine', label: 'Двигатель и тормоз' },
  { id: 'steering', label: 'Рулевое управление' },
  { id: 'drift', label: 'Сцепление и дрифт' },
  { id: 'suspension', label: 'Подвеска и вес' },
];

/**
 * Schema driving all sliders in VehicleTuningPanel (labels, ranges, units, tooltips, and converters).
 */
export const TUNING_SCHEMA: readonly TuningParamSchema[] = [
  // 1. Engine & Brakes
  {
    key: 'engineForce',
    category: 'engine',
    label: 'Мощность разгона',
    unit: 'кН',
    min: 9,
    max: 28,
    step: 0.2,
    decimals: 1,
    hint: 'Тяга двигателя на 1-й передаче: выше — резче старт и разгон.',
    read: (c) => c.engineForce / 1000,
    write: (c, v) => {
      c.engineForce = v * 1000;
    },
  },
  {
    key: 'maxSpeedKmh',
    category: 'engine',
    label: 'Макс. скорость',
    unit: 'км/ч',
    min: 140,
    max: 320,
    step: 2,
    decimals: 0,
    hint: 'Предельная скорость на 6-й передаче по прямой.',
    read: (c) => c.maxSpeedKmh,
    write: (c, v) => {
      c.maxSpeedKmh = v;
      // Proportionally rescale 6-speed shift ceilings so top gear reaches new max speed cleanly
      const scale = v / 222;
      c.gearMaxSpeedsKmh = [
        Math.round(60 * scale),
        Math.round(102 * scale),
        Math.round(142 * scale),
        Math.round(176 * scale),
        Math.round(204 * scale),
        Math.round(224 * scale),
      ];
    },
  },
  {
    key: 'brakeForce',
    category: 'engine',
    label: 'Сила торможения',
    unit: 'кН',
    min: 12,
    max: 40,
    step: 0.5,
    decimals: 1,
    hint: 'Эффективность рабочих тормозов при нажатии S / Тормоз.',
    read: (c) => c.brakeForce / 1000,
    write: (c, v) => {
      c.brakeForce = v * 1000;
    },
  },
  {
    key: 'maxReverseSpeedKmh',
    category: 'engine',
    label: 'Скорость заднего хода',
    unit: 'км/ч',
    min: 20,
    max: 80,
    step: 1,
    decimals: 0,
    hint: 'Максимальная скорость при движении на передаче R.',
    read: (c) => c.maxReverseSpeedKmh,
    write: (c, v) => {
      c.maxReverseSpeedKmh = v;
    },
  },
  {
    key: 'aeroDragCoeff',
    category: 'engine',
    label: 'Аэродинамика / накат',
    unit: 'Cd',
    min: 0.6,
    max: 2.2,
    step: 0.05,
    decimals: 2,
    hint: 'Сопротивление воздуха: ниже — длиннее накат и проще держать высокую скорость.',
    read: (c) => c.aeroDragCoeff,
    write: (c, v) => {
      c.aeroDragCoeff = v;
    },
  },

  // 2. Steering
  {
    key: 'maxSteerLowSpeedDeg',
    category: 'steering',
    label: 'Угол руля (низк. скорость)',
    unit: '°',
    min: 18,
    max: 38,
    step: 0.5,
    decimals: 1,
    hint: 'Максимальный выворот передних колёс на малых скоростях.',
    read: (c) => c.maxSteerLowSpeedRad * RAD_TO_DEG,
    write: (c, v) => {
      c.maxSteerLowSpeedRad = v * DEG_TO_RAD;
    },
  },
  {
    key: 'maxSteerHighSpeedDeg',
    category: 'steering',
    label: 'Сжатие руля (выс. скорость)',
    unit: '°',
    min: 4,
    max: 14,
    step: 0.5,
    decimals: 1,
    hint: 'Максимальный угол колёс на трассе — защищает от резких рывков на 200 км/ч.',
    read: (c) => c.maxSteerHighSpeedRad * RAD_TO_DEG,
    write: (c, v) => {
      c.maxSteerHighSpeedRad = v * DEG_TO_RAD;
    },
  },
  {
    key: 'steerTurnRate',
    category: 'steering',
    label: 'Скорость поворота руля',
    unit: 'рад/с',
    min: 2.0,
    max: 8.5,
    step: 0.1,
    decimals: 1,
    hint: 'Насколько резко колёса реагируют на нажатие A/D или кнопок поворота.',
    read: (c) => c.steerTurnRate,
    write: (c, v) => {
      c.steerTurnRate = v;
    },
  },
  {
    key: 'steerReturnRate',
    category: 'steering',
    label: 'Автовозврат в центр',
    unit: 'рад/с',
    min: 3.0,
    max: 12.0,
    step: 0.2,
    decimals: 1,
    hint: 'Скорость самовозврата колёс прямо при отпускании руля.',
    read: (c) => c.steerReturnRate,
    write: (c, v) => {
      c.steerReturnRate = v;
    },
  },

  // 3. Grip & Drift
  {
    key: 'lateralGrip',
    category: 'drift',
    label: 'Зацеп передней оси',
    unit: '1/с',
    min: 6.0,
    max: 18.0,
    step: 0.2,
    decimals: 1,
    hint: 'Боковой зацеп передних шин и общая цепкость на сухом асфальте.',
    read: (c) => c.lateralGrip,
    write: (c, v) => {
      c.lateralGrip = v;
    },
  },
  {
    key: 'rearGripBalance',
    category: 'drift',
    label: 'Баланс зацепа задней оси',
    unit: '×',
    min: 0.72,
    max: 1.1,
    step: 0.02,
    decimals: 2,
    hint: 'Отношение сцепления задней оси к передней: ниже — охотнее закидывает корму в дрифт.',
    read: (c) => c.rearGripBalance,
    write: (c, v) => {
      c.rearGripBalance = v;
    },
  },
  {
    key: 'driftGrip',
    category: 'drift',
    label: 'Сцепление в дрифте',
    unit: '1/с',
    min: 0.9,
    max: 5.0,
    step: 0.05,
    decimals: 2,
    hint: 'Боковой зацеп при нажатом ручнике: ниже — шире и длиннее скольжение.',
    read: (c) => c.drift.driftGrip,
    write: (c, v) => {
      c.drift.driftGrip = v;
      c.drift.driftMaintainGrip = Math.max(v + 0.65, Math.min(6.5, v * 1.38));
    },
  },
  {
    key: 'yawBoost',
    category: 'drift',
    label: 'Импульс закидывания кормы',
    unit: 'рад/с²',
    min: 1.0,
    max: 5.5,
    step: 0.1,
    decimals: 1,
    hint: 'Сила первичного срыва кормы в сторону поворота при нажатии Space.',
    read: (c) => c.drift.yawBoost,
    write: (c, v) => {
      c.drift.yawBoost = v;
    },
  },
  {
    key: 'countersteerAssist',
    category: 'drift',
    label: 'Стабилизация контрруления',
    unit: 'к-т',
    min: 1.5,
    max: 7.5,
    step: 0.1,
    decimals: 1,
    hint: 'Помощник удержания дуги — гасит неконтролируемые развороты на 360°.',
    read: (c) => c.drift.countersteerAssist,
    write: (c, v) => {
      c.drift.countersteerAssist = v;
    },
  },
  {
    key: 'gripRecoveryRate',
    category: 'drift',
    label: 'Восстановление зацепа',
    unit: '1/с',
    min: 1.5,
    max: 9.0,
    step: 0.1,
    decimals: 1,
    hint: 'Как быстро шины снова «схватывают» асфальт на выходе из заноса.',
    read: (c) => c.drift.gripRecoveryRate,
    write: (c, v) => {
      c.drift.gripRecoveryRate = v;
    },
  },

  // 4. Suspension & Weight
  {
    key: 'heaveStiffness',
    category: 'suspension',
    label: 'Жёсткость пружин',
    unit: 'к-т',
    min: 55,
    max: 200,
    step: 2,
    decimals: 0,
    hint: 'Жёсткость кузовной подвески: мягче на маслкаре, жёстче на треке.',
    read: (c) => c.heaveStiffness,
    write: (c, v) => {
      c.heaveStiffness = v;
      const ratio = v / 115;
      c.pitchStiffness = Math.round(92 * ratio);
      c.rollStiffness = Math.round(102 * ratio);
    },
  },
  {
    key: 'heaveDamping',
    category: 'suspension',
    label: 'Демпфирование (гашение)',
    unit: 'к-т',
    min: 6.0,
    max: 24.0,
    step: 0.5,
    decimals: 1,
    hint: 'Насколько быстро гасится раскачка кузова после кочек и ударов.',
    read: (c) => c.heaveDamping,
    write: (c, v) => {
      c.heaveDamping = v;
      const ratio = v / 14.5;
      c.pitchDamping = Number((13.0 * ratio).toFixed(2));
      c.rollDamping = Number((13.2 * ratio).toFixed(2));
    },
  },
  {
    key: 'pitchAmplitude',
    category: 'suspension',
    label: 'Клевок при газе / тормозе',
    unit: '×',
    min: 0.3,
    max: 2.2,
    step: 0.05,
    decimals: 2,
    hint: 'Амплитуда продольного приседания на старте и кивка носа при торможении.',
    read: (c) => c.brakePitchGain / 0.0054,
    write: (c, v) => {
      c.accelPitchGain = 0.0044 * v;
      c.brakePitchGain = 0.0054 * v;
      c.maxPitchRad = Math.min(0.14, 0.068 * Math.max(0.85, v));
    },
  },
  {
    key: 'antiRollStiffness',
    category: 'suspension',
    label: 'Стабилизатор (Anti-Roll Bar)',
    unit: 'кН',
    min: 2.0,
    max: 9.0,
    step: 0.2,
    decimals: 1,
    hint: 'Жёсткость стабилизатора поперечной устойчивости: подавляет крены и исключает перевороты.',
    read: (c) => c.antiRollStiffness / 1000,
    write: (c, v) => {
      c.antiRollStiffness = v * 1000;
    },
  },
  {
    key: 'rollAmplitude',
    category: 'suspension',
    label: 'Крен в поворотах',
    unit: '×',
    min: 0.3,
    max: 2.2,
    step: 0.05,
    decimals: 2,
    hint: 'Амплитуда бокового наклона кузова в быстрых поворотах и дрифте.',
    read: (c) => c.lateralRollGain / 0.007,
    write: (c, v) => {
      c.lateralRollGain = 0.007 * v;
      c.maxRollRad = Math.min(0.15, 0.088 * Math.max(0.85, v));
    },
  },
  {
    key: 'rideHeightCm',
    category: 'suspension',
    label: 'Клиренс (высота кузова)',
    unit: 'см',
    min: -6.0,
    max: 10.0,
    step: 0.5,
    decimals: 1,
    hint: 'Смещение высоты посадки кузова относительно колёс (занижение или лифт).',
    read: (c) => c.rideHeightOffset * 100,
    write: (c, v) => {
      c.rideHeightOffset = v / 100;
    },
  },
  {
    key: 'mass',
    category: 'suspension',
    label: 'Масса автомобиля',
    unit: 'кг',
    min: 1100,
    max: 2300,
    step: 20,
    decimals: 0,
    hint: 'Инерция кузова: больше вес — тяжелее разгон, но солиднее поведение.',
    read: (c) => c.mass,
    write: (c, v) => {
      c.mass = v;
    },
  },
];

function isValidPresetId(value: unknown): value is VehiclePresetId {
  return (
    value === 'gta_balanced' ||
    value === 'drift_king' ||
    value === 'grip_racer' ||
    value === 'heavy_muscle'
  );
}

function mergeFiniteNumber(base: number, candidate: unknown, min = -1e7, max = 1e7): number {
  if (typeof candidate !== 'number' || !Number.isFinite(candidate)) return base;
  return candidate < min ? min : candidate > max ? max : candidate;
}

/**
 * Safely merges a partial / persisted config object onto a clean preset/default base
 * so future schema additions never break existing localStorage saves.
 */
export function mergeVehicleConfigWithDefaults(
  raw: unknown,
  fallbackBase: VehiclePhysicsConfig = SPORTS_CAR_CONFIG
): VehiclePhysicsConfig {
  const merged = cloneVehicleConfig(fallbackBase);
  if (!raw || typeof raw !== 'object') {
    return merged;
  }

  const obj = raw as Record<string, unknown>;
  merged.mass = mergeFiniteNumber(merged.mass, obj.mass, 600, 5000);
  merged.engineForce = mergeFiniteNumber(merged.engineForce, obj.engineForce, 4000, 60000);
  merged.brakeForce = mergeFiniteNumber(merged.brakeForce, obj.brakeForce, 5000, 70000);
  merged.reverseForce = mergeFiniteNumber(merged.reverseForce, obj.reverseForce, 3000, 30000);
  merged.maxSpeedKmh = mergeFiniteNumber(merged.maxSpeedKmh, obj.maxSpeedKmh, 80, 420);
  merged.maxReverseSpeedKmh = mergeFiniteNumber(
    merged.maxReverseSpeedKmh,
    obj.maxReverseSpeedKmh,
    15,
    120
  );
  merged.aeroDragCoeff = mergeFiniteNumber(merged.aeroDragCoeff, obj.aeroDragCoeff, 0.2, 5.0);
  merged.linearDragCoeff = mergeFiniteNumber(merged.linearDragCoeff, obj.linearDragCoeff, 0, 50);
  merged.rollingResistance = mergeFiniteNumber(
    merged.rollingResistance,
    obj.rollingResistance,
    0,
    2000
  );
  merged.coastEngineBrake = mergeFiniteNumber(
    merged.coastEngineBrake,
    obj.coastEngineBrake,
    0,
    3000
  );

  merged.maxSteerLowSpeedRad = mergeFiniteNumber(
    merged.maxSteerLowSpeedRad,
    obj.maxSteerLowSpeedRad,
    0.2,
    0.85
  );
  merged.maxSteerHighSpeedRad = mergeFiniteNumber(
    merged.maxSteerHighSpeedRad,
    obj.maxSteerHighSpeedRad,
    0.04,
    0.4
  );
  merged.steerHighSpeedKmh = mergeFiniteNumber(
    merged.steerHighSpeedKmh,
    obj.steerHighSpeedKmh,
    60,
    350
  );
  merged.steerTurnRate = mergeFiniteNumber(merged.steerTurnRate, obj.steerTurnRate, 1.0, 15.0);
  merged.steerReturnRate = mergeFiniteNumber(
    merged.steerReturnRate,
    obj.steerReturnRate,
    1.0,
    20.0
  );
  merged.steerHighSpeedRateScale = mergeFiniteNumber(
    merged.steerHighSpeedRateScale,
    obj.steerHighSpeedRateScale,
    0.2,
    1.2
  );
  merged.yawResponseFactor = mergeFiniteNumber(
    merged.yawResponseFactor,
    obj.yawResponseFactor,
    0.5,
    2.5
  );

  merged.lateralGrip = mergeFiniteNumber(merged.lateralGrip, obj.lateralGrip, 2.0, 30.0);
  merged.rearGripBalance = mergeFiniteNumber(merged.rearGripBalance, obj.rearGripBalance, 0.65, 1.2);
  merged.maxLateralGripAccel = mergeFiniteNumber(
    merged.maxLateralGripAccel,
    obj.maxLateralGripAccel,
    8.0,
    45.0
  );
  merged.antiRollStiffness = mergeFiniteNumber(
    merged.antiRollStiffness,
    obj.antiRollStiffness,
    1500,
    12000
  );

  merged.groundSpringStiffness = mergeFiniteNumber(
    merged.groundSpringStiffness,
    obj.groundSpringStiffness,
    40,
    350
  );
  merged.groundSpringDamping = mergeFiniteNumber(
    merged.groundSpringDamping,
    obj.groundSpringDamping,
    4,
    50
  );
  merged.heaveStiffness = mergeFiniteNumber(merged.heaveStiffness, obj.heaveStiffness, 30, 320);
  merged.heaveDamping = mergeFiniteNumber(merged.heaveDamping, obj.heaveDamping, 3, 40);
  merged.maxHeave = mergeFiniteNumber(merged.maxHeave, obj.maxHeave, 0.02, 0.2);
  merged.rideHeightOffset = mergeFiniteNumber(
    merged.rideHeightOffset,
    obj.rideHeightOffset,
    -0.08,
    0.12
  );
  merged.pitchStiffness = mergeFiniteNumber(merged.pitchStiffness, obj.pitchStiffness, 25, 300);
  merged.pitchDamping = mergeFiniteNumber(merged.pitchDamping, obj.pitchDamping, 3, 40);
  merged.accelPitchGain = mergeFiniteNumber(merged.accelPitchGain, obj.accelPitchGain, 0, 0.025);
  merged.brakePitchGain = mergeFiniteNumber(merged.brakePitchGain, obj.brakePitchGain, 0, 0.025);
  merged.maxPitchRad = mergeFiniteNumber(merged.maxPitchRad, obj.maxPitchRad, 0.02, 0.22);
  merged.rollStiffness = mergeFiniteNumber(merged.rollStiffness, obj.rollStiffness, 25, 300);
  merged.rollDamping = mergeFiniteNumber(merged.rollDamping, obj.rollDamping, 3, 40);
  merged.lateralRollGain = mergeFiniteNumber(
    merged.lateralRollGain,
    obj.lateralRollGain,
    0,
    0.03
  );
  merged.maxRollRad = mergeFiniteNumber(merged.maxRollRad, obj.maxRollRad, 0.02, 0.22);

  if (Array.isArray(obj.gearMaxSpeedsKmh) && obj.gearMaxSpeedsKmh.length === 6) {
    const valid = obj.gearMaxSpeedsKmh.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 10);
    if (valid) {
      merged.gearMaxSpeedsKmh = [...obj.gearMaxSpeedsKmh] as [
        number,
        number,
        number,
        number,
        number,
        number,
      ];
    }
  }

  if (obj.drift && typeof obj.drift === 'object') {
    const d = obj.drift as Record<string, unknown>;
    merged.drift.driftGrip = mergeFiniteNumber(merged.drift.driftGrip, d.driftGrip, 0.5, 10);
    merged.drift.driftMaintainGrip = mergeFiniteNumber(
      merged.drift.driftMaintainGrip,
      d.driftMaintainGrip,
      0.8,
      12
    );
    merged.drift.gripDropRate = mergeFiniteNumber(
      merged.drift.gripDropRate,
      d.gripDropRate,
      4,
      40
    );
    merged.drift.gripRecoveryRate = mergeFiniteNumber(
      merged.drift.gripRecoveryRate,
      d.gripRecoveryRate,
      0.8,
      15
    );
    merged.drift.handbrakeBrakeForce = mergeFiniteNumber(
      merged.drift.handbrakeBrakeForce,
      d.handbrakeBrakeForce,
      1000,
      20000
    );
    merged.drift.yawBoost = mergeFiniteNumber(merged.drift.yawBoost, d.yawBoost, 0.5, 8);
    merged.drift.driftYawControl = mergeFiniteNumber(
      merged.drift.driftYawControl,
      d.driftYawControl,
      0.3,
      4
    );
    merged.drift.countersteerAssist = mergeFiniteNumber(
      merged.drift.countersteerAssist,
      d.countersteerAssist,
      0.5,
      12
    );
    merged.drift.maxDriftYawRate = mergeFiniteNumber(
      merged.drift.maxDriftYawRate,
      d.maxDriftYawRate,
      0.8,
      4
    );
    merged.drift.maxSlipAngleRad = mergeFiniteNumber(
      merged.drift.maxSlipAngleRad,
      d.maxSlipAngleRad,
      0.4,
      1.3
    );
    merged.drift.driftThrottleBoost = mergeFiniteNumber(
      merged.drift.driftThrottleBoost,
      d.driftThrottleBoost,
      0.8,
      1.6
    );
  }

  if (obj.surfaceModifiers && typeof obj.surfaceModifiers === 'object') {
    const s = obj.surfaceModifiers as Record<string, unknown>;
    merged.surfaceModifiers.road = mergeFiniteNumber(merged.surfaceModifiers.road, s.road, 0.3, 1.5);
    merged.surfaceModifiers.sidewalk = mergeFiniteNumber(
      merged.surfaceModifiers.sidewalk,
      s.sidewalk,
      0.3,
      1.5
    );
    merged.surfaceModifiers.pier = mergeFiniteNumber(merged.surfaceModifiers.pier, s.pier, 0.3, 1.5);
    merged.surfaceModifiers.park = mergeFiniteNumber(merged.surfaceModifiers.park, s.park, 0.3, 1.5);
    merged.surfaceModifiers.sand = mergeFiniteNumber(merged.surfaceModifiers.sand, s.sand, 0.3, 1.5);
    merged.surfaceModifiers.ground = mergeFiniteNumber(
      merged.surfaceModifiers.ground,
      s.ground,
      0.3,
      1.5
    );
    merged.surfaceModifiers.water = mergeFiniteNumber(
      merged.surfaceModifiers.water,
      s.water,
      0.2,
      1.5
    );
  }

  return merged;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getSafeLocalStorage(custom?: StorageLike): StorageLike | null {
  if (custom) return custom;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Sandboxed iframes or privacy modes may restrict localStorage access
  }
  return null;
}

/**
 * Persists the current vehicle tuning & active preset to versioned localStorage safely.
 */
export function saveTuningToStorage(
  config: VehiclePhysicsConfig,
  presetId: VehiclePresetId = 'gta_balanced',
  storage?: StorageLike
): boolean {
  const store = getSafeLocalStorage(storage);
  if (!store) return false;
  try {
    const payload: StoredVehicleTuning = {
      version: 1,
      presetId: isValidPresetId(presetId) ? presetId : 'gta_balanced',
      config: cloneVehicleConfig(config),
    };
    store.setItem(TUNING_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads saved vehicle tuning from localStorage and merges safely with current defaults.
 */
export function loadTuningFromStorage(storage?: StorageLike): {
  presetId: VehiclePresetId;
  config: VehiclePhysicsConfig;
  fromStorage: boolean;
} {
  const store = getSafeLocalStorage(storage);
  if (!store) {
    return {
      presetId: 'gta_balanced',
      config: cloneVehicleConfig(VEHICLE_PRESETS.gta_balanced.config),
      fromStorage: false,
    };
  }
  try {
    const rawStr = store.getItem(TUNING_STORAGE_KEY);
    if (!rawStr) {
      return {
        presetId: 'gta_balanced',
        config: cloneVehicleConfig(VEHICLE_PRESETS.gta_balanced.config),
        fromStorage: false,
      };
    }
    const parsed = JSON.parse(rawStr) as Record<string, unknown>;
    const presetId: VehiclePresetId = isValidPresetId(parsed?.presetId)
      ? parsed.presetId
      : 'gta_balanced';
    const presetBase = VEHICLE_PRESETS[presetId].config;
    const config = mergeVehicleConfigWithDefaults(parsed?.config ?? parsed, presetBase);
    return { presetId, config, fromStorage: true };
  } catch {
    return {
      presetId: 'gta_balanced',
      config: cloneVehicleConfig(VEHICLE_PRESETS.gta_balanced.config),
      fromStorage: false,
    };
  }
}

/**
 * Clears any saved custom vehicle tuning from localStorage safely.
 */
export function clearTuningStorage(storage?: StorageLike): boolean {
  const store = getSafeLocalStorage(storage);
  if (!store) return false;
  try {
    store.removeItem(TUNING_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Produces a clean formatted JSON string of the active tuning config for clipboard export.
 */
export function serializeTuningConfig(
  presetId: VehiclePresetId,
  config: VehiclePhysicsConfig
): string {
  return JSON.stringify(
    {
      presetId,
      ...cloneVehicleConfig(config),
    },
    null,
    2
  );
}
