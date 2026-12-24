// [interval in ms (null = off), label]. Live readings still stream over the
// WebSocket; polling re-syncs summaries, alerts and anything missed offline.
export const REFRESH_OPTIONS = [
  [null, "Off"],
  [10000, "Every 10 s"],
  [30000, "Every 30 s"],
  [60000, "Every 1 min"],
  [300000, "Every 5 min"],
];
