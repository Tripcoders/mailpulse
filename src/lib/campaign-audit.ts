import { randomUUID } from 'node:crypto'
import { db } from '@/lib/db'

export const AUDIT_PREFIX = '[AUDIT:'

export type AuditLevel = 'info' | 'warn' | 'error' | 'success'

export type ParsedAuditEvent = {
  auditId: string
  event: string
  details: Record<string, unknown>
  raw: string
}

export function createCampaignAuditId() {
  return randomUUID()
}

export function redactEmail(value: unknown) {
  const text = String(value ?? '').trim()
  const at = text.lastIndexOf('@')
  if (at <= 0 || at === text.length - 1) return '[redacted]'
  const local = text.slice(0, at)
  const domain = text.slice(at + 1)
  return `${local.slice(0, 1)}***@${domain}`
}

function sanitizeString(value: unknown) {
  let text = String(value ?? '')
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (email) => redactEmail(email))
  text = text.replace(
    /(password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie)\s*[:=]\s*["'`]?[^,\s;}"'`]+/gi,
    '$1=[redacted]',
  )
  return text.length > 4000 ? `${text.slice(0, 4000)}\n…[truncated]` : text
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return sanitizeString(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (depth >= 4) return sanitizeString(value)
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => sanitizeValue(item, depth + 1))
  if (typeof value === 'object') {
    const input = value as Record<string, unknown>
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(input).slice(0, 40)) {
      if (/^(password|passwd|pwd|secret|token|authorization|cookie|smtpPass)/i.test(key)) {
        output[key] = '[redacted]'
      } else {
        output[key] = sanitizeValue(item, depth + 1)
      }
    }
    return output
  }
  return sanitizeString(value)
}

export function safeAuditError(error: unknown) {
  if (error instanceof Error) {
    return sanitizeString(error.message || error.name || 'Unknown error')
  }
  return sanitizeString(error || 'Unknown error')
}

export function parseAuditLogMessage(message: string): ParsedAuditEvent | null {
  const match = String(message || '').match(/^\[AUDIT:([^\]]+)\]\s*([^|]*?)\s*(?:\|\s*([\s\S]*))?$/)
  if (!match) return null
  const [, auditId, event, rawDetails] = match
  let details: Record<string, unknown> = {}
  if (rawDetails) {
    try {
      const parsed = JSON.parse(rawDetails)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        details = parsed as Record<string, unknown>
      } else {
        details = { raw: rawDetails }
      }
    } catch {
      details = { raw: rawDetails }
    }
  }
  return { auditId, event: event.trim(), details, raw: String(message) }
}

/**
 * Writes a structured audit event into the campaign's persisted log. Passwords,
 * tokens and email addresses are redacted before anything is stored.
 */
export async function logCampaignAudit(input: {
  sessionId: string
  auditId: string
  event: string
  details?: Record<string, unknown>
  level?: AuditLevel
  recipient?: string | null
}) {
  try {
    const details = sanitizeValue(input.details ?? {})
    const message = `${AUDIT_PREFIX}${input.auditId}] ${input.event} | ${JSON.stringify(details)}`
    await db.sendLog.create({
      data: {
        sessionId: input.sessionId,
        level: input.level ?? 'info',
        message: message.slice(0, 4000),
        recipient: input.recipient ? redactEmail(input.recipient) : null,
      },
    })
  } catch {
    // Auditing must never break delivery.
  }
}

export async function findLatestAuditId(sessionId: string) {
  try {
    const row = await db.sendLog.findFirst({
      where: { sessionId, message: { startsWith: AUDIT_PREFIX } },
      orderBy: { createdAt: 'desc' },
      select: { message: true },
    })
    return row ? parseAuditLogMessage(row.message)?.auditId ?? null : null
  } catch {
    return null
  }
}
