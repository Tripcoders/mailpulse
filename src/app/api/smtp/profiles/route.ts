import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { encryptSecret } from '@/lib/crypto'
import { ensureSmtpProfileSchema } from '@/lib/smtp-profile-schema'
import { withWorkspace } from '@/lib/workspace-context'
import { currentWorkspaceId } from '@/lib/workspace-store'

export const runtime = 'nodejs'

// GET /api/smtp/profiles — saved senders. Passwords are NEVER returned.
export const GET = withWorkspace(async (_req: NextRequest) => {
  try {
    await ensureSmtpProfileSchema()
    const profiles = await db.smtpProfile.findMany({
      orderBy: [{ isDefault: 'desc' }, { lastUsedAt: 'desc' }],
    })
    const safe = profiles.map(publicProfile)
    // Verified senders come first so the campaign chooser never has to make
    // the user hunt through credentials that are not ready to send.
    safe.sort((a, b) => Number(b.isAuthenticated) - Number(a.isAuthenticated))
    return NextResponse.json({ profiles: safe })
  } catch (e: any) {
    console.error('profiles get error', e)
    return NextResponse.json({ profiles: [] })
  }
})

// POST /api/smtp/profiles — create or update a saved sender.
// Body: { id?, name?, providerType, fromName, fromEmail, smtpHost?,
//         smtpPort?, smtpSecure?, smtpUser, smtpPass?, setDefault? }
// Passing smtpPass stores it encrypted; omitting it keeps the existing password.
// Changing any credential clears the verified flag until /api/smtp/test succeeds.
export const POST = withWorkspace(async (req: NextRequest) => {
  try {
    await ensureSmtpProfileSchema()
    const body = await req.json()
    const { id, name, providerType, fromName, fromEmail, smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass, setDefault } = body
    if (!smtpUser || !providerType) {
      return NextResponse.json({ error: 'smtpUser and providerType are required' }, { status: 400 })
    }

    const existingById = id
      ? await db.smtpProfile.findUnique({ where: { id: String(id) } })
      : null
    const existingByUser = await db.smtpProfile.findFirst({ where: { smtpUser: String(smtpUser) } })
    const target = existingById || existingByUser

    // Changing the login of one sender must not collide with another sender.
    if (existingById && existingByUser && existingByUser.id !== existingById.id) {
      return NextResponse.json(
        { error: 'That SMTP username is already saved on another sender. Open that sender instead, or use a different username.' },
        { status: 409 },
      )
    }

    const normalized = {
      providerType: String(providerType),
      smtpUser: String(smtpUser),
      smtpHost: smtpHost ? String(smtpHost) : null,
      smtpPort: smtpPort ? Number(smtpPort) : null,
      smtpSecure: !!smtpSecure,
    }
    const credentialsChanged = !target || Boolean(smtpPass) || authFingerprint(target) !== authFingerprint(normalized)

    const data: any = {
      name: String(name || '').trim() || target?.name || `${fromName || 'Saved sender'} — ${fromEmail || smtpUser}`,
      providerType: normalized.providerType,
      fromName: fromName || smtpUser.split('@')[0],
      fromEmail: fromEmail || smtpUser,
      smtpHost: normalized.smtpHost,
      smtpPort: normalized.smtpPort,
      smtpSecure: normalized.smtpSecure,
      smtpUser: normalized.smtpUser,
      lastUsedAt: new Date(),
    }
    if (smtpPass) data.smtpPassEnc = encryptSecret(String(smtpPass))
    if (credentialsChanged) data.verifiedAt = null

    const isFirstProfile = (await db.smtpProfile.count()) === 0
    let profile
    if (existingById) {
      if (!smtpPass) data.smtpPassEnc = existingById.smtpPassEnc
      profile = await db.smtpProfile.update({ where: { id: existingById.id }, data })
    } else {
      if (existingByUser && !smtpPass) data.smtpPassEnc = existingByUser.smtpPassEnc
      profile = await db.smtpProfile.upsert({
        where: {
          workspaceId_smtpUser: {
            workspaceId: currentWorkspaceId(),
            smtpUser: normalized.smtpUser,
          },
        },
        update: data,
        create: {
          ...data,
          smtpPassEnc: data.smtpPassEnc || '',
          verifiedAt: credentialsChanged ? null : (existingByUser as any)?.verifiedAt || null,
        },
      })
    }

    // Only a new first sender or an explicit request promotes a sender to the
    // default. Saving a second sender no longer silently replaces the default.
    if (setDefault === true || isFirstProfile || target?.isDefault) {
      await db.smtpProfile.updateMany({ data: { isDefault: false } })
      profile = await db.smtpProfile.update({ where: { id: profile.id }, data: { isDefault: true } })
    }

    return NextResponse.json({ profile: publicProfile(profile) })
  } catch (e: any) {
    console.error('profiles post error', e)
    return NextResponse.json({ error: e?.message || 'Failed to save profile' }, { status: 500 })
  }
}, { writeRole: 'admin' })

