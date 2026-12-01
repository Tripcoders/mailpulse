import { db } from '@/lib/db'

// Vercel runs `prisma generate` at build time but does not apply migrations.
// Sender verification needs a new column at runtime, so the API heals the
// table on first use. ADD COLUMN IF NOT EXISTS makes this idempotent and safe
// to call from every serverless instance.
let ready: Promise<void> | null = null

export function ensureSmtpProfileSchema(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await db.$executeRawUnsafe('ALTER TABLE "SmtpProfile" ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3)')
      await db.$executeRawUnsafe(
        'CREATE INDEX IF NOT EXISTS "SmtpProfile_workspaceId_verifiedAt_idx" ON "SmtpProfile"("workspaceId", "verifiedAt")',
      ).catch(() => {})
    })().catch((error) => {
      ready = null // retry on the next request
      throw error
    })
  }
  return ready
}
