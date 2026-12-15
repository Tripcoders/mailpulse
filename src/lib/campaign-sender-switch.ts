import { db } from '@/lib/db'
import { ensureSmtpProfileSchema } from '@/lib/smtp-profile-schema'
import { logCampaignAudit, redactEmail } from '@/lib/campaign-audit'

export class SenderSwitchError extends Error {
  status: number

  constructor(message: string, status = 400) {
    super(message)
    this.name = 'SenderSwitchError'
    this.status = status
  }
}

/**
 * Applies a saved, verified sender to a campaign before resuming it. Recipient
 * statuses are not touched, so already-sent emails are never resent.
 */
export async function applyAuthenticatedSenderToCampaign(input: {
  sessionId: string
  profileId: string
  workspaceId: string
  auditId: string
}) {
  await ensureSmtpProfileSchema()

  const profile = await db.smtpProfile.findUnique({ where: { id: input.profileId } })
  if (!profile || profile.workspaceId !== input.workspaceId) {
    throw new SenderSwitchError('Saved sender not found in this workspace.', 404)
  }
  if (!profile.smtpPassEnc) {
    throw new SenderSwitchError('This saved sender has no remembered password. Save its password and verify it first.', 409)
  }
  if (!profile.verifiedAt) {
    throw new SenderSwitchError('This sender is not authenticated. Run its SMTP test successfully first.', 409)
  }

  const session = await db.emailSession.findUnique({ where: { id: input.sessionId } })
  if (!session || session.workspaceId !== input.workspaceId) {
    throw new SenderSwitchError('Campaign not found in this workspace.', 404)
  }

  await db.emailSession.update({
    where: { id: input.sessionId },
    data: {
      fromName: profile.fromName,
      fromEmail: profile.fromEmail,
      providerType: profile.providerType,
      smtpHost: profile.smtpHost,
      smtpPort: profile.smtpPort,
      smtpSecure: profile.smtpSecure,
    },
  })
  await db.smtpProfile.update({ where: { id: profile.id }, data: { lastUsedAt: new Date() } }).catch(() => {})

  await logCampaignAudit({
    sessionId: input.sessionId,
    auditId: input.auditId,
    event: 'sender_switched',
    level: 'info',
    details: {
      from: redactEmail(session.fromEmail),
      to: redactEmail(profile.fromEmail),
      providerType: profile.providerType,
      authenticated: true,
    },
  })

  return profile
}
