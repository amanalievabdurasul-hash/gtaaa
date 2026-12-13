import { useEffect, useState } from 'react';

export interface LoadingScreenProps {
  percent: number;
  stageLabel: string;
  isMobileLayout: boolean;
  fadingOut: boolean;
}

const PC_TIPS: readonly string[] = [
  'Нажмите Tab в любой момент, чтобы открыть быстрый гараж и выбрать спорткар или суперкар.',
  'Удерживайте Space на повороте для управляемого заноса с дымом и следами шин.',
  'Нажмите N или кликните по радару, чтобы открыть карту города и проложить GPS-маршрут.',
  'Нажмите C за рулём для переключения видов камеры: Близкая, Дальняя, Капот и Кино.',
  'Нажмите G или Shift в машине, чтобы посигналить — пешеходы и трафик отреагируют.',
  'Опасайтесь полиции: уйти от погони можно в переулках, скрывшись из конусов обзора на радаре.',
  'Сев в полицейский перехватчик, нажмите G для включения мигалок и сирены.',
  'Нажмите H рядом с машиной или за рулём для мгновенного ремонта кузова.',
];

const MOBILE_TIPS: readonly string[] = [
  'Нажмите на мини-карту в верхнем углу, чтобы открыть большую карту города и задать GPS.',
  'Кнопка гаража сверху позволяет заспавнить любую машину прямо перед вами.',
  'Удерживайте кнопку дрифта на скорости, чтобы красиво заходить в повороты набережной.',
  'Нажмите кнопку ⏸ в правом верхнем углу для паузы, настроек графики и телепортации.',
  'Подойдите к любой припаркованной или остановившейся машине, чтобы сесть за руль.',
  'Уйти от полиции можно, скрывшись из красно-синих конусов обзора на радаре.',
];

function SunsetBayFallbackArt() {
  return (
    <svg
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid slice"
      className="h-full w-full"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="sbSky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1b1b42" />
          <stop offset="38%" stopColor="#863464" />
          <stop offset="70%" stopColor="#ef6c4d" />
          <stop offset="100%" stopColor="#ffbe6b" />
        </linearGradient>
        <radialGradient id="sbSun" cx="72%" cy="54%" r="26%">
          <stop offset="0%" stopColor="#fff7cf" stopOpacity="1" />
          <stop offset="35%" stopColor="#ffae52" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#ff5d47" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="sbOcean" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#264b74" />
          <stop offset="100%" stopColor="#0a1628" />
        </linearGradient>
      </defs>
      <rect width="1600" height="900" fill="url(#sbSky)" />
      <rect width="1600" height="900" fill="url(#sbSun)" />
      <rect y="560" width="1600" height="340" fill="url(#sbOcean)" />
      {/* Downtown skyline silhouette */}
      <g fill="#12182b" opacity="0.92">
        <rect x="640" y="340" width="46" height="225" />
        <rect x="698" y="290" width="64" height="275" />
        <rect x="774" y="365" width="42" height="200" />
        <rect x="826" y="255" width="76" height="310" />
        <rect x="914" y="315" width="58" height="250" />
        <rect x="984" y="230" width="84" height="335" />
        <rect x="1080" y="300" width="54" height="265" />
        <rect x="1146" y="345" width="68" height="220" />
        <rect x="1226" y="280" width="72" height="285" />
        <rect x="1310" y="370" width="56" height="195" />
      </g>
      {/* Sweeping coastal highway */}
      <path
        d="M -40 900 C 180 710, 420 620, 740 578 L 830 578 C 600 665, 580 760, 720 900 Z"
        fill="#161b29"
      />
      {/* Palm tree silhouettes */}
      <g fill="#0c101d">
        <path d="M 150 900 Q 175 610 198 370 L 214 374 Q 198 615 182 900 Z" />
        <path d="M 1420 900 Q 1400 620 1378 390 L 1394 388 Q 1422 615 1450 900 Z" />
      </g>
    </svg>
  );
}

/**
 * Step 29: Fullscreen GTA-style Sunset Bay Loading Screen.
 * Renders immediately on frame 0 over the cover art with Ken Burns motion,
 * rotating gameplay tips, real engine loading progress, and smooth fade-out.
 */
