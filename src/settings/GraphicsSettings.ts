export type GraphicsPresetId = 'low' | 'medium' | 'high';
export type ShadowQualityId = 'off' | 'medium' | 'high';
export type CityDensityId = 'low' | 'medium' | 'high';

export interface GraphicsSettingsConfig {
  preset: GraphicsPresetId;
  isAutoPreset: boolean;
  isCustomOverride: boolean;
  pixelRatioCap: number;
  bloomEnabled: boolean;
  shadowQuality: ShadowQualityId;
  cityDensity: CityDensityId;
  trafficDensity: number;
  pedestrianDensity: number;
  parkedDensity: number;
  maxPolice: number;
  fogDistance: number;
  cameraFar: number;
  particleScale: number;
  cameraSensitivity: number;
  showFps: boolean;
}

export interface DeviceHardwareProbe {
  isMobile: boolean;
  hardwareConcurrency: number;
  deviceMemoryGb: number | null;
  maxTextureSize: number;
  isSoftwareGl: boolean;
}

export interface GraphicsPresetSpec {
  readonly id: GraphicsPresetId;
  readonly label: string;
  readonly subtitle: string;
  readonly pixelRatioCap: number;
  readonly bloomEnabled: boolean;
  readonly shadowQuality: ShadowQualityId;
  readonly cityDensity: CityDensityId;
  readonly trafficDensity: number;
  readonly pedestrianDensity: number;
  readonly parkedDensity: number;
  readonly maxPoliceDesktop: number;
  readonly maxPoliceMobile: number;
  readonly fogDistance: number;
  readonly cameraFar: number;
  readonly particleScale: number;
}

export const GRAPHICS_STORAGE_KEY = 'gta_sandbox_graphics_v1';

export const GRAPHICS_PRESET_SPECS: Record<GraphicsPresetId, GraphicsPresetSpec> = {
  low: {
    id: 'low',
    label: 'Low',
    subtitle: 'Максимум FPS для бюджетных смартфонов и встроенной графики',
    pixelRatioCap: 1.0,
    bloomEnabled: false,
    shadowQuality: 'off',
    cityDensity: 'low',
    trafficDensity: 8,
    pedestrianDensity: 18,
    parkedDensity: 4,
    maxPoliceDesktop: 2,
    maxPoliceMobile: 2,
    fogDistance: 420,
    cameraFar: 650,
    particleScale: 0.45,
  },
  medium: {
    id: 'medium',
    label: 'Medium',
    subtitle: 'Оптимальный баланс красоты и 60 FPS для смартфонов и ноутбуков',
    pixelRatioCap: 1.5,
    bloomEnabled: true,
    shadowQuality: 'medium',
    cityDensity: 'medium',
    trafficDensity: 16,
    pedestrianDensity: 42,
    parkedDensity: 6,
    maxPoliceDesktop: 3,
    maxPoliceMobile: 2,
    fogDistance: 680,
    cameraFar: 1100,
    particleScale: 0.75,
  },
  high: {
    id: 'high',
    label: 'High',
    subtitle: 'Максимальная детализация, мягкие тени и плотный трафик для ПК',
    pixelRatioCap: 2.0,
    bloomEnabled: true,
    shadowQuality: 'high',
    cityDensity: 'high',
    trafficDensity: 26,
    pedestrianDensity: 85,
    parkedDensity: 10,
    maxPoliceDesktop: 3,
    maxPoliceMobile: 3,
    fogDistance: 980,
    cameraFar: 1600,
    particleScale: 1.0,
  },
};

export const CITY_DENSITY_COUNTS: Record<
  CityDensityId,
  {
    trafficDensity: number;
    pedestrianDensity: number;
    parkedDensity: number;
    maxPoliceDesktop: number;
    maxPoliceMobile: number;
    particleScale: number;
  }
> = {
  low: {
    trafficDensity: 8,
    pedestrianDensity: 18,
    parkedDensity: 4,
    maxPoliceDesktop: 2,
    maxPoliceMobile: 2,
    particleScale: 0.45,
  },
  medium: {
    trafficDensity: 16,
    pedestrianDensity: 42,
    parkedDensity: 6,
    maxPoliceDesktop: 3,
    maxPoliceMobile: 2,
    particleScale: 0.75,
  },
  high: {
    trafficDensity: 26,
    pedestrianDensity: 85,
    parkedDensity: 10,
    maxPoliceDesktop: 3,
    maxPoliceMobile: 3,
    particleScale: 1.0,
  },
};

export function clampCameraSensitivity(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Math.max(0.5, Math.min(2.0, Math.round(value * 20) / 20));
}

