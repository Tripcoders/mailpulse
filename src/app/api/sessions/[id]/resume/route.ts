import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { resumeSession } from '@/lib/sender-client'
import { withWorkspace } from '@/lib/workspace-context'
import { currentWorkspaceContext } from '@/lib/workspace-store'
import { isVercelCampaignQueueEnabled } from '@/lib/campaign-queue'
import { CampaignStartError, startQueuedCampaign } from '@/lib/campaign-queue-service'
import { createCampaignAuditId, logCampaignAudit, safeAuditError } from '@/lib/campaign-audit'
import { applyAuthenticatedSenderToCampaign, SenderSwitchError } from '@/lib/campaign-sender-switch'
export const runtime = 'nodejs'
export const maxDuration = 60
export const POST = withWorkspace(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  if (isVercelCampaignQueueEnabled()) {
    const session = await db.emailSession.findUnique({ where: { id } })
    if (!session) return NextResponse.json({ error: 'Campaign not found' }, { status: 404 })
    if (session.status !== 'paused') {
      return NextResponse.json({ error: 'Only a paused campaign can be resumed. Restart it with credentials if it has stopped.' }, { status: 409 })
    }
    const body = await req.json().catch(() => null)
    const auditId = createCampaignAuditId()
    try {
      const profileId = body && typeof body === 'object' && typeof (body as any).profileId === 'string'
        ? (body as any).profileId.trim()
        : ''
      if (profileId) {
        await applyAuthenticatedSenderToCampaign({
          sessionId: id,
          profileId,
          workspaceId: currentWorkspaceContext().workspaceId,
          auditId,
        })
      }
      return NextResponse.json(
        await startQueuedCampaign(
          id,
          body && typeof body === 'object' ? body : undefined,
          { auditId, action: 'resume' },
        ),
        { status: 202 },
      )
    } catch (error) {
      await logCampaignAudit({
        sessionId: id,
        auditId,
        event: 'resume_rejected',
        level: 'error',
        details: { status: session.status, message: safeAuditError(error) },
      })
      if (error instanceof CampaignStartError || error instanceof SenderSwitchError) {
        return NextResponse.json({ error: error.message, auditId }, { status: error.status })
      }
      console.error('Campaign resume failed:', error instanceof Error ? error.name : 'UnknownError')
      return NextResponse.json({ error: 'Campaign could not be resumed. Check its progress and try again.', auditId }, { status: 503 })
    }
  }
  await resumeSession(id)
  return NextResponse.json({ ok: true })
})
