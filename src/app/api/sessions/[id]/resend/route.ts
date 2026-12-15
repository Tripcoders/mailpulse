import { NextRequest, NextResponse } from 'next/server'
import { resendSession } from '@/lib/sender-client'
import { withWorkspace } from '@/lib/workspace-context'
import { isVercelCampaignQueueEnabled } from '@/lib/campaign-queue'
import { CampaignStartError, startQueuedCampaign } from '@/lib/campaign-queue-service'
import { createCampaignAuditId, logCampaignAudit, safeAuditError } from '@/lib/campaign-audit'
export const runtime = 'nodejs'
export const maxDuration = 60
export const POST = withWorkspace(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params

  if (isVercelCampaignQueueEnabled()) {
    const body = await req.json().catch(() => null)
    const auditId = createCampaignAuditId()
    try {
      const result = await startQueuedCampaign(
        id,
        body && typeof body === 'object' ? body : undefined,
        { resendFailedRecipients: true, auditId, action: 'resend' },
      )
      return NextResponse.json(result, { status: 202, headers: { 'Cache-Control': 'no-store' } })
    } catch (error) {
      await logCampaignAudit({
        sessionId: id,
        auditId,
        event: 'resend_rejected',
        level: 'error',
        details: { message: safeAuditError(error) },
      })
      if (error instanceof CampaignStartError) {
        return NextResponse.json({ error: error.message, auditId }, { status: error.status })
      }
      console.error('Campaign resend failed:', error instanceof Error ? error.name : 'UnknownError')
      return NextResponse.json({ error: 'Failed recipients could not be queued. Refresh the campaign and try again.', auditId }, { status: 503 })
    }
  }

  await resendSession(id)
  return NextResponse.json({ ok: true })
})
