-- Outbound flood control is configurable per network: the sustained interval
-- between lines (after a short burst). 2000 ms matches irssi's default and
-- stays below Libera/OFTC Excess Flood limits.
ALTER TABLE servers ADD COLUMN send_interval_ms INTEGER NOT NULL DEFAULT 2000;
