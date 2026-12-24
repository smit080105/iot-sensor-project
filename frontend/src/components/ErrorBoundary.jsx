import React from "react";

/**
 * Catches rendering errors below it so one broken panel shows a recoverable
 * message instead of blanking the whole console.
 *
 * `resetKey`: when it changes (e.g. a different device is selected) the
 * boundary clears its error and tries rendering the children again.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // Surfaced in the browser console for bug reports; no secrets are involved.
    console.error(`[ui] ${this.props.name || "Component"} crashed:`, error, info?.componentStack);
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) this.reset();
  }

  reset() {
    this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;

    if (this.props.fallback) return this.props.fallback({ error: this.state.error, reset: this.reset });

    return (
      <div className="dashboard-card error-boundary" role="alert">
        <h2 className="card-title">{this.props.name ? `${this.props.name} is unavailable` : "Something went wrong"}</h2>
        <p className="empty-text">This section hit an unexpected error. The rest of the console keeps working.</p>
        <button type="button" className="btn-load-data" onClick={this.reset}>
          Try again
        </button>
      </div>
    );
  }
}
