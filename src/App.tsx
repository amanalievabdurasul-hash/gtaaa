import { useCallback, useEffect, useRef, useState } from 'react';
import type { NavigationGraphStats } from './ai/NavigationGraph';
import { type VehicleCameraModeDef, getCameraModeDef } from './camera/cameraMath';
import {
  type AppPhase,
  type CarTestUIState,
  type CityTeleportId,
  type DriveTelemetryUIState,
  type GameMode,
  type GarageUIState,
  type PoliceUIState,
  GameEngine,
  detectTouchDevice,
} from './engine/GameEngine';
import type { PerformanceStats } from './engine/engineMath';
import type { InputManager } from './engine/InputManager';
import type { VehicleInteractionUiState } from './gameplay/VehicleInteraction';
import {
  type DistrictInfo,
  formatGpsDistance,
} from './navigation/GPSPathfinder';
import {
  type GraphicsPresetId,
  type GraphicsSettingsConfig,
  clearStoredGraphicsSettings,
  loadStoredGraphicsSettings,
  probeDeviceHardware,
  recommendGraphicsPreset,
} from './settings/GraphicsSettings';
import { InteractionPrompt } from './ui/InteractionPrompt';
import { type ControlMode, PerformanceHUD } from './ui/PerformanceHUD';
import { TouchControls } from './ui/TouchControls';
import {
  type GarageSpawnRequest,
  VehicleSpawnerMenu,
} from './ui/VehicleSpawnerMenu';
import { VehicleTuningPanel } from './ui/VehicleTuningPanel';
import { FullMapModal, type FullMapSnapshot } from './ui/hud/FullMapModal';
import {
  GameHUD,
  type HudToastItem,
  type HudToastTone,
  type SpeedometerDomRefs,
} from './ui/hud/GameHUD';
import { LoadingScreen } from './ui/menus/LoadingScreen';
import { MainMenu } from './ui/menus/MainMenu';
import { PauseMenu } from './ui/menus/PauseMenu';
import type { AssetLoadingProgress } from './vehicles/VehicleAssetLoader';
import type { GaragePaintSwatch } from './vehicles/VehicleSpawner';
import { CAR_PAINT_PRESETS } from './vehicles/vehicleMath';
import type { TimePresetId } from './world/dayNightMath';

const INITIAL_INTERACTION_STATE: VehicleInteractionUiState = {
  state: 'ON_FOOT',
  canEnter: false,
  isDriving: false,
  nearbyVehicleId: null,
  nearbyVehicleType: null,
  nearbyVehicleName: null,
  activeVehicleId: null,
  activeVehicleType: null,
  activeVehicleName: null,
  activeVehicleFlooded: false,
};

const INITIAL_DISTRICT: DistrictInfo = {
  id: 'downtown',
  name: 'DOWNTOWN',
  subtitle: 'Деловой центр',
};

function detectNarrowViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 768 || window.innerHeight < 460;
}

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const inputManagerRef = useRef<InputManager | null>(null);

  // Zero-rerender imperative DOM refs for 60 FPS speedometer & RPM bar
  const speedometerRefs = useRef<SpeedometerDomRefs>({
    speedEl: null,
    gearEl: null,
    rpmFillEl: null,
    driftEl: null,
    containerEl: null,
  });
  const lastDomSpeedRef = useRef<number>(-1);
  const lastDomGearRef = useRef<string>('');
  const lastDomDriftRef = useRef<boolean>(false);
  const lastDomRpmBucketRef = useRef<number>(-1);

  // Updated at most 4 times/sec from GameEngine's throttled callback
  const [stats, setStats] = useState<PerformanceStats | null>(null);
  const [navStats, setNavStats] = useState<NavigationGraphStats | null>(null);
  const [gameMode, setGameMode] = useState<GameMode>('onfoot');
  const [driveTelemetry, setDriveTelemetry] = useState<DriveTelemetryUIState>({
    speedKmh: 0,
    gearLabel: 'N',
    rpm: 0.14,
    isBraking: false,
    isReversing: false,
    isDrifting: false,
    slipIntensity: 0,
  });
  const [interactionState, setInteractionState] = useState<VehicleInteractionUiState>(
    INITIAL_INTERACTION_STATE
  );
  const [graphVisible, setGraphVisible] = useState(false);
  const [collidersVisible, setCollidersVisible] = useState(false);
  const [timePaused, setTimePaused] = useState(false);
  const [timeScale, setTimeScale] = useState(1);
  const [timePresetLabel, setTimePresetLabel] = useState('Закат');
  const [activeTimePresetId, setActiveTimePresetId] = useState<TimePresetId>('sunset');
  const [bloomEnabled, setBloomEnabled] = useState(() => !detectTouchDevice());
  const [audioMuted, setAudioMuted] = useState(false);
  const [audioVolume, setAudioVolume] = useState(0.75);
  const [audioEngineVolume, setAudioEngineVolume] = useState(1.0);
  const [audioSfxVolume, setAudioSfxVolume] = useState(1.0);
  const [audioAmbientVolume, setAudioAmbientVolume] = useState(1.0);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [trafficEnabled, setTrafficEnabled] = useState(true);
  const [pedsEnabled, setPedsEnabled] = useState(true);
  const [aiRaysVisible, setAiRaysVisible] = useState(false);
  const [carTest, setCarTest] = useState<CarTestUIState>({
    vehicleId: 'fleet_sports',
    vehicleType: 'sports',
    vehicleName: 'Спорткар',
    paintName: CAR_PAINT_PRESETS[0].name,
    paintCssHex: CAR_PAINT_PRESETS[0].cssHex,
    headlightsManual: false,
    hazard: false,
  });
  const [engineReady, setEngineReady] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [webglContextLost, setWebglContextLost] = useState(false);
  const [controlMode, setControlMode] = useState<ControlMode>(() =>
    detectTouchDevice() ? 'touch' : 'pc'
  );
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() => detectNarrowViewport());

  // Step 29: AppPhase FSM, LoadingScreen progress, Live Graphics Settings
  const [appPhase, setAppPhase] = useState<AppPhase>('LOADING');
  const [loadingPercent, setLoadingPercent] = useState(6);
  const [loadingStage, setLoadingStage] = useState('Подготовка 3D-движка Sunset Bay…');
  const [showLoadingOverlay, setShowLoadingOverlay] = useState(true);
  const [loadingFadingOut, setLoadingFadingOut] = useState(false);
  const [recommendedPreset, setRecommendedPreset] = useState<GraphicsPresetId>(() =>
    recommendGraphicsPreset(probeDeviceHardware(detectTouchDevice(), false))
  );
  const [graphicsSettings, setGraphicsSettings] = useState<GraphicsSettingsConfig>(() =>
    loadStoredGraphicsSettings(probeDeviceHardware(detectTouchDevice(), false))
  );

  // Step 27 HUD, Radar, GPS & Collapsible Debug Drawer state
  const [debugHudOpen, setDebugHudOpen] = useState(false);
  const [fullMapOpen, setFullMapOpen] = useState(false);
  const [fullMapSnapshot, setFullMapSnapshot] = useState<FullMapSnapshot | null>(null);
  const [radarExpanded, setRadarExpanded] = useState(false);
  const [district, setDistrict] = useState<DistrictInfo>(INITIAL_DISTRICT);
  const [districtBanner, setDistrictBanner] = useState<DistrictInfo | null>(null);
  const [hasGpsRoute, setHasGpsRoute] = useState(false);
  const [gpsDistanceMeters, setGpsDistanceMeters] = useState<number | null>(null);
  const [vehicleHealth01, setVehicleHealth01] = useState(1);
  const [isSprinting, setIsSprinting] = useState(false);
  const [toasts, setToasts] = useState<HudToastItem[]>([]);

  // Step 28 Police & Wanted Chase state (0★ hidden by default)
  const [policeState, setPoliceState] = useState<PoliceUIState>({
    wantedLevel: 0,
    phase: 'NONE',
    evasionProgress01: 0,
    arrestProgress01: 0,
    copsActive: 0,
    copsMax: 3,
    playerSirenOn: false,
  });

  const [tuningOpen, setTuningOpen] = useState(false);
  const [garageOpen, setGarageOpen] = useState(false);
  const [garageState, setGarageState] = useState<GarageUIState>({
    activeVehicleCount: 1,
    maxVehicleBudget: 15,
    manualSpawnCount: 0,
    maxManualSpawn: 4,
    canRepaintCurrent: false,
    currentVehicleLabel: null,
    canFlipCurrent: true,
  });
  const [vehicleCameraMode, setVehicleCameraMode] = useState<VehicleCameraModeDef>(() =>
    getCameraModeDef('chase_near')
  );
  const [assetLoading, setAssetLoading] = useState<AssetLoadingProgress>({
    loading: false,
    loadedCount: 0,
    totalCount: 0,
    currentLabel: '',
  });
  const [isUnderwater, setIsUnderwater] = useState(false);
  const [isSwimming, setIsSwimming] = useState(false);

  const radarCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const radarExpandTimerRef = useRef<number | null>(null);
  const districtBannerTimerRef = useRef<number | null>(null);
  const loadingFadeTimerRef = useRef<number | null>(null);
  const loadingHideTimerRef = useRef<number | null>(null);
  const toastIdCounterRef = useRef(1);
  const toastTimersRef = useRef<Map<number, number>>(new Map());

  const isMobileLayout = controlMode === 'touch' || isNarrowViewport;

  // Mirror top-level appPhase onto document.body.dataset.state for crisp lifecycle & automation state
  useEffect(() => {
    const bodyState =
      appPhase === 'LOADING'
        ? 'loading'
        : appPhase === 'MAIN_MENU'
          ? 'title'
          : appPhase === 'PAUSED'
            ? 'paused'
            : 'playing';
    document.body.dataset.state = bodyState;
    return () => {
      delete document.body.dataset.state;
    };
  }, [appPhase]);

  const pushToast = useCallback(
    (text: string, tone: HudToastTone = 'neutral', durationMs = 2200) => {
      const id = toastIdCounterRef.current++;
      setToasts((prev) => {
        const next = [...prev, { id, text, tone }];
        return next.length > 3 ? next.slice(next.length - 3) : next;
      });
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, durationMs);
      toastTimersRef.current.set(id, timer);
    },
    []
  );

  // Track viewport size for responsive Desktop <-> Mobile HUD layout
  useEffect(() => {
    const onResize = () => {
      setIsNarrowViewport(detectNarrowViewport());
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  // Sync mobile layout flag to RadarRenderer
  useEffect(() => {
    engineRef.current?.setRadarMobileLayout(isMobileLayout);
    if (isMobileLayout && radarExpanded) {
      setRadarExpanded(false);
      engineRef.current?.setRadarExpanded(false);
    }
  }, [isMobileLayout, radarExpanded]);

  // Attach/detach radar canvas cleanly whenever MinimapWidget mounts or unmounts
  const handleRadarCanvasMount = useCallback((canvas: HTMLCanvasElement | null) => {
    radarCanvasRef.current = canvas;
    engineRef.current?.attachRadarCanvas(canvas);
  }, []);

  // Imperative 60 FPS speedometer DOM updater (zero React re-renders)
  const updateSpeedometerDom = useCallback(
    (
      speedKmh: number,
      rpm01: number,
      gearLabel: string,
      isDrifting: boolean,
      _isReversing: boolean
    ) => {
      const refs = speedometerRefs.current;
      if (refs.speedEl && speedKmh !== lastDomSpeedRef.current) {
        lastDomSpeedRef.current = speedKmh;
        refs.speedEl.textContent = String(speedKmh);
      }
      if (refs.gearEl && gearLabel !== lastDomGearRef.current) {
        lastDomGearRef.current = gearLabel;
        refs.gearEl.textContent = gearLabel;
        if (gearLabel === 'R') {
          refs.gearEl.className =
            refs.gearEl.className
              .replace(/text-\S+|border-\S+|bg-\S+/g, '')
              .trim() + ' text-rose-300 border-rose-400/45 bg-rose-500/20';
        } else if (gearLabel === 'N') {
          refs.gearEl.className =
            refs.gearEl.className
              .replace(/text-\S+|border-\S+|bg-\S+/g, '')
              .trim() + ' text-zinc-200 border-white/15 bg-white/[0.06]';
        } else {
          refs.gearEl.className =
            refs.gearEl.className
              .replace(/text-\S+|border-\S+|bg-\S+/g, '')
              .trim() + ' text-amber-300 border-amber-400/45 bg-amber-500/18';
        }
      }
      if (refs.rpmFillEl) {
        const rpmPct = Math.round(Math.max(0, Math.min(1, rpm01)) * 100);
        refs.rpmFillEl.style.width = `${rpmPct}%`;
        const bucket = rpmPct >= 88 ? 2 : rpmPct >= 70 ? 1 : 0;
        if (bucket !== lastDomRpmBucketRef.current) {
          lastDomRpmBucketRef.current = bucket;
          refs.rpmFillEl.className =
            bucket === 2
              ? 'h-full rounded-full bg-rose-500'
              : bucket === 1
                ? 'h-full rounded-full bg-amber-400'
                : 'h-full rounded-full bg-emerald-400';
        }
      }
      if (isDrifting !== lastDomDriftRef.current) {
        lastDomDriftRef.current = isDrifting;
        if (refs.driftEl) {
          refs.driftEl.classList.toggle('hidden', !isDrifting);
        }
        if (refs.containerEl) {
          refs.containerEl.dataset.drifting = isDrifting ? 'true' : 'false';
          refs.containerEl.classList.toggle('border-orange-400/70', isDrifting);
          refs.containerEl.classList.toggle('border-white/15', !isDrifting);
        }
      }
    },
    []
  );

  // Reset cached speedometer DOM sentinels whenever entering drive mode so fresh DOM nodes get synced immediately
  useEffect(() => {
    if (gameMode === 'drive') {
      lastDomSpeedRef.current = -1;
      lastDomGearRef.current = '';
      lastDomDriftRef.current = false;
      lastDomRpmBucketRef.current = -1;
    }
  }, [gameMode, isMobileLayout, fullMapOpen]);

  useEffect(() => {
    const container = canvasMountRef.current;
    if (!container) return;

    let cancelled = false;
    let bootRafId: number | null = null;

    bootRafId = window.requestAnimationFrame(() => {
      bootRafId = null;
      if (cancelled) return;

      try {
        const engine = new GameEngine(container, {
          onLoadProgress: (percent, stageLabel) => {
            if (cancelled) return;
            setLoadingPercent(percent);
            setLoadingStage(stageLabel);
          },
          onGraphicsSettingsChange: (nextSettings) => {
            if (cancelled) return;
            setGraphicsSettings(nextSettings);
            setBloomEnabled(nextSettings.bloomEnabled);
          },
          onAppPhaseChange: (nextPhase) => {
            if (cancelled) return;
            setAppPhase(nextPhase);
          },
          onStatsUpdate: (nextStats) => {
            setStats(nextStats);
            if (typeof nextStats.timePaused === 'boolean') {
              setTimePaused(nextStats.timePaused);
            }
            if (typeof nextStats.timeScale === 'number') {
              setTimeScale(nextStats.timeScale);
            }
            if (nextStats.timePresetLabel) {
              setTimePresetLabel(nextStats.timePresetLabel);
            }
            if (typeof nextStats.bloomEnabled === 'boolean') {
              setBloomEnabled(nextStats.bloomEnabled);
            }
            if (typeof nextStats.trafficEnabled === 'boolean') {
              setTrafficEnabled(nextStats.trafficEnabled);
            }
            if (typeof nextStats.pedsEnabled === 'boolean') {
              setPedsEnabled(nextStats.pedsEnabled);
            }
          },
          onDriveTelemetry: (nextTelemetry) => {
            setDriveTelemetry(nextTelemetry);
          },
          onSpeedometerFrame: updateSpeedometerDom,
          onGameModeChange: (nextMode) => {
            setGameMode(nextMode);
          },
          onInteractionChange: (nextInteraction) => {
            setInteractionState(nextInteraction);
          },
          onCarTestStateChange: (nextCarState) => {
            setCarTest(nextCarState);
          },
          onAssetLoadingProgress: (nextProgress) => {
            setAssetLoading(nextProgress);
          },
          onUnderwaterChange: (underwater) => {
            setIsUnderwater(underwater);
          },
          onSwimmingChange: (swimming) => {
            setIsSwimming(swimming);
          },
          onAudioStateChange: (nextAudio) => {
            setAudioMuted(nextAudio.muted);
            setAudioVolume(nextAudio.masterVolume);
            setAudioEngineVolume(nextAudio.engineVolume);
            setAudioSfxVolume(nextAudio.sfxVolume);
            setAudioAmbientVolume(nextAudio.ambientVolume);
            setAudioUnlocked(nextAudio.unlocked);
          },
          onDistrictChange: (nextDistrict) => {
            setDistrict(nextDistrict);
            setDistrictBanner(nextDistrict);
            if (districtBannerTimerRef.current !== null) {
              window.clearTimeout(districtBannerTimerRef.current);
            }
            districtBannerTimerRef.current = window.setTimeout(() => {
              districtBannerTimerRef.current = null;
              setDistrictBanner(null);
            }, 2600);
          },
          onGpsStateChange: (active, distMeters) => {
            setHasGpsRoute(active);
            setGpsDistanceMeters(distMeters);
          },
          onGpsArrival: () => {
            pushToast('Вы прибыли в пункт назначения', 'gps', 2600);
          },
          onHudStatusChange: (status) => {
            setVehicleHealth01(status.vehicleHealth01);
            setIsSprinting(status.isSprinting);
          },
          onPoliceStateChange: (nextPolice) => {
            setPoliceState(nextPolice);
          },
          onPoliceEvaded: () => {
            pushToast('Вы оторвались от погони!', 'success', 2800);
          },
          onPoliceSirenToggled: (active) => {
            pushToast(active ? 'Сирена включена' : 'Сирена выключена', 'neutral', 1600);
          },
          onContextLost: () => {
            setWebglContextLost(true);
          },
          onContextRestored: () => {
            setWebglContextLost(false);
          },
        });
        engineRef.current = engine;
        inputManagerRef.current = engine.inputManager;

        void engine
          .initialize()
          .then(() => {
            if (cancelled) return;

            engine.setRadarMobileLayout(detectTouchDevice() || detectNarrowViewport());
            if (radarCanvasRef.current) {
              engine.attachRadarCanvas(radarCanvasRef.current);
            }
            setNavStats(engine.getNavigationStats());
            setGameMode(engine.getGameMode());
            setInteractionState(engine.getInteractionState());
            setVehicleCameraMode(engine.getVehicleCameraModeDef());
            const initialTime = engine.getTimeState();
            setTimePaused(initialTime.paused);
            setTimeScale(initialTime.timeScale);
            setTimePresetLabel(initialTime.nearestPreset.label);
            setActiveTimePresetId(initialTime.nearestPreset.id);
            setBloomEnabled(engine.isBloomEnabled());
            const initialAudio = engine.getAudioUIState();
            setAudioMuted(initialAudio.muted);
            setAudioVolume(initialAudio.masterVolume);
            setAudioEngineVolume(initialAudio.engineVolume);
            setAudioSfxVolume(initialAudio.sfxVolume);
            setAudioAmbientVolume(initialAudio.ambientVolume);
            setAudioUnlocked(initialAudio.unlocked);
            setTrafficEnabled(engine.isTrafficEnabled());
            setPedsEnabled(engine.isPedestriansEnabled());
            setAiRaysVisible(engine.isTrafficAiRaysVisible());
            setCarTest(engine.getCarTestState());
            setGarageState(engine.getGarageState());
            setDistrict(engine.getCurrentDistrict());
            setVehicleHealth01(engine.getActiveVehicleHealth01());
            setPoliceState(engine.getPoliceUIState());
            setRecommendedPreset(engine.getRecommendedGraphicsPreset());
            setGraphicsSettings(engine.getGraphicsSettings());
            setEngineReady(true);

            if (engine.isAutoStartRequested()) {
              setAppPhase('PLAYING');
              setLoadingFadingOut(false);
              setShowLoadingOverlay(false);
            } else {
              setAppPhase('MAIN_MENU');
              loadingFadeTimerRef.current = window.setTimeout(() => {
                loadingFadeTimerRef.current = null;
                setLoadingFadingOut(true);
                loadingHideTimerRef.current = window.setTimeout(() => {
                  loadingHideTimerRef.current = null;
                  setShowLoadingOverlay(false);
                }, 520);
              }, 450);
            }
          })
          .catch((err: unknown) => {
            if (cancelled) return;
            const message =
              err instanceof Error ? err.message : 'Не удалось инициализировать 3D-мир.';
            setWebglError(`Ошибка инициализации: ${message}`);
            setShowLoadingOverlay(false);
          });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Не удалось инициализировать WebGLRenderer.';
        setWebglError(`WebGL недоступен: ${message}`);
        setShowLoadingOverlay(false);
      }
    });

    const timersMap = toastTimersRef.current;
    return () => {
      cancelled = true;
      if (bootRafId !== null) {
        window.cancelAnimationFrame(bootRafId);
      }
      if (loadingFadeTimerRef.current !== null) {
        window.clearTimeout(loadingFadeTimerRef.current);
        loadingFadeTimerRef.current = null;
      }
      if (loadingHideTimerRef.current !== null) {
        window.clearTimeout(loadingHideTimerRef.current);
        loadingHideTimerRef.current = null;
      }
      if (radarExpandTimerRef.current !== null) {
        window.clearTimeout(radarExpandTimerRef.current);
        radarExpandTimerRef.current = null;
      }
      if (districtBannerTimerRef.current !== null) {
        window.clearTimeout(districtBannerTimerRef.current);
        districtBannerTimerRef.current = null;
      }
      for (const timer of timersMap.values()) {
        window.clearTimeout(timer);
      }
      timersMap.clear();
      engineRef.current?.dispose();
      engineRef.current = null;
      inputManagerRef.current = null;
      setEngineReady(false);
    };
  }, [pushToast, updateSpeedometerDom]);

  // Keep FullMapModal player/vehicle snapshot fresh while open (~6 Hz)
  useEffect(() => {
    if (!fullMapOpen || !engineRef.current) return;
    setFullMapSnapshot(engineRef.current.getFullMapSnapshot());
    const id = window.setInterval(() => {
      if (engineRef.current) {
        setFullMapSnapshot(engineRef.current.getFullMapSnapshot());
      }
    }, 160);
    return () => window.clearInterval(id);
  }, [fullMapOpen]);

  const handleToggleGameMode = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setGameMode(engine.toggleGameMode());
    setInteractionState(engine.getInteractionState());
  }, []);

  const handleInteract = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.triggerInteract();
  }, []);

  const handleToggleGraph = useCallback(() => {
    setGraphVisible((prev) => {
      const next = !prev;
      engineRef.current?.setGraphDebugVisible(next);
      return next;
    });
  }, []);

  const handleToggleColliders = useCallback(() => {
    setCollidersVisible((prev) => {
      const next = !prev;
      engineRef.current?.setCollidersDebugVisible(next);
      return next;
    });
  }, []);

  const handleToggleTimePause = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextPaused = engine.toggleTimePaused();
    setTimePaused(nextPaused);
  }, []);

  const handleCycleTimePreset = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextPreset = engine.cycleTimePreset();
    setTimePresetLabel(nextPreset.label);
    setActiveTimePresetId(nextPreset.id);
    setStats((prev) => (prev ? { ...prev, timePresetLabel: nextPreset.label } : prev));
  }, []);

  const handleSelectTimePreset = useCallback((presetId: TimePresetId) => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextState = engine.setTimePreset(presetId);
    setActiveTimePresetId(presetId);
    setTimePresetLabel(nextState.nearestPreset.label);
    setStats((prev) =>
      prev
        ? {
            ...prev,
            timeHours: nextState.timeHours,
            timePresetLabel: nextState.nearestPreset.label,
          }
        : prev
    );
  }, []);

  const handleSetTimeSpeedMode = useCallback((mode: 'pause' | '1x' | '5x') => {
    const engine = engineRef.current;
    if (!engine) return;
    if (mode === 'pause') {
      setTimePaused(engine.setTimePausedDirect(true));
    } else if (mode === '5x') {
      setTimePaused(false);
      setTimeScale(engine.setTimeScaleDirect(5));
    } else {
      setTimePaused(false);
      setTimeScale(engine.setTimeScaleDirect(1));
    }
  }, []);

  const handleScrubTime = useCallback((hours: number, commitIbl = false) => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextState = engine.scrubTimeHours(hours, commitIbl);
    setTimePresetLabel(nextState.nearestPreset.label);
    setActiveTimePresetId(nextState.nearestPreset.id);
    setStats((prev) =>
      prev
        ? {
            ...prev,
            timeHours: nextState.timeHours,
            timePresetLabel: nextState.nearestPreset.label,
          }
        : prev
    );
  }, []);

  const handleCycleTimeScale = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextScale = engine.cycleTimeScale();
    setTimeScale(nextScale);
    setStats((prev) => (prev ? { ...prev, timeScale: nextScale } : prev));
  }, []);

  const handleToggleBloom = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextBloom = engine.toggleBloom();
    setBloomEnabled(nextBloom);
  }, []);

  const handleToggleAudio = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextMuted = engine.toggleAudioMuted();
    setAudioMuted(nextMuted);
    setAudioUnlocked(engine.isAudioUnlocked());
    if (!nextMuted) {
      engine.playUiClick();
    }
    pushToast(nextMuted ? 'Звук: Выкл' : 'Звук: Вкл', 'neutral', 1600);
  }, [pushToast]);

  const handleAudioVolumeChange = useCallback((volume01: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextVol = engine.setAudioVolume(volume01);
    setAudioVolume(nextVol);
    setAudioMuted(engine.isAudioMuted());
    setAudioUnlocked(engine.isAudioUnlocked());
  }, []);

  const handleChannelVolumeChange = useCallback(
    (channel: 'engineVolume' | 'sfxVolume' | 'ambientVolume', volume01: number) => {
      const engine = engineRef.current;
      if (!engine) return;
      engine.setAudioChannelVolumes({ [channel]: volume01 });
      if (channel === 'engineVolume') setAudioEngineVolume(volume01);
      else if (channel === 'sfxVolume') setAudioSfxVolume(volume01);
      else setAudioAmbientVolume(volume01);
    },
    []
  );

  // Step 29: Main Menu, Pause Menu, Graphics Presets & Fast City Teleports
  const handleStartFromMenu = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || !engine.isInitialized()) return;
    setShowLoadingOverlay(false);
    setLoadingFadingOut(false);
    engine.startGameFromMenu();
    setAppPhase('PLAYING');
  }, []);

  const handleOpenPause = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || !engine.isInitialized()) return;
    setFullMapOpen(false);
    setGarageOpen(false);
    setTuningOpen(false);
    setDebugHudOpen(false);
    engine.playUiClick();
    engine.setPaused(true);
    setAppPhase('PAUSED');
  }, []);

  const handleResumeFromPause = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.playUiClick();
    engine.setPaused(false);
    setAppPhase('PLAYING');
  }, []);

  const handleReturnToMainMenu = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setFullMapOpen(false);
    setGarageOpen(false);
    setTuningOpen(false);
    setDebugHudOpen(false);
    engine.playUiClick();
    engine.returnToMainMenu();
    setAppPhase('MAIN_MENU');
  }, []);

  const handleSelectGraphicsPreset = useCallback((preset: GraphicsPresetId) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.playUiClick();
    const applied = engine.setGraphicsPreset(preset);
    setGraphicsSettings(applied);
    setBloomEnabled(applied.bloomEnabled);
  }, []);

  const handleResetAutoGraphicsPreset = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.playUiClick();
    const applied = engine.resetAutoGraphicsPreset();
    setGraphicsSettings(applied);
    setBloomEnabled(applied.bloomEnabled);
  }, []);

  const handleUpdateGraphicsConfig = useCallback((next: GraphicsSettingsConfig) => {
    const engine = engineRef.current;
    if (!engine) return;
    const applied = engine.applyGraphicsSettings(next, true);
    setGraphicsSettings(applied);
    setBloomEnabled(applied.bloomEnabled);
  }, []);

  const handleResetAllSettings = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.playUiClick();
    const applied = engine.resetAllSettingsToDefaults();
    setGraphicsSettings(applied);
    setBloomEnabled(applied.bloomEnabled);
    const nextAudio = engine.getAudioUIState();
    setAudioMuted(nextAudio.muted);
    setAudioVolume(nextAudio.masterVolume);
    setAudioEngineVolume(nextAudio.engineVolume);
    setAudioSfxVolume(nextAudio.sfxVolume);
    setAudioAmbientVolume(nextAudio.ambientVolume);
    pushToast('Настройки сброшены по умолчанию', 'success', 2200);
  }, [pushToast]);

  const handleTeleportZone = useCallback(
    (zone: CityTeleportId) => {
      const engine = engineRef.current;
      if (!engine) return;
      const result = engine.teleportToCityZone(zone);
      engine.playUiClick();
      engine.setPaused(false);
      setAppPhase('PLAYING');
      if (result) {
        setDistrict(result.district);
        pushToast(`Телепортация: ${result.label}`, 'gps', 2200);
      }
    },
    [pushToast]
  );

  const handlePauseOpenMap = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setPaused(false);
    setAppPhase('PLAYING');
    setGarageOpen(false);
    setTuningOpen(false);
    engine.playUiClick();
    setFullMapSnapshot(engine.getFullMapSnapshot());
    setFullMapOpen(true);
  }, []);

  const handlePauseOpenGarage = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setPaused(false);
    setAppPhase('PLAYING');
    setFullMapOpen(false);
    setTuningOpen(false);
    engine.playUiClick();
    setGarageState(engine.getGarageState());
    setGarageOpen(true);
  }, []);

  const handlePauseRepairVehicle = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const repaired = engine.repairActiveVehicle();
    engine.playUiClick();
    pushToast(
      repaired ? 'Автомобиль отремонтирован' : 'Автомобиль уже в идеальном состоянии',
      repaired ? 'success' : 'neutral',
      2000
    );
  }, [pushToast]);

  const handleCycleCarPaint = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setCarTest(engine.cycleCarPaint());
  }, []);

  const handleToggleCarHeadlights = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setCarTest(engine.toggleCarHeadlights());
  }, []);

  const handleToggleCarHazard = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setCarTest(engine.toggleCarHazard());
  }, []);

  const handleKeyHAction = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.repairActiveVehicle()) {
      pushToast('Автомобиль отремонтирован', 'success', 2000);
      return;
    }
    setCarTest(engine.toggleCarHazard());
  }, [pushToast]);

  const refreshGarageState = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setGarageState(engine.getGarageState());
  }, []);

  const handleToggleDebugHud = useCallback(() => {
    setDebugHudOpen((prev) => !prev);
  }, []);

  const handleCloseDebugHud = useCallback(() => {
    setDebugHudOpen(false);
  }, []);

  const handleToggleFullMap = useCallback(() => {
    setFullMapOpen((prev) => {
      const next = !prev;
      if (next) {
        setGarageOpen(false);
        setTuningOpen(false);
        inputManagerRef.current?.resetVirtualInputs();
        if (engineRef.current) {
          engineRef.current.playUiClick();
          setFullMapSnapshot(engineRef.current.getFullMapSnapshot());
        }
      }
      return next;
    });
  }, []);

  const handleCloseFullMap = useCallback(() => {
    setFullMapOpen(false);
  }, []);

  const handleSetWaypoint = useCallback(
    (worldX: number, worldZ: number) => {
      const engine = engineRef.current;
      if (!engine) return;
      const route = engine.setGpsWaypoint(worldX, worldZ);
      engine.playUiClick();
      setFullMapSnapshot(engine.getFullMapSnapshot());
      if (route) {
        pushToast(
          `Маршрут построен · ${formatGpsDistance(route.totalDistanceMeters)}`,
          'gps',
          2200
        );
      }
    },
    [pushToast]
  );

  const handleClearWaypoint = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.clearGpsWaypoint();
    engine.playUiClick();
    setFullMapSnapshot(engine.getFullMapSnapshot());
    pushToast('Маршрут GPS сброшен', 'neutral', 1600);
  }, [pushToast]);

  const handleToggleRadarExpand = useCallback(() => {
    if (isMobileLayout) return;
    if (radarExpandTimerRef.current !== null) {
      window.clearTimeout(radarExpandTimerRef.current);
      radarExpandTimerRef.current = null;
    }
    setRadarExpanded((prev) => {
      const next = !prev;
      engineRef.current?.setRadarExpanded(next);
      if (next) {
        radarExpandTimerRef.current = window.setTimeout(() => {
          radarExpandTimerRef.current = null;
          setRadarExpanded(false);
          engineRef.current?.setRadarExpanded(false);
        }, 5000);
      }
      return next;
    });
  }, [isMobileLayout]);

  const handleToggleTuning = useCallback(() => {
    setTuningOpen((prev) => {
      const next = !prev;
      if (next) {
        setGarageOpen(false);
        setFullMapOpen(false);
        inputManagerRef.current?.resetVirtualInputs();
      }
      return next;
    });
  }, []);

  const handleCloseTuning = useCallback(() => {
    setTuningOpen(false);
  }, []);

  const handleToggleGarage = useCallback(() => {
    setGarageOpen((prev) => {
      const next = !prev;
      if (next) {
        setTuningOpen(false);
        setFullMapOpen(false);
        inputManagerRef.current?.resetVirtualInputs();
        const engine = engineRef.current;
        if (engine) {
          setGarageState(engine.getGarageState());
        }
      }
      return next;
    });
  }, []);

  const handleCloseGarage = useCallback(() => {
    setGarageOpen(false);
  }, []);

  const handleGarageSpawn = useCallback(
    (req: GarageSpawnRequest): string | null => {
      const engine = engineRef.current;
      if (!engine) return null;
      const msg = engine.spawnVehicleFromGarage(
        req.manifestId,
        req.paintHex,
        req.paintName,
        req.enterImmediately
      );
      setCarTest(engine.getCarTestState());
      setInteractionState(engine.getInteractionState());
      setGameMode(engine.getGameMode());
      refreshGarageState();
      if (req.enterImmediately) {
        setGarageOpen(false);
      }
      return msg;
    },
    [refreshGarageState]
  );

  const handleGaragePaint = useCallback(
    (swatch: GaragePaintSwatch): string | null => {
      const engine = engineRef.current;
      if (!engine) return null;
      const msg = engine.paintActiveOrNearbyVehicle(swatch.hex, swatch.name);
      setCarTest(engine.getCarTestState());
      refreshGarageState();
      return msg;
    },
    [refreshGarageState]
  );

  const handleGarageFlip = useCallback((): string | null => {
    const engine = engineRef.current;
    if (!engine) return null;
    const msg = engine.flipActiveVehicle();
    refreshGarageState();
    return msg;
  }, [refreshGarageState]);

  const handleGarageClear = useCallback((): string | null => {
    const engine = engineRef.current;
    if (!engine) return null;
    const msg = engine.clearExtraSpawnedVehicles();
    setCarTest(engine.getCarTestState());
    setInteractionState(engine.getInteractionState());
    refreshGarageState();
    return msg;
  }, [refreshGarageState]);

  const handleCycleVehicleCamera = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || engine.getGameMode() !== 'drive') return;
    const next = engine.cycleVehicleCameraMode();
    setVehicleCameraMode(next);
    pushToast(`Камера: ${next.label}`, 'neutral', 1600);
  }, [pushToast]);

  // Keyboard hotkeys (zero conflicts across Steps 1–29 + strict Escape priority)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const target = event.target as HTMLElement | null;
      const isTextTyping =
        target &&
        ((target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range') ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      if (isTextTyping) {
        return;
      }

      if (appPhase === 'LOADING') {
        return;
      }

      if (appPhase === 'MAIN_MENU') {
        const isInteractiveEl =
          target &&
          (target.tagName === 'BUTTON' ||
            target.tagName === 'INPUT' ||
            target.tagName === 'SELECT');
        if (!isInteractiveEl && (event.code === 'Enter' || event.code === 'Space')) {
          event.preventDefault();
          handleStartFromMenu();
        }
        return;
      }

      if (appPhase === 'PAUSED') {
        if (event.code === 'Escape' || event.code === 'KeyP') {
          event.preventDefault();
          handleResumeFromPause();
        }
        return;
      }

      // PLAYING phase hotkeys
      if (event.code === 'Escape') {
        event.preventDefault();
        if (fullMapOpen) {
          handleCloseFullMap();
        } else if (garageOpen) {
          handleCloseGarage();
        } else if (tuningOpen) {
          handleCloseTuning();
        } else if (debugHudOpen) {
          handleCloseDebugHud();
        } else {
          handleOpenPause();
        }
      } else if (event.code === 'KeyP') {
        if (!fullMapOpen && !garageOpen && !tuningOpen && !debugHudOpen) {
          event.preventDefault();
          handleOpenPause();
        }
      } else if (event.code === 'Tab') {
        event.preventDefault();
        handleToggleGarage();
      } else if (event.code === 'KeyN') {
        event.preventDefault();
        handleToggleFullMap();
      } else if (event.code === 'KeyZ') {
        if (!fullMapOpen) {
          handleToggleRadarExpand();
        }
      } else if (event.code === 'F2' || event.code === 'Backquote') {
        event.preventDefault();
        handleToggleTuning();
      } else if (event.code === 'F3') {
        event.preventDefault();
        handleToggleColliders();
      } else if (event.code === 'KeyC') {
        handleCycleVehicleCamera();
      } else if (event.code === 'KeyV') {
        handleToggleGameMode();
      } else if (event.code === 'KeyG') {
        if (engineRef.current?.getGameMode() !== 'drive') {
          handleToggleGraph();
        }
      } else if (event.code === 'KeyT') {
        handleCycleTimePreset();
      } else if (event.code === 'KeyL') {
        handleToggleCarHeadlights();
      } else if (event.code === 'KeyH') {
        handleKeyHAction();
      } else if (event.code === 'KeyM') {
        handleToggleAudio();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    appPhase,
    fullMapOpen,
    garageOpen,
    tuningOpen,
    debugHudOpen,
    handleStartFromMenu,
    handleOpenPause,
    handleResumeFromPause,
    handleToggleGarage,
    handleCloseFullMap,
    handleCloseGarage,
    handleCloseTuning,
    handleCloseDebugHud,
    handleToggleFullMap,
    handleToggleRadarExpand,
    handleToggleTuning,
    handleToggleColliders,
    handleCycleVehicleCamera,
    handleToggleGameMode,
    handleToggleGraph,
    handleCycleTimePreset,
    handleToggleCarHeadlights,
    handleKeyHAction,
    handleToggleAudio,
  ]);

  const handleControlModeChange = useCallback((mode: ControlMode) => {
    if (mode === 'pc') {
      inputManagerRef.current?.resetVirtualInputs();
    }
    setControlMode(mode);
  }, []);

  const handleResetCamera = useCallback(() => {
    engineRef.current?.resetCamera();
  }, []);

  const handleResetCar = useCallback(() => {
    engineRef.current?.resetCarToNearestRoad();
  }, []);

  const handleToggleTraffic = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setTrafficEnabled(engine.toggleTraffic());
  }, []);

  const handleTogglePeds = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setPedsEnabled(engine.togglePedestrians());
  }, []);

  const handleToggleAiRays = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setAiRaysVisible(engine.toggleTrafficAiRays());
  }, []);

  const handleAddWantedStar = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.addDebugWantedStar();
  }, []);

  const handleClearWanted = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.clearWantedLevel();
    pushToast('Розыск снят', 'neutral', 1600);
  }, [pushToast]);

  const isGameplayVisible = appPhase === 'PLAYING' || appPhase === 'PAUSED';

  return (
    <main
      data-app-phase={appPhase}
      data-graphics-preset={graphicsSettings.preset}
      data-control-mode={controlMode}
      data-game-mode={gameMode}
      data-camera-mode={vehicleCameraMode.id}
      data-active-vehicle={carTest.vehicleType}
      data-can-enter-vehicle={interactionState.canEnter ? 'true' : 'false'}
      data-drifting={driveTelemetry.isDrifting ? 'true' : 'false'}
      data-tuning-open={tuningOpen ? 'true' : 'false'}
      data-garage-open={garageOpen ? 'true' : 'false'}
      data-fullmap-open={fullMapOpen ? 'true' : 'false'}
      data-radar-expanded={radarExpanded ? 'true' : 'false'}
      data-gps-active={hasGpsRoute ? 'true' : 'false'}
      data-district={district.id}
      data-debug-hud-open={debugHudOpen ? 'true' : 'false'}
      data-vehicle-health={String(Math.round(vehicleHealth01 * 100))}
      data-graph-visible={graphVisible ? 'true' : 'false'}
      data-colliders-visible={collidersVisible ? 'true' : 'false'}
      data-bloom-enabled={bloomEnabled ? 'true' : 'false'}
      data-audio-muted={audioMuted ? 'true' : 'false'}
      data-audio-volume={String(Math.round(audioVolume * 100))}
      data-audio-unlocked={audioUnlocked ? 'true' : 'false'}
      data-traffic-enabled={trafficEnabled ? 'true' : 'false'}
      data-peds-enabled={pedsEnabled ? 'true' : 'false'}
      data-peds-active={String(stats?.pedsActive ?? 0)}
      data-ai-rays-visible={aiRaysVisible ? 'true' : 'false'}
      data-glb-loading={assetLoading.loading ? 'true' : 'false'}
      data-glb-loaded={String(assetLoading.loadedCount)}
      data-underwater={isUnderwater ? 'true' : 'false'}
      data-swimming={isSwimming ? 'true' : 'false'}
      data-vehicle-flooded={interactionState.activeVehicleFlooded ? 'true' : 'false'}
      data-wanted-level={String(policeState.wantedLevel)}
      data-wanted-phase={policeState.phase}
      data-cops-active={String(policeState.copsActive)}
      data-arrest-progress={String(Math.round(policeState.arrestProgress01 * 100))}
      className="relative h-dvh w-full overflow-hidden bg-[#0b0e14] touch-none select-none"
    >
      {/* Dedicated empty mount container for Three.js WebGL canvas */}
      <div
        ref={canvasMountRef}
        data-testid="webgl-viewport"
        data-engine-ready={engineReady ? 'true' : 'false'}
        className="fixed inset-0 h-dvh w-full"
      />

      {/* Lightweight underwater turquoise tint & edge vignette (strictly ZERO backdrop-filter) */}
      {!webglError && isGameplayVisible && isUnderwater && (
        <div
          aria-hidden="true"
          data-testid="underwater-overlay"
          className="pointer-events-none fixed inset-0 z-[5]"
          style={{
            background:
              'radial-gradient(circle at 50% 45%, rgba(16, 148, 178, 0.14) 25%, rgba(6, 74, 102, 0.42) 100%)',
          }}
        />
      )}

      {/* Non-blocking 3D GLB model download indicator (solid dark surface, zero backdrop-filter) */}
      {!webglError && appPhase === 'PLAYING' && assetLoading.loading && (
        <div
          role="status"
          aria-live="polite"
          data-testid="glb-loading-indicator"
          className="pointer-events-none fixed left-1/2 top-14 z-30 -translate-x-1/2 rounded-md border border-white/15 bg-[#10151f]/95 px-3.5 py-1.5 text-xs font-medium text-zinc-100 shadow-lg"
        >
          Загрузка 3D-модели: {assetLoading.currentLabel} ({assetLoading.loadedCount}/
          {assetLoading.totalCount})
        </div>
      )}

      {/* Contextual PC [ F ] Enter / Exit Vehicle Prompt */}
      {!webglError && appPhase === 'PLAYING' && !garageOpen && !fullMapOpen && (
        <InteractionPrompt
          interaction={interactionState}
          gameMode={gameMode}
          controlMode={controlMode}
        />
      )}

      {/* Multi-touch GTA-style overlay (active ONLY during PLAYING) */}
      {!webglError &&
        appPhase === 'PLAYING' &&
        controlMode === 'touch' &&
        !tuningOpen &&
        !garageOpen &&
        !fullMapOpen && (
          <TouchControls
            inputRef={inputManagerRef}
            mode={gameMode}
            onResetCar={handleResetCar}
            onCycleCamera={handleCycleVehicleCamera}
            canEnterVehicle={interactionState.canEnter}
            nearbyVehicleName={interactionState.nearbyVehicleName}
            isVehicleFlooded={interactionState.activeVehicleFlooded}
            onInteract={handleInteract}
          />
        )}

      {/* Step 27 + 29: Commercial GTA V Unified GameHUD (hidden during LOADING & MAIN_MENU!) */}
      {!webglError && isGameplayVisible && (
        <GameHUD
          isMobileLayout={isMobileLayout}
          gameMode={gameMode}
          fps={stats ? stats.fps : null}
          timeHours={stats?.timeHours ?? 16.75}
          district={district}
          districtBanner={districtBanner}
          gpsDistanceMeters={gpsDistanceMeters}
          hasGpsRoute={hasGpsRoute}
          radarExpanded={radarExpanded}
          vehicleHealth01={vehicleHealth01}
          isVehicleFlooded={interactionState.activeVehicleFlooded}
          isSwimming={isSwimming}
          isSprinting={isSprinting}
          carTest={carTest}
          audioMuted={audioMuted}
          audioUnlocked={audioUnlocked}
          garageOpen={garageOpen}
          fullMapOpen={fullMapOpen}
          debugHudOpen={debugHudOpen}
          showFps={graphicsSettings.showFps}
          toasts={toasts}
          wantedLevel={policeState.wantedLevel}
          wantedPhase={policeState.phase}
          evasionProgress01={policeState.evasionProgress01}
          arrestProgress01={policeState.arrestProgress01}
          speedometerRefs={speedometerRefs}
          onRadarCanvasMount={handleRadarCanvasMount}
          onToggleAudio={handleToggleAudio}
          onToggleGarage={handleToggleGarage}
          onToggleFullMap={handleToggleFullMap}
          onToggleDebugHud={handleToggleDebugHud}
          onTogglePause={handleOpenPause}
        />
      )}

      {/* Collapsible Top-Right Debug & World Settings Drawer (CLOSED by default on launch!) */}
      {!webglError && appPhase === 'PLAYING' && debugHudOpen && !fullMapOpen && (
        <PerformanceHUD
          stats={stats}
          navStats={navStats}
          gameMode={gameMode}
          onToggleGameMode={handleToggleGameMode}
          graphVisible={graphVisible}
          onToggleGraph={handleToggleGraph}
          collidersVisible={collidersVisible}
          onToggleColliders={handleToggleColliders}
          timePaused={timePaused}
          timeScale={timeScale}
          timePresetLabel={timePresetLabel}
          onToggleTimePause={handleToggleTimePause}
          onCycleTimePreset={handleCycleTimePreset}
          onCycleTimeScale={handleCycleTimeScale}
          onScrubTime={handleScrubTime}
          bloomEnabled={bloomEnabled}
          onToggleBloom={handleToggleBloom}
          audioMuted={audioMuted}
          audioVolume={audioVolume}
          onAudioVolumeChange={handleAudioVolumeChange}
          trafficEnabled={trafficEnabled}
          onToggleTraffic={handleToggleTraffic}
          pedsEnabled={pedsEnabled}
          onTogglePeds={handleTogglePeds}
          aiRaysVisible={aiRaysVisible}
          onToggleAiRays={handleToggleAiRays}
          carTest={carTest}
          onCycleCarPaint={handleCycleCarPaint}
          onToggleCarHeadlights={handleToggleCarHeadlights}
          onToggleCarHazard={handleToggleCarHazard}
          controlMode={controlMode}
          onControlModeChange={handleControlModeChange}
          onResetCamera={handleResetCamera}
          tuningOpen={tuningOpen}
          onToggleTuning={handleToggleTuning}
          cameraModeLabel={vehicleCameraMode.label}
          onCycleCameraMode={handleCycleVehicleCamera}
          wantedLevel={policeState.wantedLevel}
          wantedPhase={policeState.phase}
          copsActive={policeState.copsActive}
          copsMax={policeState.copsMax}
          onAddWantedStar={handleAddWantedStar}
          onClearWanted={handleClearWanted}
          onClose={handleCloseDebugHud}
        />
      )}

      {/* Step 27: Fullscreen Interactive City Map & GPS Waypoint Planner (N / Minimap Click) */}
      {!webglError &&
        appPhase === 'PLAYING' &&
        engineReady &&
        fullMapOpen &&
        fullMapSnapshot &&
        engineRef.current && (
          <FullMapModal
            baker={engineRef.current.getMinimapBaker()}
            snapshot={fullMapSnapshot}
            isMobileLayout={isMobileLayout}
            onSetWaypoint={handleSetWaypoint}
            onClearWaypoint={handleClearWaypoint}
            onClose={handleCloseFullMap}
          />
        )}

      {/* GTA Quick Garage / Vehicle Spawner Modal — mounted ONLY while open */}
      {!webglError && appPhase === 'PLAYING' && engineReady && garageOpen && (
        <VehicleSpawnerMenu
          activeVehicleCount={garageState.activeVehicleCount}
          maxVehicleBudget={garageState.maxVehicleBudget}
          manualSpawnCount={garageState.manualSpawnCount}
          maxManualSpawn={garageState.maxManualSpawn}
          canRepaintCurrent={garageState.canRepaintCurrent}
          currentVehicleLabel={garageState.currentVehicleLabel}
          canFlipCurrent={garageState.canFlipCurrent}
          onSpawnVehicle={handleGarageSpawn}
          onPaintCurrentVehicle={handleGaragePaint}
          onFlipVehicle={handleGarageFlip}
          onClearExtraVehicles={handleGarageClear}
          onClose={handleCloseGarage}
        />
      )}

      {/* Hidden Dev Physics Calibration Panel — mounted ONLY while open */}
      {!webglError && appPhase === 'PLAYING' && engineReady && tuningOpen && (
        <VehicleTuningPanel
          engineRef={engineRef}
          controlMode={controlMode}
          activeVehicleId={carTest.vehicleId}
          activeVehicleName={carTest.vehicleName}
          onClose={handleCloseTuning}
        />
      )}

      {/* Step 29: Live 3D Main Menu Overlay (over active 3D MenuCamera flyover, zero backdrop-filter) */}
      {!webglError && engineReady && appPhase === 'MAIN_MENU' && (
        <MainMenu
          isMobileLayout={isMobileLayout}
          activeTimePresetId={activeTimePresetId}
          graphicsSettings={graphicsSettings}
          recommendedPreset={recommendedPreset}
          audioMuted={audioMuted}
          audioMasterVolume={audioVolume}
          onPlay={handleStartFromMenu}
          onSelectTimePreset={handleSelectTimePreset}
          onSelectGraphicsPreset={handleSelectGraphicsPreset}
          onResetAutoGraphicsPreset={handleResetAutoGraphicsPreset}
          onToggleAudioMuted={handleToggleAudio}
          onMasterVolumeChange={handleAudioVolumeChange}
        />
      )}

      {/* Step 29: Fullscreen Pause Menu (simulation completely frozen, 4 tabs) */}
      {!webglError && engineReady && appPhase === 'PAUSED' && (
        <PauseMenu
          isMobileLayout={isMobileLayout}
          districtName={district.name}
          timeHours={stats?.timeHours ?? 16.75}
          activeTimePresetId={activeTimePresetId}
          timePaused={timePaused}
          timeScale={timeScale}
          wantedLevel={policeState.wantedLevel}
          graphicsSettings={graphicsSettings}
          recommendedPreset={recommendedPreset}
          audioMuted={audioMuted}
          audioMasterVolume={audioVolume}
          audioEngineVolume={audioEngineVolume}
          audioSfxVolume={audioSfxVolume}
          audioAmbientVolume={audioAmbientVolume}
          onResume={handleResumeFromPause}
          onReturnToMainMenu={handleReturnToMainMenu}
          onSelectTimePreset={handleSelectTimePreset}
          onSetTimeSpeedMode={handleSetTimeSpeedMode}
          onOpenFullMap={handlePauseOpenMap}
          onOpenGarage={handlePauseOpenGarage}
          onRepairVehicle={handlePauseRepairVehicle}
          onClearWanted={handleClearWanted}
          onTeleportZone={handleTeleportZone}
          onSelectGraphicsPreset={handleSelectGraphicsPreset}
          onResetAutoGraphicsPreset={handleResetAutoGraphicsPreset}
          onUpdateGraphicsConfig={handleUpdateGraphicsConfig}
          onResetAllSettings={handleResetAllSettings}
          onToggleAudioMuted={handleToggleAudio}
          onMasterVolumeChange={handleAudioVolumeChange}
          onChannelVolumeChange={handleChannelVolumeChange}
        />
      )}

      {/* Step 29: Fullscreen GTA Cover Art Loading Screen (renders on frame 0, fades cleanly into Main Menu) */}
      {!webglError && showLoadingOverlay && (
        <LoadingScreen
          percent={loadingPercent}
          stageLabel={loadingStage}
          isMobileLayout={isMobileLayout}
          fadingOut={loadingFadingOut}
        />
      )}

      {/* Step 30: Non-destructive WebGL context lost recovery banner */}
      {!webglError && webglContextLost && (
        <div
          role="status"
          aria-live="assertive"
          data-testid="webgl-context-lost-banner"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#090d14]/82 p-5"
        >
          <div className="w-full max-w-sm rounded-2xl border border-amber-400/30 bg-[#101622]/96 p-5 text-center shadow-2xl">
            <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-[#ff8a54]/30 border-t-[#ff8a54]" />
            <h2 className="text-sm font-extrabold uppercase tracking-wider text-white">
              Восстановление графики WebGL…
            </h2>
            <p className="mt-1.5 text-xs text-zinc-400">
              Браузер временно освободил графический контекст. Подождите пару секунд или обновите
              страницу.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 inline-flex items-center justify-center rounded-xl px-4 py-2 text-xs font-black uppercase tracking-wider text-[#090d14]"
              style={{
                background: 'linear-gradient(100deg, #ff5e47 0%, #ff8f42 56%, #ffd166 100%)',
              }}
            >
              Перезагрузить
            </button>
          </div>
        </div>
      )}

      {/* Graceful WebGL fallback state */}
      {webglError && (
        <div
          role="alert"
          data-testid="webgl-fatal-error"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#090d14]/96 p-6"
        >
          <div className="w-full max-w-md rounded-2xl border border-white/12 bg-[#111724] p-6 text-center shadow-2xl">
            <div className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[#ff8a54]">
              SUNSET BAY · WEBGL
            </div>
            <h1 className="mt-1 text-base font-extrabold text-white">
              Ошибка рендеринга 3D-сцены
            </h1>
            <p className="mt-2 text-sm text-zinc-300">{webglError}</p>
            <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="flex-1 rounded-xl px-4 py-2.5 text-xs font-black uppercase tracking-wider text-[#090d14]"
                style={{
                  background: 'linear-gradient(100deg, #ff5e47 0%, #ff8f42 56%, #ffd166 100%)',
                }}
              >
                Перезагрузить
              </button>
              <button
                type="button"
                onClick={() => {
                  clearStoredGraphicsSettings();
                  window.location.reload();
                }}
                className="flex-1 rounded-xl border border-white/15 bg-white/[0.06] px-4 py-2.5 text-xs font-bold text-zinc-100 hover:bg-white/[0.12]"
              >
                Сбросить графику
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
