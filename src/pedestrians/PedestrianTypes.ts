import type { CityZone } from '../world/CityLayout';

/**
 * Step 24: Pedestrian Archetypes, Anthropometrics, Matte District Palettes,
 * State Enums, and Time-of-Day Density Scaling.
 *
 * Pure deterministic data + math (zero Three.js dependency, unit-testable in Node).
 */

export type PedestrianArchetypeId =
  | 'downtown_business'
  | 'residential_casual'
  | 'park_jogger'
  | 'beach_tourist'
  | 'evening_walker';

export type PedestrianState =
  | 'WALKING'
  | 'JOGGING'
  | 'WAITING_CROSSWALK'
  | 'CROSSING_STREET'
  | 'IDLE_PHONE'
  | 'IDLE_LOOK_VIEW'
  | 'IDLE_CHAT'
  | 'SITTING_BENCH';

/**
 * Step 25 reactive crowd states layered cleanly on top of base PedestrianState locomotion.
 */
export type PedestrianReactionState =
  | 'NONE'
  | 'STARTLE'
  | 'STUMBLE'
  | 'DODGE_DIVE'
  | 'PANIC_FLEE'
  | 'GAWK_CRASH'
  | 'KNOCKED_DOWN'
  | 'GETTING_UP'
  | 'RECOVER_BREATH';

export type HairStyleId = 'short' | 'bob' | 'bun' | 'cap' | 'bald';

export interface PedestrianArchetypeSpec {
  readonly id: PedestrianArchetypeId;
  readonly label: string;
  readonly walkSpeedMin: number; // m/s
  readonly walkSpeedMax: number; // m/s
  readonly jogSpeedMin: number; // m/s
  readonly jogSpeedMax: number; // m/s
  readonly jogChance: number; // probability of jogging as default locomotion
  readonly backpackChance: number;
  readonly briefcaseChance: number;
  readonly phoneCarryChance: number;
  readonly benchSitChance: number;
  readonly torsoColors: readonly number[];
  readonly legColors: readonly number[];
  readonly shoeColors: readonly number[];
  readonly accessoryColors: readonly number[];
  readonly hairStyles: readonly HairStyleId[];
}

export interface PedestrianAppearance {
  archetype: PedestrianArchetypeId;
  heightMeters: number; // 1.63 .. 1.88m
  heightScale: number; // heightMeters / 1.75
  shoulderScale: number; // 0.88 .. 1.14
  torsoBulkScale: number; // 0.90 .. 1.12
  skinColor: number;
  hairColor: number;
  hairStyle: HairStyleId;
  torsoColor: number;
  legColor: number;
  shoeColor: number;
  accessoryColor: number;
  hasBackpack: boolean;
  hasBriefcase: boolean;
  hasPhone: boolean;
  walkSpeed: number;
  jogSpeed: number;
  prefersJog: boolean;
  /** Individual courage/temperament (0..1): low = fast panic flee, high = gawk/film crash from safety. */
  courage: number;
}

export interface PedestrianTimeOfDayProfile {
  /** Multiplier applied to pool capacity (1.0 day, 0.92-1.0 evening, 0.42 deep night). */
  densityMultiplier: number;
  /** Weight boost for evening_walker archetype at dusk/night. */
  eveningWeight: number;
  /** Multiplier for park_jogger spawning (lower late at night). */
  joggerMultiplier: number;
  /** Emissive intensity multiplier for smartphone screens (subtle day, glowing night). */
  phoneScreenGlow: number;
  /** 0..1 night ambient factor. */
  nightFactor: number;
}

/** Six natural matte skin tones across diverse urban demographics. */
export const PEDESTRIAN_SKIN_TONES: readonly number[] = [
  0xe9c4a6,
  0xdcb08e,
  0xc8956e,
  0xa9724e,
  0x845338,
  0x5f3a26,
] as const;

export const PEDESTRIAN_HAIR_COLORS: readonly number[] = [
  0x1d1a18, // jet black
  0x33261d, // dark espresso
  0x533a27, // warm chestnut
  0x7c5a38, // light brown
  0xa98856, // dark blonde
  0x8e472d, // auburn
  0x9a9c9e, // salt-and-pepper / silver
] as const;

