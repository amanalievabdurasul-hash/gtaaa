import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { clearStoredGraphicsSettings } from '../settings/GraphicsSettings';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Step 30: Production React ErrorBoundary for Sunset Bay.
 * Prevents white-screen crashes on rare GPUs / WebGL failures and provides
 * one-click reload + graphics-preset reset recovery.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Непредвиденная ошибка рендеринга 3D-сцены.',
    };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Sunset Bay] Fatal UI/WebGL error caught by ErrorBoundary:', error, info.componentStack);
  }

  private readonly handleReload = (): void => {
    window.location.reload();
  };

  private readonly handleResetGraphicsAndReload = (): void => {
    clearStoredGraphicsSettings();
    window.location.reload();
  };

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        data-testid="app-error-boundary"
        className="fixed inset-0 z-50 flex items-center justify-center bg-[#090d14] p-5 text-zinc-100 select-none"
      >
        <div
          className="w-full max-w-md rounded-2xl border border-white/12 p-6 shadow-2xl"
          style={{
            background:
              'linear-gradient(180deg, rgba(16, 21, 33, 0.98) 0%, rgba(9, 13, 20, 0.99) 100%)',
          }}
        >
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-rose-400/35 bg-rose-500/15 text-rose-300">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <div className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[#ff8a54]">
                SUNSET BAY · ЗАЩИТА WEBGL
              </div>
              <h1 className="mt-0.5 text-base font-extrabold text-white">
                Не удалось отобразить 3D-мир
              </h1>
            </div>
          </div>

          <p className="mt-4 text-sm leading-relaxed text-zinc-300">
            Произошёл сбой графического контекста или рендера в браузере. Попробуйте перезагрузить
            страницу или сбросить настройки графики на безопасный пресет.
          </p>

          {this.state.errorMessage && (
            <div className="mt-3 rounded-lg border border-white/10 bg-black/40 px-3 py-2 font-mono text-[11px] text-zinc-400 break-words">
              {this.state.errorMessage}
            </div>
          )}

          <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
            <button
              type="button"
              data-testid="error-reload-btn"
              onClick={this.handleReload}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-black uppercase tracking-wider text-[#090d14] shadow-lg transition-transform active:scale-[0.98]"
              style={{
                background: 'linear-gradient(100deg, #ff5e47 0%, #ff8f42 56%, #ffd166 100%)',
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Перезагрузить</span>
            </button>

            <button
              type="button"
              data-testid="error-reset-graphics-btn"
              onClick={this.handleResetGraphicsAndReload}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 py-2.5 text-xs font-bold text-zinc-100 transition-colors hover:bg-white/[0.12]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#ff8a54]" aria-hidden="true" />
              <span>Сбросить графику</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
