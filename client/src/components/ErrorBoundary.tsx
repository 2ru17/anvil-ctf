import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error.message || 'Unexpected rendering error',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[anvil-ctf/client] React error boundary caught:', error, info);
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 rounded-lg border border-red-500/40 bg-surface p-6 text-center">
          <AlertTriangle className="h-8 w-8 text-red-400" />
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-ink">View crashed while rendering</h2>
            <p className="max-w-md font-mono text-xs text-muted">{this.state.errorMessage}</p>
          </div>
          <button
            type="button"
            onClick={this.handleReset}
            className="tactical-transition inline-flex items-center gap-1.5 rounded border border-border bg-subtle px-3 py-1.5 text-xs font-medium text-ink hover:border-accent/60 hover:text-accent"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Recover view
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
