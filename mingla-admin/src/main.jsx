import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { ToastProvider } from "./context/ToastContext";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { initSentry } from "./diagnostics/sentry";
import { captureMessage } from "./diagnostics/sentry";
import { installStaleChunkReload, isChunkLoadError, UPDATED_MESSAGE } from "./lib/staleChunk";
import App from "./App";
import "./globals.css";
import "@mingla/calendar-web/calendar.css";

// Crash reporting (#1322). Init once at the client entry, before render, so the
// global window.onerror / onunhandledrejection handlers are live app-wide even
// on the LoginScreen. DSN absent (dev / preview) => safe no-op. Events land in
// the shared `mingla-business` Sentry project; admin is distinguished by the
// `admin-*` environment tag (OQ-1, Option B).
initSentry({
  dsn: import.meta.env.VITE_SENTRY_DSN,
  environment: import.meta.env.PROD ? "admin-production" : `admin-${import.meta.env.MODE}`,
});

// #4571: after a deploy an open tab asks for code chunks that no longer exist.
// Reload once; the guard in staleChunk.js stops a second reload within 30 s.
installStaleChunkReload({
  log: (outcome, payload) => {
    const msg = `Admin stale chunk: ${outcome}`;
    console.info(msg, payload?.message ?? "");
    captureMessage(msg, { level: "info", extra: { reason: payload?.message ?? "" } });
  },
});

function AppCrashFallback({ error, reset }) {
  const stale = isChunkLoadError(error);
  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--color-background-secondary)",
        fontFamily: '"Geist Sans", system-ui, -apple-system, sans-serif',
        padding: 24,
      }}
    >
      <div style={{ maxWidth: 400, textAlign: "center" }}>
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: "50%",
            background: "var(--color-error-50)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 16px",
          }}
        >
          <span style={{ fontSize: 28 }}>!</span>
        </div>
        <h1 style={{ fontSize: 20, fontWeight: 700, color: "var(--gray-900)", margin: "0 0 8px" }}>
          {stale ? "Update available" : "Dashboard Crashed"}
        </h1>
        <p style={{ fontSize: 14, color: "var(--gray-500)", margin: "0 0 24px" }}>
          {stale ? UPDATED_MESSAGE : error?.message || "An unexpected error crashed the application."}
        </p>
        <button
          onClick={stale ? () => window.location.reload() : reset}
          style={{
            height: 44,
            padding: "0 24px",
            fontSize: 14,
            fontWeight: 600,
            borderRadius: 10,
            background: "linear-gradient(135deg, var(--color-brand-400), var(--color-brand-600))",
            color: "var(--a-white)",
            border: "none",
            cursor: "pointer",
          }}
        >
          {stale ? "Reload" : "Reload Dashboard"}
        </button>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <ErrorBoundary fallback={(props) => <AppCrashFallback {...props} />}>
      <ThemeProvider>
        <AuthProvider>
          <ToastProvider>
            <App />
          </ToastProvider>
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>
);