/**
 * Pure deterministic hardware tier classification:
 * - Budget/older mobile (<= 4 cores OR <= 4 GB RAM OR maxTextureSize <= 4096) -> 'low'
 * - Modern mobile OR standard laptop (< 8 cores) -> 'medium'
 * - Desktop / high-core laptop (>= 8 cores, non-mobile, >= 8192 tex) -> 'high'
 */
export function recommendGraphicsPreset(probe: DeviceHardwareProbe): GraphicsPresetId {
  const cores = Math.max(1, probe.hardwareConcurrency || 4);
  const ram = probe.deviceMemoryGb;
  const maxTex = probe.maxTextureSize || 8192;

  if (probe.isSoftwareGl) {
    return 'medium';
  }

  if (probe.isMobile) {
    if (cores <= 4 || (ram !== null && ram <= 4) || maxTex <= 4096) {
      return 'low';
    }
    return 'medium';
  }

  if (cores <= 2 || (ram !== null && ram <= 2) || maxTex <= 4096) {
    return 'low';
  }

  if (cores >= 8 && (ram === null || ram >= 8) && maxTex >= 8192) {
    return 'high';
  }

  return 'medium';
}

/**
 * Probes browser runtime hardware signals safely (never throws in SSR / Node).
 */
export function probeDeviceHardware(isMobile: boolean, isSoftwareGl = false): DeviceHardwareProbe {
  if (typeof navigator === 'undefined') {
    return {
      isMobile,
      hardwareConcurrency: 6,
      deviceMemoryGb: null,
      maxTextureSize: 8192,
      isSoftwareGl,
    };
  }

  const nav = navigator as Navigator & { deviceMemory?: number };
  const hardwareConcurrency =
    typeof nav.hardwareConcurrency === 'number' && Number.isFinite(nav.hardwareConcurrency)
      ? nav.hardwareConcurrency
      : isMobile
        ? 4
        : 6;
  const deviceMemoryGb =
    typeof nav.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
      ? nav.deviceMemory
      : null;

  let maxTextureSize = 8192;
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (gl) {
        const reported = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
        if (Number.isFinite(reported) && reported > 0) {
          maxTextureSize = reported;
        }
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    } catch {
      // Keep default 8192 fallback
    }
  }

  return {
    isMobile,
    hardwareConcurrency,
    deviceMemoryGb,
    maxTextureSize,
    isSoftwareGl,
  };
}

/**
 * Builds a complete GraphicsSettingsConfig from a named preset while preserving
 * user preference fields (cameraSensitivity, showFps).
 */
export function buildPresetGraphicsSettings(
  preset: GraphicsPresetId,
  isMobile: boolean,
  options: {
    isAutoPreset?: boolean;
    cameraSensitivity?: number;
    showFps?: boolean;
  } = {}
): GraphicsSettingsConfig {
  const spec = GRAPHICS_PRESET_SPECS[preset];
  return {
    preset: spec.id,
    isAutoPreset: options.isAutoPreset ?? false,
    isCustomOverride: false,
    pixelRatioCap: spec.pixelRatioCap,
    bloomEnabled: spec.bloomEnabled,
    shadowQuality: spec.shadowQuality,
    cityDensity: spec.cityDensity,
    trafficDensity: spec.trafficDensity,
    pedestrianDensity: spec.pedestrianDensity,
    parkedDensity: spec.parkedDensity,
    maxPolice: isMobile ? spec.maxPoliceMobile : spec.maxPoliceDesktop,
    fogDistance: spec.fogDistance,
    cameraFar: spec.cameraFar,
    particleScale: spec.particleScale,
    cameraSensitivity: clampCameraSensitivity(options.cameraSensitivity ?? 1.0),
    showFps: options.showFps ?? true,
  };
}

/**
 * Applies a manual override on top of current graphics settings and keeps derived
 * density counts & custom flag consistent.
 */
export function applyManualGraphicsPatch(
  current: GraphicsSettingsConfig,
  patch: Partial<
    Pick<
      GraphicsSettingsConfig,
      'bloomEnabled' | 'shadowQuality' | 'cityDensity' | 'cameraSensitivity' | 'showFps'
    >
  >,
  isMobile: boolean
): GraphicsSettingsConfig {
  const next: GraphicsSettingsConfig = {
    ...current,
    ...patch,
    cameraSensitivity: clampCameraSensitivity(
      patch.cameraSensitivity ?? current.cameraSensitivity
    ),
  };

  if (patch.cityDensity) {
    const counts = CITY_DENSITY_COUNTS[patch.cityDensity];
    next.trafficDensity = counts.trafficDensity;
    next.pedestrianDensity = counts.pedestrianDensity;
    next.parkedDensity = counts.parkedDensity;
    next.maxPolice = isMobile ? counts.maxPoliceMobile : counts.maxPoliceDesktop;
    next.particleScale = counts.particleScale;
  }

  const baseSpec = GRAPHICS_PRESET_SPECS[next.preset];
  const matchesPreset =
    next.bloomEnabled === baseSpec.bloomEnabled &&
    next.shadowQuality === baseSpec.shadowQuality &&
    next.cityDensity === baseSpec.cityDensity;
  next.isCustomOverride = !matchesPreset;
  if (next.isCustomOverride) {
    next.isAutoPreset = false;
  }

  return next;
}