export function LoadingScreen({
  percent,
  stageLabel,
  isMobileLayout,
  fadingOut,
}: LoadingScreenProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [tipIndex, setTipIndex] = useState(0);

  const tips = isMobileLayout ? MOBILE_TIPS : PC_TIPS;

  useEffect(() => {
    const id = window.setInterval(() => {
      setTipIndex((prev) => (prev + 1) % tips.length);
    }, 3500);
    return () => window.clearInterval(id);
  }, [tips.length]);

  const clampedPct = Math.max(0, Math.min(100, Math.round(percent)));
  const activeTip = tips[tipIndex % tips.length];

  return (
    <section
      data-testid="loading-screen"
      data-loading-percent={String(clampedPct)}
      aria-label="Загрузка Sunset Bay"
      className={`fixed inset-0 z-50 overflow-hidden bg-[#080b14] select-none transition-opacity duration-500 ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Full-bleed GTA Miami Cover Art with slow Ken Burns zoom */}
      <div className="absolute inset-0 overflow-hidden">
        {!imgFailed ? (
          <img
            src="/images/cover-art.jpg"
            alt="Sunset Bay — ночной и закатный город у океана"
            data-testid="loading-cover-art"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover object-center animate-ken-burns"
          />
        ) : (
          <div className="h-full w-full animate-ken-burns">
            <SunsetBayFallbackArt />
          </div>
        )}
      </div>

      {/* Cinematic directional contrast scrims (keep artwork vivid while guaranteeing crisp typography) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(95deg, rgba(6, 9, 18, 0.72) 0%, rgba(6, 9, 18, 0.24) 48%, rgba(6, 9, 18, 0.16) 100%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(0deg, rgba(6, 9, 18, 0.94) 0%, rgba(6, 9, 18, 0.62) 24%, rgba(6, 9, 18, 0.08) 58%, rgba(6, 9, 18, 0.36) 100%)',
        }}
      />

      {/* Top-Left Sunset Bay Emblem */}
      <header className="relative z-10 flex h-full flex-col justify-between p-5 sm:p-10">
        <div className="max-w-lg pt-1 sm:pt-2">
          <div className="mb-2.5 flex items-center gap-2.5">
            <span className="h-[3px] w-8 bg-gradient-to-r from-[#ff5a45] to-[#ffb347]" />
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.28em] text-[#ffb870]">
              OPEN WORLD 3D SANDBOX
            </span>
          </div>
          <h1
            className="text-4xl sm:text-6xl font-black uppercase italic tracking-[0.06em] text-white leading-none"
            style={{
              textShadow: '0 6px 28px rgba(0, 0, 0, 0.75), 0 0 24px rgba(255, 107, 74, 0.35)',
            }}
          >
            SUNSET{' '}
            <span className="bg-gradient-to-r from-[#ff6b4a] via-[#ff944d] to-[#ffd27a] bg-clip-text text-transparent">
              BAY
            </span>
          </h1>
        </div>

        {/* Bottom Progress & Rotating GTA Gameplay Tip */}
        <div className="mx-auto w-full max-w-4xl pb-1 sm:pb-2">
          <div className="mb-3 flex flex-col gap-1.5 sm:flex-row sm:items-end sm:justify-between">
            <div className="max-w-2xl">
              <div className="font-mono text-[10px] font-bold uppercase tracking-[0.24em] text-[#ff9f68]">
                СОВЕТ
              </div>
              <p
                data-testid="loading-tip-text"
                className="mt-0.5 text-xs sm:text-sm font-medium text-zinc-100/95 leading-snug"
                style={{ textShadow: '0 2px 10px rgba(0, 0, 0, 0.85)' }}
              >
                {activeTip}
              </p>
            </div>

            <div className="flex items-baseline justify-between gap-3 sm:flex-col sm:items-end shrink-0">
              <span
                data-testid="loading-stage-label"
                className="font-mono text-[11px] font-medium text-zinc-300"
              >
                {stageLabel}
              </span>
              <span className="font-mono text-lg sm:text-xl font-black tabular-nums text-white">
                {clampedPct}%
              </span>
            </div>
          </div>

          {/* High-contrast Sunset Gradient Progress Track */}
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={clampedPct}
            aria-label="Прогресс загрузки мира"
            className="h-2 w-full overflow-hidden rounded-full bg-white/15 ring-1 ring-white/10"
          >
            <div
              className="h-full rounded-full transition-[width] duration-300 ease-out"
              style={{
                width: `${Math.max(4, clampedPct)}%`,
                background: 'linear-gradient(90deg, #ff5449 0%, #ff8c42 58%, #ffd166 100%)',
                boxShadow: '0 0 18px rgba(255, 118, 72, 0.65)',
              }}
            />
          </div>
        </div>
      </header>
    </section>
  );
}
