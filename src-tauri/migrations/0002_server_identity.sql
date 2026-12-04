ALTER TABLE servers ADD COLUMN auto_join_channels_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE servers ADD COLUMN encoding TEXT NOT NULL DEFAULT 'utf-8';
