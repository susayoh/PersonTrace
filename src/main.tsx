import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : 'Unexpected UI error',
    };
  }

  componentDidCatch() {
    try {
      localStorage.removeItem('persontrace_history_v1');
      localStorage.removeItem('persontrace_history_v2');
    } catch {
      // ignore storage errors
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#1A1917] text-[#ECEAE4] flex flex-col items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#22211E] border border-[#312F2B] rounded-lg p-6 space-y-4 text-center">
            <h1 className="text-lg font-serif-editorial font-semibold text-[#ECEAE4]">
              Person Trace Workspace Reset
            </h1>
            <p className="text-xs font-mono text-[#A6A29A]">{this.state.errorMessage}</p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' });
                window.location.reload();
              }}
              className="px-4 py-2 rounded-md bg-[#D97757] hover:bg-[#E28769] text-xs font-semibold text-[#141311] transition-colors"
            >
              Reload Studio
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <RootErrorBoundary>
    <App />
  </RootErrorBoundary>
);