export const PEDESTRIAN_CAP_COLORS: readonly number[] = [
  0x243447, // navy
  0x7c2e2b, // brick red
  0x2f4d3b, // forest green
  0x464a50, // charcoal
  0xc4a472, // khaki sand
  0xd5d2c8, // off-white
] as const;

/**
 * Five realistic matte-textile district archetypes.
 * Zero neon/plastic tones — calibrated for sunlit coastal & downtown realism.
 */
export const PEDESTRIAN_ARCHETYPES: Record<PedestrianArchetypeId, PedestrianArchetypeSpec> = {
  downtown_business: {
    id: 'downtown_business',
    label: 'Downtown Business',
    walkSpeedMin: 1.38,
    walkSpeedMax: 1.62,
    jogSpeedMin: 2.55,
    jogSpeedMax: 2.95,
    jogChance: 0.04,
    backpackChance: 0.14,
    briefcaseChance: 0.46,
    phoneCarryChance: 0.34,
    benchSitChance: 0.14,
    torsoColors: [0x262d38, 0x353b45, 0x1f2836, 0x4b515c, 0x5c534a, 0xc7ccd2, 0x8ea0b5],
    legColors: [0x1f242c, 0x2a2f38, 0x383d46, 0x3f3a35, 0x232a36],
    shoeColors: [0x1c1a19, 0x35251c, 0x262423],
    accessoryColors: [0x28211d, 0x3e2a1f, 0x22262d],
    hairStyles: ['short', 'bob', 'bun', 'short', 'bald'],
  },
  residential_casual: {
    id: 'residential_casual',
    label: 'Residential Casual',
    walkSpeedMin: 1.22,
    walkSpeedMax: 1.46,
    jogSpeedMin: 2.45,
    jogSpeedMax: 2.85,
    jogChance: 0.06,
    backpackChance: 0.32,
    briefcaseChance: 0.04,
    phoneCarryChance: 0.28,
    benchSitChance: 0.22,
    torsoColors: [0x4c5d70, 0x6b7768, 0x8c5548, 0xa89b87, 0x3c434d, 0xb8b3a8, 0x5d4b58, 0x3d5c5a],
    legColors: [0x2e3b4e, 0x3c4c63, 0x474542, 0x7b6e5d, 0x2a2d33],
    shoeColors: [0xcbc8be, 0x3a3b3e, 0x5b4636, 0x2c343f],
    accessoryColors: [0x3b444e, 0x5d4a3a, 0x374c3f, 0x693834],
    hairStyles: ['short', 'bob', 'bun', 'cap', 'short'],
  },
  park_jogger: {
    id: 'park_jogger',
    label: 'Park Jogger',
    walkSpeedMin: 1.44,
    walkSpeedMax: 1.66,
    jogSpeedMin: 2.68,
    jogSpeedMax: 3.35,
    jogChance: 0.74,
    backpackChance: 0.08,
    briefcaseChance: 0.0,
    phoneCarryChance: 0.12,
    benchSitChance: 0.1,
    torsoColors: [0x3d6d8c, 0x457c68, 0xb55d47, 0xc79248, 0x434852, 0xc5c9cc, 0x627a57],
    legColors: [0x25282e, 0x2f3540, 0x3b3e45, 0x232c35],
    shoeColors: [0xd2d4d6, 0x50687d, 0x9c4e3e, 0x3c4248],
    accessoryColors: [0x2f3842, 0x46584b],
    hairStyles: ['short', 'bun', 'cap', 'cap', 'bob'],
  },
  beach_tourist: {
    id: 'beach_tourist',
    label: 'Beach Tourist',
    walkSpeedMin: 1.06,
    walkSpeedMax: 1.32,
    jogSpeedMin: 2.35,
    jogSpeedMax: 2.75,
    jogChance: 0.05,
    backpackChance: 0.34,
    briefcaseChance: 0.0,
    phoneCarryChance: 0.36,
    benchSitChance: 0.28,
    torsoColors: [0xc8b99c, 0x7ba1ad, 0xc78973, 0x89a88e, 0xd4c8ae, 0x9db4c0, 0xc9a96f, 0xb57c7a],
    legColors: [0x9e8f75, 0x526a82, 0x7d7669, 0x485866, 0xb2a58e],
    shoeColors: [0xc9c3b6, 0x9c8266, 0x657480, 0xd6d1c7],
    accessoryColors: [0x4c6b78, 0x9e7452, 0x5c755e, 0x8c564b],
    hairStyles: ['cap', 'bob', 'short', 'bun', 'cap'],
  },
  evening_walker: {
    id: 'evening_walker',
    label: 'Evening Walker',
    walkSpeedMin: 1.18,
    walkSpeedMax: 1.42,
    jogSpeedMin: 2.45,
    jogSpeedMax: 2.8,
    jogChance: 0.03,
    backpackChance: 0.16,
    briefcaseChance: 0.12,
    phoneCarryChance: 0.42,
    benchSitChance: 0.2,
    torsoColors: [0x2a2528, 0x3b282c, 0x26313d, 0x4d3f35, 0x333840, 0x5b4642, 0x2c3c39],
    legColors: [0x1f2126, 0x2c2e34, 0x342f2c, 0x252b36],
    shoeColors: [0x1d1b1b, 0x352923, 0x2b2d30],
    accessoryColors: [0x2b2321, 0x3a2c26, 0x23272e],
    hairStyles: ['short', 'bob', 'bun', 'short', 'bald'],
  },
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/**
 * Computes realistic GTA-style crowd density & activity profile from DayNightCycle timeHours (0..24):
 * - Day (07:30 - 18:00): 100% full bustling city sidewalks
 * - Evening (18:00 - 22:30): 90-100% evening strollers & glowing phones
 * - Deep Night (23:00 - 05:30): 40-45% quiet late-night city
 */
export function computePedestrianTimeOfDayProfile(timeHours: number): PedestrianTimeOfDayProfile {
  const h = ((timeHours % 24) + 24) % 24;

  let densityMultiplier = 1.0;
  let eveningWeight = 0.08;
  let joggerMultiplier = 1.0;
  let phoneScreenGlow = 0.22;
  let nightFactor = 0.0;

  if (h >= 7.5 && h < 18.0) {
    // Full daytime bustle
    densityMultiplier = 1.0;
    eveningWeight = 0.06;
    joggerMultiplier = h < 10.5 || h > 16.0 ? 1.25 : 0.95;
    phoneScreenGlow = 0.18;
    nightFactor = 0.0;
  } else if (h >= 18.0 && h < 22.5) {
    // Golden hour -> vibrant evening (90-100%)
    const t = clamp01((h - 18.0) / 4.5);
    densityMultiplier = lerp(1.0, 0.9, t);
    eveningWeight = lerp(0.18, 0.56, t);
    joggerMultiplier = lerp(1.0, 0.45, t);
    phoneScreenGlow = lerp(0.42, 1.0, clamp01((h - 18.5) / 1.5));
    nightFactor = clamp01((h - 18.8) / 2.2);
  } else if (h >= 22.5 && h < 23.25) {
    // Late evening wind-down -> deep night
    const t = clamp01((h - 22.5) / 0.75);
    densityMultiplier = lerp(0.9, 0.42, t);
    eveningWeight = lerp(0.56, 0.68, t);
    joggerMultiplier = lerp(0.45, 0.22, t);
    phoneScreenGlow = 1.0;
    nightFactor = 1.0;
  } else if (h >= 23.25 || h < 5.5) {
    // Deep night (40-45%)
    densityMultiplier = 0.42;
    eveningWeight = 0.68;
    joggerMultiplier = 0.2;
    phoneScreenGlow = 1.0;
    nightFactor = 1.0;
  } else {
    // Early morning ramp-up (05:30 - 07:30)
    const t = clamp01((h - 5.5) / 2.0);
    densityMultiplier = lerp(0.42, 1.0, t);
    eveningWeight = lerp(0.45, 0.08, t);
    joggerMultiplier = lerp(0.85, 1.35, t); // morning joggers!
    phoneScreenGlow = lerp(0.9, 0.2, t);
    nightFactor = 1.0 - clamp01((h - 5.5) / 1.5);
  }

  return {
    densityMultiplier,
    eveningWeight,
    joggerMultiplier,
    phoneScreenGlow,
    nightFactor,
  };
}

/**
 * Picks a district-coherent pedestrian archetype weighted by city zone & time of day.
 */
export function pickDistrictArchetype(
  zone: CityZone,
  timeHours: number,
  rng: () => number
): PedestrianArchetypeId {
  const tod = computePedestrianTimeOfDayProfile(timeHours);

  let wBusiness = 0.1;
  let wCasual = 0.25;
  let wJogger = 0.08;
  let wTourist = 0.05;
  let wEvening = tod.eveningWeight;

  switch (zone) {
    case 'downtown':
      wBusiness = tod.nightFactor > 0.6 ? 0.34 : 0.62;
      wCasual = 0.22;
      wJogger = 0.04 * tod.joggerMultiplier;
      wTourist = 0.06;
      wEvening = 0.06 + tod.eveningWeight * 0.85;
      break;
    case 'residential':
      wBusiness = 0.16;
      wCasual = 0.56;
      wJogger = 0.14 * tod.joggerMultiplier;
      wTourist = 0.04;
      wEvening = 0.08 + tod.eveningWeight * 0.72;
      break;
    case 'park':
      wBusiness = 0.06;
      wCasual = 0.26;
      wJogger = 0.54 * tod.joggerMultiplier;
      wTourist = 0.1;
      wEvening = 0.04 + tod.eveningWeight * 0.5;
      break;
    case 'waterfront':
      wBusiness = 0.04;
      wCasual = 0.2;
      wJogger = 0.18 * tod.joggerMultiplier;
      wTourist = tod.nightFactor > 0.6 ? 0.32 : 0.54;
      wEvening = 0.06 + tod.eveningWeight * 0.8;
      break;
  }

  const total = wBusiness + wCasual + wJogger + wTourist + wEvening;
  let roll = rng() * total;

  if ((roll -= wBusiness) <= 0) return 'downtown_business';
  if ((roll -= wCasual) <= 0) return 'residential_casual';
  if ((roll -= wJogger) <= 0) return 'park_jogger';
  if ((roll -= wTourist) <= 0) return 'beach_tourist';
  return 'evening_walker';
}

function pickFrom<T>(list: readonly T[], rng: () => number): T {
  return list[Math.floor(rng() * list.length) % list.length];
}

/**
 * Generates a unique, physically proportioned pedestrian appearance for a district archetype.
 */
export function generatePedestrianAppearance(
  archetype: PedestrianArchetypeId,
  rng: () => number
): PedestrianAppearance {
  const spec = PEDESTRIAN_ARCHETYPES[archetype];
  const heightMeters = 1.63 + rng() * (1.88 - 1.63);
  const heightScale = heightMeters / 1.75;
  const shoulderScale = 0.88 + rng() * (1.14 - 0.88);
  const torsoBulkScale = 0.9 + rng() * (1.12 - 0.9);

  const hairStyle = pickFrom(spec.hairStyles, rng);
  const hairColor =
    hairStyle === 'cap'
      ? pickFrom(PEDESTRIAN_CAP_COLORS, rng)
      : pickFrom(PEDESTRIAN_HAIR_COLORS, rng);

  const hasBackpack = rng() < spec.backpackChance;
  const hasBriefcase = !hasBackpack && rng() < spec.briefcaseChance;
  const hasPhone = rng() < spec.phoneCarryChance;

  return {
    archetype,
    heightMeters,
    heightScale,
    shoulderScale,
    torsoBulkScale,
    skinColor: pickFrom(PEDESTRIAN_SKIN_TONES, rng),
    hairColor,
    hairStyle,
    torsoColor: pickFrom(spec.torsoColors, rng),
    legColor: pickFrom(spec.legColors, rng),
    shoeColor: pickFrom(spec.shoeColors, rng),
    accessoryColor: pickFrom(spec.accessoryColors, rng),
    hasBackpack,
    hasBriefcase,
    hasPhone,
    walkSpeed: spec.walkSpeedMin + rng() * (spec.walkSpeedMax - spec.walkSpeedMin),
    jogSpeed: spec.jogSpeedMin + rng() * (spec.jogSpeedMax - spec.jogSpeedMin),
    prefersJog: rng() < spec.jogChance,
    courage: rng(),
  };
}
