'use client'

import { useCallback, useEffect, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FileText, Copy, Download, Loader2 } from './icons'
import { api } from '@/lib/api'
import { toast } from 'sonner'

type AuditEvent = {
  id: string
  level: string
  event: string
  details: Record<string, unknown>
  timestamp: string
  raw: string
}

type AuditGroup = {
  id: string
  events: AuditEvent[]
  startedAt: string | null
  lastEventAt: string | null
}

interface CampaignAuditProps {
  sessionId: string
  sessionName?: string
  status?: string
  activeAuditId?: string | null
  sentCount?: number
  failedCount?: number
  pendingCount?: number
  totalEmails?: number
}

const LEVEL_COLORS: Record<string, string> = {
  info: 'text-muted-foreground',
  success: 'text-emerald-600',
  warn: 'text-amber-600',
  error: 'text-rose-600',
}

function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toISOString().replace('T', ' ').slice(0, 19)
}

export function CampaignAudit({
  sessionId,
  sessionName,
  status,
  activeAuditId,
  sentCount = 0,
  failedCount = 0,
  pendingCount = 0,
  totalEmails = 0,
}: CampaignAuditProps) {
  const [audits, setAudits] = useState<AuditGroup[]>([])
  const [loading, setLoading] = useState(true)
  const recording = status === 'running' || status === 'queued' || status === 'paused'

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const query = activeAuditId ? `?auditId=${encodeURIComponent(activeAuditId)}` : ''
      const data = await api.get<{ audits: AuditGroup[] }>(`/api/sessions/${sessionId}/audit${query}`)
      setAudits(data.audits || [])
    } catch {
      if (!silent) setAudits([])
    } finally {
      if (!silent) setLoading(false)
    }
  }, [sessionId, activeAuditId])

  useEffect(() => {
    void load()
    if (!recording) return
    const timer = setInterval(() => void load(true), 2500)
    return () => clearInterval(timer)
  }, [load, recording])

  const reportText = () => {
    const lines = [
      'MAILPULSE CAMPAIGN AUDIT REPORT',
      '================================',
      `Generated: ${new Date().toISOString()}`,
      `Campaign: ${sessionName || sessionId}`,
      `Status: ${status || 'unknown'}`,
      `Counts: sent=${sentCount} failed=${failedCount} pending=${pendingCount} total=${totalEmails}`,
      'Sensitive values (passwords, tokens, email addresses) are redacted.',
      '',
    ]
    if (!audits.length) {
      lines.push('No audit events recorded for this campaign yet.')
      return lines.join('\n')
    }
    for (const audit of audits) {
      lines.push(`AUDIT RUN: ${audit.id}`)
      lines.push(`Started: ${audit.startedAt ? formatTime(audit.startedAt) : 'unknown'}`)
      for (const event of audit.events) {
        const details = Object.keys(event.details).length ? ` ${JSON.stringify(event.details)}` : ''
        lines.push(`[${formatTime(event.timestamp)}] ${event.level.toUpperCase().padEnd(7)} ${event.event}${details}`)
      }
      lines.push('')
    }
    return lines.join('\n')
  }

  const copyReport = async () => {
    const text = reportText()
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const area = document.createElement('textarea')
        area.value = text
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        document.body.removeChild(area)
      }
      toast.success('Audit report copied')
    } catch {
      toast.error('Could not copy the audit report')
    }
  }

  const downloadReport = () => {
    const blob = new Blob([reportText()], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `mailpulse-audit-${sessionId}-${Date.now()}.log`
    link.click()
    URL.revokeObjectURL(url)
    toast.success('Audit report downloaded')
  }

  const latest = audits[0]

  return (
    <Card className="bg-card border-border">
      <CardHeader className="py-3 px-4 border-b border-border flex flex-row items-center justify-between space-y-0 gap-2 flex-wrap">
        <CardTitle className="text-sm font-medium text-foreground flex items-center gap-2">
          <FileText className="h-4 w-4 text-sky-400" />
          Resume audit
          {recording && (
            <Badge variant="outline" className="text-[10px] h-5 border-sky-500/40 text-sky-500">
              <Loader2 className="h-3 w-3 mr-1 animate-spin" /> Recording
            </Badge>
          )}
        </CardTitle>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-muted-foreground hover:text-foreground hover:bg-muted"
            onClick={copyReport}
            disabled={!audits.length}
          >
            <Copy className="h-3.5 w-3.5" /> Copy report
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-muted-foreground hover:text-foreground hover:bg-muted"
            onClick={downloadReport}
            disabled={!audits.length}
          >
            <Download className="h-3.5 w-3.5" /> Download
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-3">
        {loading && !audits.length ? (
          <p className="text-xs text-muted-foreground">Loading audit events…</p>
        ) : !latest ? (
          <p className="text-xs text-muted-foreground">
            No audit events yet. Press <span className="font-medium text-foreground">Resume</span> once after this
            update; the audit will record the resume, SMTP verification, every failed send, and the exact pause reason.
          </p>
        ) : (
          <div className="space-y-3 max-h-[320px] overflow-y-auto scroll-thin">
            {audits.slice(0, 3).map((audit) => (
              <div key={audit.id} className="space-y-1">
                <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                  <span className="font-mono">Run {audit.id.slice(0, 8)}</span>
                  <span>·</span>
                  <span>{audit.events.length} events</span>
                  {audit.lastEventAt && <><span>·</span><span>Last {formatTime(audit.lastEventAt)}</span></>}
                </div>
                {audit.events.slice(-40).map((event) => (
                  <div key={event.id} className="flex items-start gap-2 rounded bg-muted/40 px-2 py-1 font-mono text-[11px]">
                    <span className="shrink-0 text-muted-foreground">{formatTime(event.timestamp)}</span>
                    <span className={`shrink-0 font-bold ${LEVEL_COLORS[event.level] || 'text-muted-foreground'}`}>
                      {event.level.slice(0, 4).toUpperCase()}
                    </span>
                    <span className="min-w-0 break-all text-foreground">
                      {event.event}
                      {Object.keys(event.details).length > 0 && (
                        <span className="text-muted-foreground"> {JSON.stringify(event.details)}</span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
