import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { withWorkspace } from '@/lib/workspace-context'
import { currentWorkspaceContext } from '@/lib/workspace-store'
import { createCampaignRunId, enqueueCampaignBatch } from '@/lib/campaign-queue'
import { createCampaignAuditId, logCampaignAudit, safeAuditError } from '@/lib/campaign-audit'

export const runtime = 'nodejs'
export const maxDuration = 60

const MIN_DELAY_MS = 60_000
const MAX_DELAY_MS = 6 * 24 * 60 * 60 * 1000

// POST /api/sessions/[id]/schedule-resume
// Queues a safe resume for a paused campaign after a provider quota window.
export const POST = withWorkspace(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const session = await db.emailSession.findUnique({ where: { id } })
  if (!session) return NextResponse.json({ error: 'Campaign not found' }, { status: 404 })
  if (session.status !== 'paused') {
    return NextResponse.json({ error: 'Only a paused campaign can be scheduled for resume.' }, { status: 409 })
  }

  const body = await req.json().catch(() => null)
  const requested = Number((body as any)?.delayMs || 24 * 60 * 60 * 1000)
  const delayMs = Number.isFinite(requested) ? Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, Math.round(requested))) : 24 * 60 * 60 * 1000
  const auditId = createCampaignAuditId()
  const resumeAt = new Date(Date.now() + delayMs).toISOString()

  await logCampaignAudit({
    sessionId: id,
    auditId,
    event: 'scheduled_resume_requested',
    level: 'info',
    details: { delayMs, resumeAt },
  })

  try {
    await enqueueCampaignBatch(
      {
        workspaceId: currentWorkspaceContext().workspaceId,
        sessionId: id,
        runId: createCampaignRunId(),
        batchIndex: 0,
        auditId,
        action: 'resume',
      },
      delayMs,
    )
    return NextResponse.json({ ok: true, resumeAt, auditId }, { status: 202 })
  } catch (error) {
    await logCampaignAudit({
      sessionId: id,
      auditId,
      event: 'scheduled_resume_failed',
      level: 'error',
      details: { message: safeAuditError(error) },
    })
    return NextResponse.json({ error: 'Could not schedule the resume. Try again.', auditId }, { status: 503 })
  }
})
