CREATE TABLE IF NOT EXISTS consent_log (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ip_address      VARCHAR(45) NOT NULL,
    user_agent      TEXT,
    consent_text    TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_consent_log_created ON consent_log(created_at);
