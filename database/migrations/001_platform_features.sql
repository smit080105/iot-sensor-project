ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS auth_version INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower_unique
  ON users (LOWER(username));

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower_unique
  ON users (LOWER(email));

ALTER TABLE devices
  ADD COLUMN IF NOT EXISTS firmware_version VARCHAR(100);

CREATE TABLE IF NOT EXISTS alert_rules (
  id SERIAL PRIMARY KEY,
  dongle_id VARCHAR(100) REFERENCES devices(dongle_id) ON DELETE CASCADE,
  metric_type VARCHAR(50) NOT NULL,
  alert_type VARCHAR(50) NOT NULL,
  direction VARCHAR(10) NOT NULL CHECK (direction IN ('high', 'low')),
  warning_threshold NUMERIC,
  critical_threshold NUMERIC,
  clear_threshold NUMERIC NOT NULL,
  unit VARCHAR(20),
  enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (warning_threshold IS NOT NULL OR critical_threshold IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_alert_rules_scope_metric
  ON alert_rules (COALESCE(dongle_id, ''), metric_type, alert_type);

INSERT INTO alert_rules
  (dongle_id, metric_type, alert_type, direction, warning_threshold, critical_threshold, clear_threshold, unit)
VALUES
  (NULL, 'temperature', 'HIGH_TEMPERATURE', 'high', 30, 35, 28, 'C'),
  (NULL, 'voltage', 'VOLTAGE_SURGE', 'high', NULL, 250, 245, 'V'),
  (NULL, 'voltage', 'VOLTAGE_SAG', 'low', 190, NULL, 200, 'V'),
  (NULL, 'current', 'OVERCURRENT', 'high', 10, 15, 8, 'A')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS device_config_commands (
  id BIGSERIAL PRIMARY KEY,
  dongle_id VARCHAR(100) NOT NULL REFERENCES devices(dongle_id) ON DELETE CASCADE,
  requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  config JSONB NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'SENT', 'ACKNOWLEDGED', 'FAILED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_device_config_commands_device_time
  ON device_config_commands (dongle_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_migrations (
  name VARCHAR(255) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