// PATCH /api/smtp/profiles — rename, make default, revoke the password, or
// persist the result of a successful SMTP verification.
// Body: { id, name?, isDefault?, clearPassword?, verified? }
export const PATCH = withWorkspace(async (req: NextRequest) => {
  try {
    await ensureSmtpProfileSchema()
    const body = await req.json()
    const id = String(body.id || '')
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

    const existing = await db.smtpProfile.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ error: 'Saved sender not found' }, { status: 404 })

    const data: any = {}
    if (typeof body.name === 'string' && body.name.trim()) data.name = body.name.trim()
    if (body.clearPassword) {
      data.smtpPassEnc = ''
      data.verifiedAt = null
    }
    if (body.verified === true) {
      if (body.clearPassword || !existing.smtpPassEnc) {
        return NextResponse.json({ error: 'Verify the sender with a password before marking it authenticated.' }, { status: 400 })
      }
      data.verifiedAt = new Date()
      data.lastUsedAt = new Date()
    } else if (body.verified === false) {
      data.verifiedAt = null
    }

    let profile = Object.keys(data).length
      ? await db.smtpProfile.update({ where: { id }, data })
      : existing

    if (body.isDefault) {
      await db.smtpProfile.updateMany({ data: { isDefault: false } })
      profile = await db.smtpProfile.update({ where: { id }, data: { isDefault: true } })
    }

    return NextResponse.json({ profile: publicProfile(profile) })
  } catch (e: any) {
    console.error('profiles patch error', e)
    return NextResponse.json({ error: e?.message || 'Failed to update sender' }, { status: 500 })
  }
}, { writeRole: 'admin' })

// DELETE /api/smtp/profiles?id=
export const DELETE = withWorkspace(async (req: NextRequest) => {
  try {
    await ensureSmtpProfileSchema()
    const id = req.nextUrl.searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

    const existing = await db.smtpProfile.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ ok: true })

    await db.smtpProfile.delete({ where: { id } })

    // Never leave the list without a default, and prefer another verified
    // sender so a fresh campaign still starts with one click.
    if (existing.isDefault) {
      const candidates = await db.smtpProfile.findMany({ orderBy: { lastUsedAt: 'desc' } })
      const next = candidates.find((p) => p.smtpPassEnc && p.verifiedAt) || candidates[0]
      if (next) await db.smtpProfile.update({ where: { id: next.id }, data: { isDefault: true } })
    }

    return NextResponse.json({ ok: true })
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Delete failed' }, { status: 500 })
  }
}, { writeRole: 'admin' })

function publicProfile(profile: any) {
  if (!profile) return profile
  const { smtpPassEnc, verifiedAt, ...rest } = profile
  const hasPassword = String(smtpPassEnc || '').length > 0
  return {
    ...rest,
    verifiedAt: verifiedAt ? (verifiedAt instanceof Date ? verifiedAt.toISOString() : verifiedAt) : null,
    hasPassword,
    isAuthenticated: hasPassword && Boolean(verifiedAt),
  }
}

function authFingerprint(profile: any) {
  return [
    String(profile.providerType || ''),
    String(profile.smtpUser || ''),
    String(profile.smtpHost || ''),
    profile.smtpPort == null ? '' : String(profile.smtpPort),
    profile.smtpSecure ? '1' : '0',
  ].join('|')
}
