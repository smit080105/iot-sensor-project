/** Formats a Date as YYYY-MM-DD in the browser's local time zone (for <input type="date">). */
export function localDateInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Start/end dates (inclusive, local time) for one of the dashboard's quick ranges. */
export function rangeDates(range, now = new Date()) {
  const end = localDateInputValue(now);
  const startDate = new Date(now);
  startDate.setHours(0, 0, 0, 0);
  const daysBack = range === "Last 7 days" ? 6 : range === "Last 30 days" ? 29 : 0;
  startDate.setDate(startDate.getDate() - daysBack);
  return { start: localDateInputValue(startDate), end };
}
