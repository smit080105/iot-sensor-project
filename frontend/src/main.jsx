import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.jsx";
import ErrorBoundary from "./components/ErrorBoundary";
import "./App.css";

// Last line of defence: section-level boundaries inside App normally catch
// errors first; this one only renders if the shell itself fails.
const fullPageFallback = () => (
  <div className="login-overlay" role="alert">
    <div className="login-card">
      <h1 className="login-title">Something went wrong</h1>
      <p className="login-subtitle">The console hit an unexpected error. Reloading usually fixes it.</p>
      <button type="button" className="login-submit-btn" onClick={() => window.location.reload()}>
        Reload
      </button>
    </div>
  </div>
);

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ErrorBoundary name="Application" fallback={fullPageFallback}>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
