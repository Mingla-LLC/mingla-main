import { Component } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { captureException } from "../diagnostics/sentry";
import { isChunkLoadError, UPDATED_MESSAGE } from "../lib/staleChunk";

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, resetKey: 0 };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error("ErrorBoundary caught:", error, errorInfo);
    // #1322 — forward React render crashes to Sentry with componentStack
    // context. No-op until initSentry runs with a DSN (dev / preview).
    captureException(error, {
      contexts: { react: { componentStack: errorInfo?.componentStack } },
    });
  }

  handleReset = () => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      resetKey: prev.resetKey + 1,
    }));
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback({ error: this.state.error, reset: this.handleReset });
      }

      const stale = isChunkLoadError(this.state.error);
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            minHeight: 300,
            gap: 16,
            padding: 24,
          }}
        >
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: "50%",
              background: "var(--color-error-50)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <AlertTriangle style={{ width: 24, height: 24, color: "var(--color-error-500)" }} />
          </div>
          <h2
            style={{
              fontSize: 18,
              fontWeight: 600,
              color: "var(--color-text-primary)",
              margin: 0,
            }}
          >
            {stale ? "Update available" : "Something went wrong"}
          </h2>
          <p
            style={{
              fontSize: 14,
              color: "var(--color-text-secondary)",
              textAlign: "center",
              maxWidth: 400,
              margin: 0,
            }}
          >
            {stale ? UPDATED_MESSAGE : this.state.error?.message || "An unexpected error occurred."}
          </p>
          <button
            onClick={stale ? () => window.location.reload() : this.handleReset}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              height: 40,
              padding: "0 16px",
              fontSize: 14,
              fontWeight: 600,
              borderRadius: 8,
              background: "var(--color-brand-500)",
              color: "var(--a-white)",
              border: "none",
              cursor: "pointer",
              transition: "background 150ms ease",
            }}
          >
            <RefreshCw style={{ width: 16, height: 16 }} />
            {stale ? "Reload" : "Try Again"}
          </button>
        </div>
      );
    }

    return <div key={this.state.resetKey}>{this.props.children}</div>;
  }
}