/**
 * Computes exponential fog density corresponding to target visibility distance (m).
 * Matches our coastal world scale where ~680m feels like crisp California aerial haze.
 */
export function fogDistanceToExp2Density(fogDistanceMeters: number): number {
  const clamped = Math.max(220, Math.min(1600, fogDistanceMeters));
  // Calibrated so 420m -> ~0.00125, 680m -> ~0.00072, 980m -> ~0.00048
  return Number((0.49 / clamped).toFixed(6));
}

interface StoredGraphicsPayload {
  preset?: GraphicsPresetId;
  isAutoPreset?: boolean;
  bloomEnabled?: boolean;
  shadowQuality?: ShadowQualityId;
  cityDensity?: CityDensityId;
  cameraSensitivity?: number;
  showFps?: boolean;
}

function isValidPreset(v: unknown): v is GraphicsPresetId {
  return v === 'low' || v === 'medium' || v === 'high';
}

function isValidShadow(v: unknown): v is ShadowQualityId {
  return v === 'off' || v === 'medium' || v === 'high';
}

function isValidDensity(v: unknown): v is CityDensityId {
  return v === 'low' || v === 'medium' || v === 'high';
}

function getSafeGraphicsStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore SecurityError in Safari Private Mode / sandboxed iframes
  }
  return null;
}

export function loadStoredGraphicsSettings(
  probe: DeviceHardwareProbe,
  storage?: Pick<Storage, 'getItem'> | null
): GraphicsSettingsConfig {
  const autoPreset = recommendGraphicsPreset(probe);
  const fallback = buildPresetGraphicsSettings(autoPreset, probe.isMobile, {
    isAutoPreset: true,
    cameraSensitivity: 1.0,
    showFps: true,
  });

  const target = storage === undefined ? getSafeGraphicsStorage() : storage;
  if (!target) return fallback;

  try {
    const raw = target.getItem(GRAPHICS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as StoredGraphicsPayload;
    const preset: GraphicsPresetId = isValidPreset(parsed.preset) ? parsed.preset : autoPreset;
    const base = buildPresetGraphicsSettings(preset, probe.isMobile, {
      isAutoPreset: Boolean(parsed.isAutoPreset),
      cameraSensitivity:
        typeof parsed.cameraSensitivity === 'number' ? parsed.cameraSensitivity : 1.0,
      showFps: typeof parsed.showFps === 'boolean' ? parsed.showFps : true,
    });

    return applyManualGraphicsPatch(
      base,
      {
        bloomEnabled:
          typeof parsed.bloomEnabled === 'boolean' ? parsed.bloomEnabled : base.bloomEnabled,
        shadowQuality: isValidShadow(parsed.shadowQuality)
          ? parsed.shadowQuality
          : base.shadowQuality,
        cityDensity: isValidDensity(parsed.cityDensity) ? parsed.cityDensity : base.cityDensity,
        cameraSensitivity: base.cameraSensitivity,
        showFps: base.showFps,
      },
      probe.isMobile
    );
  } catch {
    return fallback;
  }
}

export function saveStoredGraphicsSettings(
  settings: GraphicsSettingsConfig,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const target = storage === undefined ? getSafeGraphicsStorage() : storage;
  if (!target) return;
  try {
    const payload: StoredGraphicsPayload = {
      preset: settings.preset,
      isAutoPreset: settings.isAutoPreset,
      bloomEnabled: settings.bloomEnabled,
      shadowQuality: settings.shadowQuality,
      cityDensity: settings.cityDensity,
      cameraSensitivity: clampCameraSensitivity(settings.cameraSensitivity),
      showFps: settings.showFps,
    };
    target.setItem(GRAPHICS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function clearStoredGraphicsSettings(
  storage?: Pick<Storage, 'removeItem'> | null
): void {
  const target = storage === undefined ? getSafeGraphicsStorage() : storage;
  if (!target) return;
  try {
    target.removeItem(GRAPHICS_STORAGE_KEY);
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function formatGraphicsSummaryLabel(settings: GraphicsSettingsConfig): string {
  const baseLabel = GRAPHICS_PRESET_SPECS[settings.preset].label;
  if (settings.isCustomOverride) {
    return `${baseLabel} (Свои)`;
  }
  if (settings.isAutoPreset) {
    return `${baseLabel} (Авто)`;
  }
  return baseLabel;
}
