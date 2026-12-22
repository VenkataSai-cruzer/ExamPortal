import { Component, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

// Last-resort boundary: a rendering crash should show a recoverable
// message, never a blank white screen in the middle of an exam.
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    // Keep a trace for support without exposing internals to students.
    console.error('ExamPortal UI error:', error.message);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="min-h-screen flex items-center justify-center px-4" style={{ backgroundColor: '#f4f5f8' }}>
        <div className="card p-6 max-w-md text-center">
          <h1 className="text-lg font-semibold text-slate-900">Something went wrong</h1>
          <p className="text-sm text-slate-500 mt-2">
            The page hit an unexpected error. Your saved answers are safe on the server.
            Reload the page, and if it keeps happening, tell your invigilator.
          </p>
          <button className="btn-primary mt-5" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}
