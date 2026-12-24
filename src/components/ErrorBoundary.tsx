import {AlertTriangle, FolderOpen, RefreshCw} from 'lucide-react';
import {Component, type ErrorInfo, type ReactNode} from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  scopeLabel?: string;
  onResetToTrips?: () => void;
  resetKey?: string | number;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', this.props.scopeLabel ?? 'app', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({hasError: false, errorMessage: ''});
    }
  }

  handleRetry = (): void => {
    this.setState({hasError: false, errorMessage: ''});
  };

  handleGoToTrips = (): void => {
    this.setState({hasError: false, errorMessage: ''});
    this.props.onResetToTrips?.();
  };

  handleReload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="mx-auto my-8 max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm space-y-4">
        <div className="mx-auto w-11 h-11 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
          <AlertTriangle className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-bold text-slate-900">
            Something went wrong
          </h2>
          <p className="text-xs text-slate-600">
            {this.props.scopeLabel
              ? `The ${this.props.scopeLabel} screen hit an error. Your saved trips and recordings are safe on this device.`
              : 'Your saved trips and recordings are safe on this device.'}
          </p>
          {this.state.errorMessage && (
            <p className="mt-2 rounded-lg bg-slate-50 border border-slate-200 px-3 py-1.5 text-[11px] font-mono text-slate-600 break-words">
              {this.state.errorMessage}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={this.handleRetry}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Try Again
          </button>
          {this.props.onResetToTrips && (
            <button
              type="button"
              onClick={this.handleGoToTrips}
              className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Back to Trips
            </button>
          )}
          <button
            type="button"
            onClick={this.handleReload}
            className="min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100"
          >
            Reload App
          </button>
        </div>
      </div>
    );
  }
}
