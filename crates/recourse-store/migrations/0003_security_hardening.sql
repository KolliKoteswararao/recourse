-- Phase 7: Dynamic Taint Tracking & Response DLP Metadata

ALTER TABLE runs ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transactions ADD COLUMN redacted_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transactions ADD COLUMN redacted_types_json TEXT;
