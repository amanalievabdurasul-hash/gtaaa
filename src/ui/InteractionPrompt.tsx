import { Car, LogOut } from 'lucide-react';
import type { GameMode } from '../engine/GameEngine';
import type { VehicleInteractionUiState } from '../gameplay/VehicleInteraction';
import type { ControlMode } from './PerformanceHUD';

interface InteractionPromptProps {
  interaction: VehicleInteractionUiState;
  gameMode: GameMode;
  controlMode: ControlMode;
}

/**
 * Clean GTA-style contextual vehicle interaction prompt for PC mode (0 backdrop-filter).
 * Smoothly shows "[ F / E ] Сесть в <Авто>" when on foot within 3.2m of a vehicle,
 * and a subtle "[ F ] Выйти" hint when driving without overlapping the speedometer.
 */
export function InteractionPrompt({
  interaction,
  gameMode,
  controlMode,
}: InteractionPromptProps) {
  if (controlMode !== 'pc' || gameMode === 'freecam') {
    return null;
  }

  const showEnter =
    gameMode === 'onfoot' && interaction.canEnter && Boolean(interaction.nearbyVehicleName);
  const showExit =
    gameMode === 'drive' && interaction.isDriving && Boolean(interaction.activeVehicleName);

  if (showEnter) {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="vehicle-enter-prompt"
        data-vehicle-type={interaction.nearbyVehicleType ?? ''}
        className="fixed bottom-16 left-1/2 z-20 -translate-x-1/2 pointer-events-none select-none inline-flex items-center gap-2.5 rounded-lg border border-amber-400/55 bg-[#0c1018]/92 px-3.5 py-2 text-xs font-medium text-zinc-100 shadow-xl transition-all duration-150"
      >
        <kbd className="inline-flex h-6 min-w-[26px] items-center justify-center rounded border border-amber-300/70 bg-amber-500/25 px-1.5 font-mono text-xs font-extrabold text-amber-200 leading-none">
          F
        </kbd>
        <Car className="h-3.5 w-3.5 text-amber-300 shrink-0" aria-hidden="true" />
        <span className="whitespace-nowrap">
          Сесть в{' '}
          <strong className="font-semibold text-amber-100">
            {interaction.nearbyVehicleName}
          </strong>
        </span>
        <span className="font-mono text-[10px] text-zinc-400 whitespace-nowrap">(или E)</span>
      </div>
    );
  }

  if (showExit && interaction.activeVehicleFlooded) {
    return (
      <div
        role="status"
        aria-live="assertive"
        data-testid="vehicle-flooded-prompt"
        className="fixed bottom-24 sm:bottom-16 left-1/2 z-20 -translate-x-1/2 pointer-events-none select-none inline-flex items-center gap-2.5 rounded-lg border border-cyan-300/65 bg-[#071822]/94 px-3.5 py-2 text-xs font-medium text-cyan-50 shadow-xl transition-all duration-150"
      >
        <span className="font-semibold text-amber-300 whitespace-nowrap">
          Двигатель затоплен!
        </span>
        <kbd className="inline-flex h-6 min-w-[26px] items-center justify-center rounded border border-cyan-300/75 bg-cyan-500/25 px-1.5 font-mono text-xs font-extrabold text-cyan-100 leading-none">
          F
        </kbd>
        <span className="inline-flex items-center gap-1 whitespace-nowrap font-semibold text-cyan-100">
          <LogOut className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
          Выплыть
        </span>
      </div>
    );
  }

  return null;
}
