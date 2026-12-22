// Tiny shared state module so health checks and metrics can read the broker
// connection status without importing mqtt.js (and its startup side effects).
const { metrics } = require("./observability");

let connected = false;

function setMqttConnected(value) {
  connected = Boolean(value);
  metrics.mqttConnected.set(connected ? 1 : 0);
}

function isMqttConnected() {
  return connected;
}

module.exports = { setMqttConnected, isMqttConnected };
