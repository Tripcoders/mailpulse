import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { withWorkspace } from '@/lib/workspace-context'
import { currentWorkspaceContext } from '@/lib/workspace-store'
import { AUDIT_PREFIX, parseAuditLogMessage, type ParsedAuditEvent } from '@/lib/campaign-audit'

export const runtime = 'nodejs'

// GET /api/sessions/[id]/audit?auditId=&limit=
// Returns redacted, structured resume/start audit events for a campaign.
export const GET = withWorkspace(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const { searchParams } = new URL(req.url)
  const limit = Math.min(2000, Math.max(1, Number(searchParams.get('limit') || '1000')))
  const auditId = searchParams.get('auditId')?.trim() || ''
  const workspaceId = currentWorkspaceContext().workspaceId

  const rows = await db.sendLog.findMany({
    where: {
      sessionId: id,
      workspaceId,
      message: { startsWith: auditId ? `${AUDIT_PREFIX}${auditId}]` : AUDIT_PREFIX },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
  })

  type AuditEvent = ParsedAuditEvent & { id: string; level: string; timestamp: string }
  const events: AuditEvent[] = []
  for (const row of rows.reverse()) {
    const parsed = parseAuditLogMessage(row.message)
    if (!parsed) continue
    events.push({
      ...parsed,
      id: row.id,
      level: row.level,
      timestamp: row.createdAt.toISOString(),
    })
  }

  const grouped = new Map<string, AuditEvent[]>()
  for (const event of events) {
    const list = grouped.get(event.auditId) || []
    list.push(event)
    grouped.set(event.auditId, list)
  }

  const audits = Array.from(grouped.entries())
    .map(([id, auditEvents]) => ({
      id,
      events: auditEvents,
      startedAt: auditEvents[0]?.timestamp || null,
      lastEventAt: auditEvents[auditEvents.length - 1]?.timestamp || null,
    }))
    .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))

  return NextResponse.json({ audits, latestAuditId: audits[0]?.id || null })
})
