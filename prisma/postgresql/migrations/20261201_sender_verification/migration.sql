-- Authenticated sender verification. Only SMTP profiles with a saved password
-- and a successful /api/smtp/test result are offered to campaigns.
-- Idempotent so it is safe to run more than once (Vercel also self-heals the
-- column on first API use).
ALTER TABLE "SmtpProfile" ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "SmtpProfile_workspaceId_verifiedAt_idx" ON "SmtpProfile"("workspaceId", "verifiedAt");
