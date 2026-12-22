// Trailing 5-point moving average of series[i][key], stored as `movingAverage`.
export function addMovingAverage(series, key = "value") {
  return series.map((point, index) => {
    const values = series
      .slice(Math.max(0, index - 4), index + 1)
      .map((item) => Number(item[key]))
      .filter(Number.isFinite);
    return {
      ...point,
      movingAverage: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
    };
  });
}
