'use client'

import { useState, useRef, useCallback, useEffect } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { toast } from 'sonner'
import {
  UploadCloud, FileSpreadsheet, ArrowRight, ArrowLeft, Send, Paperclip, X,
  Mail, PenLine, ImageIcon, CheckCircle2, AlertTriangle, Loader2,
  Save, FileText, ShieldCheck, Zap, Settings2, User, Link2, Bold, Italic,
  Eye, Sparkles, RotateCcw, Trash2, CircleAlert, Info,
  History, DuoTile, ColorPicker, Users, UserPlus,
} from './icons'
import { RecipientPicker } from './recipient-picker'
import { api, reportClientIssue } from '@/lib/api'
import { formatBytes } from './helpers'
import type { Recipient, StagedAttachment, Signature, EmailTemplate, ProviderType, Suggestion } from '@/lib/types'

interface WizardProps {
  onLaunched: (sessionId: string) => void
  onCancel: () => void
  initialName?: string
  initialColor?: string
  initialCategory?: string
  // New campaigns start blank. Only a normal page load / refresh restores the
  // auto-saved draft, so clicking "New campaign" can never resurrect old work.
  freshStart?: boolean
  // Optional saved setup to import into the blank campaign after hydration.
  initialTemplateId?: string | null
}

const STEPS = [
  { title: 'Recipients', icon: Users, hint: 'CSV, paste, or one by one' },
  { title: 'Compose', icon: PenLine, hint: 'Subject + body + signature' },
  { title: 'Attachments', icon: Paperclip, hint: 'Optional files' },
  { title: 'Sender & SMTP', icon: ShieldCheck, hint: 'From + provider + login' },
  { title: 'Review & Launch', icon: Send, hint: 'Checklist + send' },
]

// Logos pulled live from a public logo API (Simple Icons CDN — no key required).
// Each provider shows its brand mark so you can tell SMTPs apart at a glance.
const LOGO = (slug: string) => `https://cdn.simpleicons.org/${slug}`
const FAVICON = (domain: string) => `https://www.google.com/s2/favicons?domain=${domain}&sz=64`

const MAX_HTML_IMPORT_BYTES = 2 * 1024 * 1024
const HTML_IMPORT_FEEDBACK_MS = 450
const isHtmlImportFile = (file: File) => /\.html?$/i.test(file.name) || file.type.toLowerCase() === 'text/html'

const PROVIDERS: { value: ProviderType; label: string; hint: string; logo: string | null; fallbackLogo: string | null; helpUrl: string | null; helpLabel: string }[] = [
  { value: 'gmail', label: 'Gmail', hint: 'smtp.gmail.com · 465 SSL', logo: LOGO('gmail'), fallbackLogo: FAVICON('mail.google.com'), helpUrl: 'https://myaccount.google.com/apppasswords', helpLabel: 'How to get a Gmail app password →' },
  { value: 'yahoo', label: 'Yahoo Mail', hint: 'smtp.mail.yahoo.com · 465 SSL', logo: LOGO('yahoo'), fallbackLogo: FAVICON('mail.yahoo.com'), helpUrl: 'https://help.yahoo.com/kb/generate-manage-third-party-passwords-sln15241.html', helpLabel: 'How to get a Yahoo app password →' },
  { value: 'outlook', label: 'Outlook / O365', hint: 'smtp.office365.com · 587 STARTTLS', logo: LOGO('microsoftoutlook'), fallbackLogo: FAVICON('outlook.live.com'), helpUrl: 'https://support.microsoft.com/en-us/account-billing/using-app-passwords-with-apps-that-don-t-support-two-step-verification-5896ed9b-4263-e681-128a-a6f2979a7944', helpLabel: 'How to get an Outlook app password →' },
  { value: 'icloud', label: 'iCloud Mail', hint: 'smtp.mail.me.com · 587 STARTTLS', logo: LOGO('icloud'), fallbackLogo: FAVICON('icloud.com'), helpUrl: 'https://support.apple.com/en-us/102654', helpLabel: 'How to get an iCloud app-specific password →' },
  { value: 'zoho', label: 'Zoho Mail', hint: 'smtp.zoho.com · 465 SSL', logo: LOGO('zoho'), fallbackLogo: FAVICON('zoho.com'), helpUrl: 'https://help.zoho.com/portal/en/kb/zoho-accounts/manage-your-profile/article/app-passwords', helpLabel: 'How to get a Zoho app password →' },
  { value: 'sendgrid', label: 'SendGrid', hint: 'smtp.sendgrid.net · 587 STARTTLS', logo: LOGO('sendgrid'), fallbackLogo: FAVICON('sendgrid.com'), helpUrl: 'https://docs.sendgrid.com/ui/account-and-settings/api-keys', helpLabel: 'How to create a SendGrid API key →' },
  { value: 'mailgun', label: 'Mailgun', hint: 'smtp.mailgun.org · 587 STARTTLS', logo: LOGO('mailgun'), fallbackLogo: FAVICON('mailgun.com'), helpUrl: 'https://documentation.mailgun.com/en/latest/user_manual.html#smtp-credentials', helpLabel: 'Where to find Mailgun SMTP credentials →' },
  { value: 'ses', label: 'Amazon SES', hint: 'email-smtp.us-east-1 · 587 STARTTLS', logo: LOGO('amazonwebservices'), fallbackLogo: FAVICON('aws.amazon.com'), helpUrl: 'https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html', helpLabel: 'How to get SES SMTP credentials →' },
  { value: 'smtp', label: 'Custom SMTP', hint: 'Any host — enter host & port', logo: null, fallbackLogo: null, helpUrl: null, helpLabel: '' },
]

function ProviderLogo({ provider, size = 22 }: { provider: { value: string; label: string; logo: string | null; fallbackLogo?: string | null }; size?: number }) {
  const [stage, setStage] = useState(0)
  const loadedRef = useRef(false)
  const src = stage === 0 ? provider.logo : provider.fallbackLogo
  // Advance to the next source if the current one hasn't loaded within 4s
  // (covers CDNs that hang without firing onError, plus 404s).
  useEffect(() => {
    loadedRef.current = false
    if (!src || stage > 1) return
    const t = setTimeout(() => {
      if (!loadedRef.current) setStage((s) => s + 1)
    }, 4000)
    return () => clearTimeout(t)
  }, [src, stage])
  if (!src || stage > 1) {
    return (
      <span
        className="rounded-md bg-muted flex items-center justify-center font-bold text-muted-foreground shrink-0"
        style={{ width: size, height: size, fontSize: size * 0.5 }}
        aria-hidden
      >
        {provider.label.charAt(0)}
      </span>
    )
  }
  return (
    <img
      src={src}
      alt={`${provider.label} logo`}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className="object-contain shrink-0"
      loading="lazy"
      onLoad={() => { loadedRef.current = true }}
      onError={() => setStage((s) => s + 1)}
    />
  )
}

export function Wizard({ onLaunched, onCancel, initialName, initialColor, initialCategory, freshStart = false, initialTemplateId = null }: WizardProps) {
  const [step, setStep] = useState(0)
  const [sessionName, setSessionName] = useState(initialName || '')
  const [sessionColor, setSessionColor] = useState(initialColor || '#3b82f6')
  const [sessionCategory, setSessionCategory] = useState(initialCategory || 'General')

  // Step 1: Recipients (CSV, bulk paste, or one by one)
  const [recipients, setRecipients] = useState<Recipient[]>([])
  const [csvMeta, setCsvMeta] = useState<any>(null)
  const [parsing, setParsing] = useState(false)
  const [recipientMode, setRecipientMode] = useState<'csv' | 'paste'>('csv')
  const [recipientSource, setRecipientSource] = useState<'csv' | 'paste' | null>(null)
  const [pasteText, setPasteText] = useState('')

  // Step 2: Compose
  const [subject, setSubject] = useState('')
  const [bodyHtml, setBodyHtml] = useState('')
  const [htmlDragOver, setHtmlDragOver] = useState(false)
  const [importingHtml, setImportingHtml] = useState(false)
  const htmlDropDepth = useRef(0)
  const htmlInputRef = useRef<HTMLInputElement>(null)
  const [signatureText, setSignatureText] = useState('')
  const [signatureImage, setSignatureImage] = useState<string>('')
  const [signatures, setSignatures] = useState<Signature[]>([])
  const [templates, setTemplates] = useState<EmailTemplate[]>([])
  const [saveSigOpen, setSaveSigOpen] = useState(false)
  const [saveTplOpen, setSaveTplOpen] = useState(false)
  const [sigName, setSigName] = useState('')
  const [tplName, setTplName] = useState('')
  const [tplCategory, setTplCategory] = useState('General')
  const [tplImageData, setTplImageData] = useState('')
  const [tplImageLabel, setTplImageLabel] = useState('')
  const [tplIncludeAll, setTplIncludeAll] = useState(true)
  const tplImageInputRef = useRef<HTMLInputElement>(null)
  const [pickerValue, setPickerValue] = useState('')

  // Step 3: Attachments
  const [attachments, setAttachments] = useState<StagedAttachment[]>([])
  const [attDragOver, setAttDragOver] = useState(false)
  const [uploadingAtt, setUploadingAtt] = useState(false)
  const attInputRef = useRef<HTMLInputElement>(null)

  // Step 4: SMTP
  const [fromName, setFromName] = useState('')
  const [fromEmail, setFromEmail] = useState('')
  const [providerType, setProviderType] = useState<ProviderType>('gmail')
  const [smtpHost, setSmtpHost] = useState('')
  const [smtpPort, setSmtpPort] = useState('587')
  const [smtpSecure, setSmtpSecure] = useState(false)
  const [smtpUser, setSmtpUser] = useState('')
  const [smtpPass, setSmtpPass] = useState('')
  const [batchSize, setBatchSize] = useState('10')
  const [batchDelayMs, setBatchDelayMs] = useState('2000')
  const [perEmailDelayMs, setPerEmailDelayMs] = useState('500')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)

  const [launching, setLaunching] = useState(false)

  // ── Persistence: profiles (remembered SMTP), settings, draft autosave, suggestions ──
  const [profiles, setProfiles] = useState<any[]>([])
  const [rememberPass, setRememberPass] = useState(true)
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null)
  const [savingSender, setSavingSender] = useState(false)
  const [autoRestoredAt, setAutoRestoredAt] = useState<string | null>(null)
  // Nothing is editable until saved profiles/settings/draft/templates have
  // loaded. Otherwise a late draft response can wipe recipients an upload or
  // paste just added — the classic "it didn't add" race.
  const [hydrationReady, setHydrationReady] = useState(false)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [suggestionsOpen, setSuggestionsOpen] = useState(true)
  const bootstrappedRef = useRef(false)
  const draftTimer = useRef<any>(null)
  const suggestTimer = useRef<any>(null)
  const smtpUserRef = useRef<HTMLInputElement>(null)
  const [renamingProfileId, setRenamingProfileId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [authenticatingProfileId, setAuthenticatingProfileId] = useState<string | null>(null)

  // "Authenticated" means the saved password passed a real SMTP check on the
  // server. Only these senders appear in the campaign chooser.
  const selectedProfile = profiles.find((p) => p.id === selectedProfileId) || null
  const authenticatedProfiles = profiles.filter((p) => p.isAuthenticated || (p.hasPassword && p.verifiedAt))
  const canSendWithoutTyping = !!selectedProfile?.hasPassword && !!selectedProfile?.isAuthenticated

  // Restores EVERY field from a saved snapshot — the live draft or a named
  // template. Empty strings are assigned too, so a saved blank field clears
  // the current value instead of leaving stale data behind.
  const applySnapshot = (c: Record<string, any>) => {
    if (!c || typeof c !== 'object') return
    if (typeof c.sessionName === 'string') setSessionName(c.sessionName)
    if (typeof c.sessionColor === 'string') setSessionColor(c.sessionColor)
    if (typeof c.sessionCategory === 'string') setSessionCategory(c.sessionCategory)
    if (Array.isArray(c.recipients)) setRecipients(c.recipients)
    if (c.csvMeta !== undefined) setCsvMeta(c.csvMeta)
    if (c.recipientMode === 'csv' || c.recipientMode === 'paste') setRecipientMode(c.recipientMode)
    if (c.recipientSource === 'csv' || c.recipientSource === 'paste') setRecipientSource(c.recipientSource)
    else if (Array.isArray(c.recipients) && c.recipients.length > 0) setRecipientSource(c.csvMeta ? 'csv' : 'paste')
    if (typeof c.pasteText === 'string') setPasteText(c.pasteText)
    if (typeof c.subject === 'string') setSubject(c.subject)
    if (typeof c.bodyHtml === 'string') setBodyHtml(c.bodyHtml)
    if (typeof c.signatureText === 'string') setSignatureText(c.signatureText)
    if (typeof c.signatureImage === 'string') setSignatureImage(c.signatureImage)
    if (Array.isArray(c.attachments)) setAttachments(c.attachments)
    if (typeof c.fromName === 'string') setFromName(c.fromName)
    if (typeof c.fromEmail === 'string') setFromEmail(c.fromEmail)
    if (PROVIDERS.some((p) => p.value === c.providerType)) setProviderType(c.providerType as ProviderType)
    if (typeof c.smtpHost === 'string') setSmtpHost(c.smtpHost)
    if (typeof c.smtpPort === 'string' || typeof c.smtpPort === 'number') {
      setSmtpPort(String(c.smtpPort))
      setSmtpSecure(!!c.smtpSecure)
    }
    if (typeof c.smtpUser === 'string') setSmtpUser(c.smtpUser)
    if (typeof c.smtpPass === 'string') setSmtpPass(c.smtpPass)
    if (typeof c.rememberPass === 'boolean') setRememberPass(c.rememberPass)
    setSelectedProfileId(typeof c.selectedProfileId === 'string' ? c.selectedProfileId : null)
    if (typeof c.batchSize === 'string' || typeof c.batchSize === 'number') setBatchSize(String(c.batchSize))
    if (typeof c.batchDelayMs === 'string' || typeof c.batchDelayMs === 'number') setBatchDelayMs(String(c.batchDelayMs))
    if (typeof c.perEmailDelayMs === 'string' || typeof c.perEmailDelayMs === 'number') setPerEmailDelayMs(String(c.perEmailDelayMs))
    if (typeof c.step === 'number' && c.step >= 0 && c.step < STEPS.length) setStep(c.step)
  }

  // ── Bootstrap: load profiles, settings, templates and (when continuing an
  //    existing session) the auto-saved draft. The UI stays locked until this
  //    finishes so a slow response can't overwrite what the user just typed. ──
  useEffect(() => {
    let alive = true
    ;(async () => {
      const [profilesRes, settingsRes, draftRes, templatesRes, signaturesRes] = await Promise.all([
        api.listProfiles().catch(() => ({ profiles: [] })),
        api.getSettings().catch(() => ({ settings: {} as any })),
        freshStart ? Promise.resolve({ draft: null }) : api.getDraft().catch(() => ({ draft: null })),
        api.listTemplates().catch(() => ({ templates: [] })),
        api.listSignatures().catch(() => ({ signatures: [] })),
      ])
      if (!alive) return
      const profileList = profilesRes.profiles || []
      setProfiles(profileList)

      // Prefer an authenticated default, then any authenticated sender. An
      // unverified profile can still be loaded for editing, but it is never
      // treated as ready to send until its SMTP check succeeds.
      const ready = profileList.filter((p: any) => p.hasPassword && p.verifiedAt)
      const preferred = ready.find((p: any) => p.isDefault) || ready[0] || profileList.find((p: any) => p.isDefault) || profileList[0]
      if (preferred) {
        if (preferred.providerType) setProviderType(preferred.providerType)
        setFromName(preferred.fromName || '')
        setFromEmail(preferred.fromEmail || '')
        setSmtpUser(preferred.smtpUser || '')
        setSelectedProfileId(preferred.id)
        setRememberPass(true)
        if (preferred.smtpHost) setSmtpHost(preferred.smtpHost)
        if (preferred.smtpPort) {
          setSmtpPort(String(preferred.smtpPort))
          setSmtpSecure(!!preferred.smtpSecure)
        }
        if (preferred.hasPassword && preferred.verifiedAt && !freshStart) {
          setTestResult({
            ok: true,
            message: `Authenticated sender loaded — ${preferred.fromEmail || preferred.smtpUser}. The password is remembered; you can launch without re-typing it.`,
          })
        } else if (preferred.hasPassword) {
          setTestResult({
            ok: false,
            message: `${preferred.fromEmail || preferred.smtpUser} has a saved password but has not been verified yet. Click Test connection before using it.`,
          })
        }
      }

      // Remembered settings: default to the last used provider + throttles.
      const s = settingsRes.settings || {}
      const last = s.lastCampaign as any
      if (last) {
        // A saved sender is more authoritative than the last campaign preset.
        if (last.providerType && !preferred) setProviderType(last.providerType)
        if (last.batchSize) setBatchSize(last.batchSize)
        if (last.batchDelayMs) setBatchDelayMs(last.batchDelayMs)
        if (last.perEmailDelayMs) setPerEmailDelayMs(last.perEmailDelayMs)
      }

      const loadedTemplates = (templatesRes.templates || []) as EmailTemplate[]
      setTemplates(loadedTemplates)
      setSignatures((signaturesRes.signatures || []) as Signature[])

      // Saved work is restored AUTOMATICALLY on a normal load — no button to
      // press after login, logout, refresh or redeploy. A fresh campaign skips
      // this entirely; an explicitly chosen template wins over the old draft.
      if (draftRes.draft) {
        try {
          applySnapshot(JSON.parse(draftRes.draft.content))
          setAutoRestoredAt(draftRes.draft.updatedAt)
        } catch {
          // A corrupt draft must never block a fresh campaign.
        }
      }
      if (initialTemplateId) {
        const chosen = loadedTemplates.find((t) => t.id === initialTemplateId)
        if (chosen) {
          applyTemplate(chosen, true)
          setAutoRestoredAt(null)
        }
      }
      bootstrappedRef.current = true
      setHydrationReady(true)
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freshStart, initialTemplateId])

  // ── Full snapshot of every field. The app password is encrypted by the
  //    server before the snapshot is written to Neon (see form-snapshot.ts).
  const snapshot = () => ({
    step, sessionName, sessionColor, sessionCategory, recipients, csvMeta,
    recipientMode, recipientSource, pasteText,
    subject, bodyHtml, signatureText, signatureImage, attachments,
    fromName, fromEmail, providerType, smtpHost, smtpPort, smtpSecure,
    smtpUser, smtpPass, rememberPass, selectedProfileId,
    batchSize, batchDelayMs, perEmailDelayMs,
    savedAt: new Date().toISOString(),
  })
  const kafkaDeps = [hydrationReady, step, sessionName, sessionColor, sessionCategory, recipients, csvMeta, recipientMode, recipientSource, pasteText, subject, bodyHtml, signatureText, signatureImage, attachments, fromName, fromEmail, providerType, smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass, rememberPass, selectedProfileId, batchSize, batchDelayMs, perEmailDelayMs]

  // ── Autosave: debounced 1.2s after any change, so a crash/power-cut never
  //    loses work. Runs after initial bootstrap: user edits win over the draft.
  useEffect(() => {
    if (!hydrationReady || !bootstrappedRef.current) return
    window.clearTimeout(draftTimer.current)
    draftTimer.current = window.setTimeout(() => {
      api.saveDraft(snapshot()).catch(() => {})
    }, 1200)
    return () => window.clearTimeout(draftTimer.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, kafkaDeps)

  // ── Smart suggestions: debounced refresh from the local engine ──
  const refreshSuggestions = useCallback(() => {
    window.clearTimeout(suggestTimer.current)
    suggestTimer.current = window.setTimeout(() => {
      api.suggest({
        recipientsCount: recipients.length,
        fromEmail, providerType, subject, bodyHtml,
        batchSize: Number(batchSize), batchDelayMs: Number(batchDelayMs), perEmailDelayMs: Number(perEmailDelayMs),
        attachmentsTotalMB: attachments.reduce((sum, a) => sum + a.size, 0) / 1024 / 1024,
      }).then((d) => setSuggestions(d.suggestions || [])).catch(() => {})
    }, 1200)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, kafkaDeps)
  useEffect(() => { refreshSuggestions() }, kafkaDeps)

  // Apply a suggestion (provider switch / throttle preset / saved profile).
  const applySuggestion = async (s: Suggestion) => {
    const a = s.apply || {}
    if (a.type === 'provider') {
      if (a.providerType) setProviderType(a.providerType)
      if (a.smtpHost) setSmtpHost(a.smtpHost)
      if (a.smtpPort) { setSmtpPort(a.smtpPort); setSmtpSecure(a.smtpSecure ?? a.smtpPort === '465') }
      toast.success('Provider preset applied')
    } else if (a.type === 'throttle') {
      if (a.batchSize) setBatchSize(a.batchSize)
      if (a.batchDelayMs) setBatchDelayMs(a.batchDelayMs)
      if (a.perEmailDelayMs) setPerEmailDelayMs(a.perEmailDelayMs)
      toast.success('Throttling preset applied')
    } else if (a.type === 'profile') {
      useProfile(a.profileId)
      toast.success(`Saved identity applied — ${a.smtpUser}`)
    }
    setSuggestions((prev) => prev.filter((x) => x.id !== s.id))
  }

  // Apply a saved sender: fills the form, selects the encrypted password, and
  // clears any half-typed password so the saved one is what gets used.
  const useProfile = (p: any) => {
    const profile = typeof p === 'string' ? profiles.find((x) => x.id === p) : p
    if (!profile) return
    setProviderType(profile.providerType)
    setFromName(profile.fromName)
    setFromEmail(profile.fromEmail)
    setSelectedProfileId(profile.id)
    setSmtpUser(profile.smtpUser)
    setSmtpPass('')
    setRememberPass(true)
    if (profile.smtpHost) setSmtpHost(profile.smtpHost)
    if (profile.smtpPort) { setSmtpPort(String(profile.smtpPort)); setSmtpSecure(profile.smtpSecure) }
    const ready = profile.hasPassword && profile.verifiedAt
    setTestResult(ready
      ? { ok: true, message: 'Authenticated sender ready — the remembered password will be used, no re-typing needed' }
      : profile.hasPassword
        ? { ok: false, message: 'This sender has a saved password but is not verified yet. Click Test connection before using it.' }
        : null)
    toast.success(`Using ${profile.fromEmail || profile.smtpUser}`)
  }

  const refreshProfiles = async () => {
    const d = await api.listProfiles().catch(() => ({ profiles: [] }))
    const list = d.profiles || []
    setProfiles(list)
    return list
  }

  const putProfile = (profile: any) => {
    if (!profile) return
    setProfiles((prev) => prev.map((p) => (p.id === profile.id ? { ...p, ...profile } : p)))
  }

  const markVerified = async (id: string) => {
    const d = await api.markProfileVerified(id)
    putProfile(d.profile)
    return d.profile
  }

  const removeProfile = async (id: string) => {
    try {
      await api.deleteProfile(id)
      const list = await refreshProfiles()
      if (selectedProfileId === id) {
        setSmtpPass('')
        // Prefer another authenticated sender so the campaign stays ready.
        const next = list.find((p: any) => p.isAuthenticated) || list.find((p: any) => p.isDefault) || list[0]
        if (next) useProfile(next)
        else {
          setSelectedProfileId(null)
          setTestResult(null)
        }
      }
      toast.success('Saved sender removed')
    } catch (e: any) {
      toast.error(e.message || 'Delete failed')
    }
  }

  const makeDefault = async (id: string) => {
    try {
      await api.updateProfile({ id, isDefault: true })
      await refreshProfiles()
      toast.success('Default sender updated — every new campaign will load it')
    } catch (e: any) {
      toast.error(e.message || 'Could not update the default sender')
    }
  }

  const forgetPassword = async (id: string) => {
    try {
      await api.updateProfile({ id, clearPassword: true })
      await refreshProfiles()
      if (selectedProfileId === id) {
        setSmtpPass('')
        setTestResult({ ok: false, message: 'Saved password revoked — enter a new app password to send with this sender' })
      }
      toast.success('Saved password revoked — the sender details are kept')
    } catch (e: any) {
      toast.error(e.message || 'Could not revoke the password')
    }
  }

  // Persist the current sender (encrypted server-side). Saving does not make
  // it the default and does not mark it authenticated — only a successful SMTP
  // check does that. First sender is promoted automatically by the server.
  const persistProfile = async (opts?: { silent?: boolean; force?: boolean; setDefault?: boolean }) => {
    if (!smtpUser.trim()) {
      if (!opts?.silent) toast.error('Enter the SMTP username before saving this sender')
      return null
    }
    if (!opts?.force && !rememberPass) return null

    const existing = selectedProfileId ? profiles.find((p) => p.id === selectedProfileId) : null
    const reusingPassword = existing && existing.smtpUser === smtpUser && existing.hasPassword
    if (!smtpPass && !reusingPassword) {
      if (!opts?.silent) toast.error('Enter the app password once so it can be saved')
      return null
    }

    setSavingSender(true)
    try {
      const d = await api.saveProfile({
        id: existing && existing.smtpUser === smtpUser ? existing.id : undefined,
        providerType,
        fromName,
        fromEmail,
        smtpHost,
        smtpPort: Number(smtpPort),
        smtpSecure,
        smtpUser,
        smtpPass: smtpPass || undefined,
        setDefault: opts?.setDefault === true,
      })
      setProfiles((prev) => {
        const others = prev
          .filter((p) => p.id !== d.profile.id)
          .map((p) => (d.profile.isDefault ? { ...p, isDefault: false } : p))
        return [d.profile, ...others]
      })
      setSelectedProfileId(d.profile.id)
      setRememberPass(true)
      if (!opts?.silent) toast.success('Sender saved — verify it to make it available to campaigns')
      return d.profile
    } catch (e: any) {
      if (!opts?.silent) toast.error(e.message || 'Could not save this sender')
      return null
    } finally {
      setSavingSender(false)
    }
  }

  // Clears only the sender form. Campaign content is untouched, and no saved
  // sender is selected until this new one is tested and saved.
  const startNewSender = () => {
    setSelectedProfileId(null)
    setFromName('')
    setFromEmail('')
    setProviderType('gmail')
    setSmtpHost('smtp.gmail.com')
    setSmtpPort('465')
    setSmtpSecure(true)
    setSmtpUser('')
    setSmtpPass('')
    setRememberPass(true)
    setTestResult(null)
    toast.message('New sender — enter the details, then click Test connection')
    requestAnimationFrame(() => smtpUserRef.current?.focus())
  }

  // Verifies a saved sender with its encrypted password, then records the
  // server-side result so it appears in the campaign chooser immediately.
  const verifySavedProfile = async (p: any) => {
    setAuthenticatingProfileId(p.id)
    setTestResult(null)
    try {
      const res = await api.testSmtp({ profileId: p.id })
      if (!res.ok) throw new Error(res.error || 'SMTP verification failed')
      const verified = await markVerified(p.id)
      useProfile({ ...p, ...verified })
      setTestResult({ ok: true, message: `${verified.fromEmail || verified.smtpUser} verified — ready for campaigns` })
      toast.success('Sender verified — it is now available for campaigns')
    } catch (e: any) {
      setTestResult({ ok: false, message: e.message || 'Verification failed' })
      toast.error(e.message || 'Could not verify this sender')
    } finally {
      setAuthenticatingProfileId(null)
    }
  }

  const submitRename = async () => {
    if (!renamingProfileId || !renameValue.trim()) return
    setRenaming(true)
    try {
      const d = await api.updateProfile({ id: renamingProfileId, name: renameValue.trim() })
      putProfile(d.profile)
      toast.success('Sender renamed')
      setRenamingProfileId(null)
    } catch (e: any) {
      toast.error(e.message || 'Could not rename this sender')
    } finally {
      setRenaming(false)
    }
  }

  // Auto-fill SMTP host/port hint when a preset provider is picked
  useEffect(() => {
    const p = PROVIDERS.find((x) => x.value === providerType)
    if (!p || providerType === 'smtp') return
    // Parse host + port out of the hint so the Review tab always shows real values
    const m = p.hint.match(/([\w.\-]+)\s·\s(\d+)/)
    if (m) {
      setSmtpHost(m[1])
      setSmtpPort(m[2])
      setSmtpSecure(m[2] === '465')
    }
  }, [providerType])

  const resetAll = () => {
    setSessionName('')
    setSessionColor('#3b82f6')
    setSessionCategory('General')
    setRecipients([])
    setCsvMeta(null)
    setRecipientMode('csv')
    setRecipientSource(null)
    setPasteText('')
    setSubject('')
    setBodyHtml('')
    setSignatureText('')
    setSignatureImage('')
    setAttachments([])
    // Sender settings are intentionally kept: a saved sender is configuration,
    // not campaign content, and should never need re-entering.
    setSuggestions([])
    setAutoRestoredAt(null)
    setPickerValue('')
    setTplImageData('')
    setTplImageLabel('')
    api.clearDraft().catch(() => {})
    setDirection(-1)
    setStep(0)
    toast.info('Wizard cleared')
  }

  // ── CSV handling ──
  const handleCsvFile = useCallback(async (file: File) => {
    if (!file) return
    const isCsv = /\.(csv|txt)$/i.test(file.name) || file.type.includes('csv') || file.type.includes('text')
    if (!isCsv) {
      toast.error('Please upload a .csv file')
      return
    }
    setParsing(true)
    try {
      const data = await api.parseCsv(file)
      if (data.recipients.length === 0) {
        toast.error('No valid emails found in the CSV — your existing list was kept')
        return
      }
      setCsvMeta(data)
      setRecipients(data.recipients)
      setRecipientSource('csv')
      setRecipientMode('csv')
      if (data.overflow > 0) {
        toast.error(
          `Imported the first ${data.recipients.length.toLocaleString()} valid recipients. ${data.overflow.toLocaleString()} more were left out because each campaign is limited to 1,000.`,
        )
      } else {
        toast.success(`Parsed ${data.recipients.length} valid recipient${data.recipients.length === 1 ? '' : 's'}`)
      }
      if (!sessionName) setSessionName(file.name.replace(/\.[^.]+$/, ''))
    } catch (e: any) {
      toast.error(e.message || 'Failed to parse CSV')
    } finally {
      setParsing(false)
    }
  }, [sessionName])

  // ── Signature image ──
  const onSigImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 2 * 1024 * 1024) {
      toast.error('Signature image must be under 2MB')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      setSignatureImage(reader.result as string)
      toast.success('Signature image added')
    }
    reader.readAsDataURL(file)
  }

  // ── HTML import: drop a file onto the Compose body field (or browse) ──
  const importHtmlFile = async (file?: File) => {
    if (!file) return
    if (!isHtmlImportFile(file)) {
      toast.error('Only .html or .htm files can be imported into the email body')
      return
    }
    if (file.size > MAX_HTML_IMPORT_BYTES) {
      toast.error('HTML file is too large — keep it under 2 MB')
      return
    }

    setHtmlDragOver(false)
    htmlDropDepth.current = 0
    setImportingHtml(true)
    try {
      const startedAt = performance.now()
      const html = (await file.text()).replace(/^\uFEFF/, '')
      if (!html.trim()) throw new Error('The HTML file is empty')
      // Keep the processing cover visible long enough to confirm the drop.
      const remaining = HTML_IMPORT_FEEDBACK_MS - (performance.now() - startedAt)
      if (remaining > 0) await new Promise<void>((resolve) => window.setTimeout(resolve, remaining))
      setBodyHtml(html)
      toast.success(`Imported HTML from ${file.name}`)
    } catch (e: any) {
      toast.error(`Could not read HTML file: ${e.message || 'Unknown error'}`)
    } finally {
      setImportingHtml(false)
    }
  }

  const dragHasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types || []).includes('Files')
  const onHtmlDragEnter = (e: React.DragEvent) => {
    if (!dragHasFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    htmlDropDepth.current += 1
    if (!importingHtml) setHtmlDragOver(true)
  }
  const onHtmlDragOver = (e: React.DragEvent) => {
    if (!dragHasFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = importingHtml ? 'none' : 'copy'
    if (!importingHtml) setHtmlDragOver(true)
  }
  const onHtmlDragLeave = (e: React.DragEvent) => {
    if (htmlDropDepth.current === 0) return
    e.preventDefault()
    e.stopPropagation()
    htmlDropDepth.current = Math.max(0, htmlDropDepth.current - 1)
    if (htmlDropDepth.current === 0) setHtmlDragOver(false)
  }
  const onHtmlDrop = (e: React.DragEvent) => {
    if (!dragHasFiles(e) && e.dataTransfer.files.length === 0) return
    e.preventDefault()
    e.stopPropagation()
    htmlDropDepth.current = 0
    setHtmlDragOver(false)
    if (importingHtml) return
    const dropped = Array.from(e.dataTransfer.files || [])
    if (dropped.length === 0) {
      toast.error('Drop an .html file onto the email body field')
      return
    }
    void importHtmlFile(dropped.find(isHtmlImportFile) || dropped[0])
  }

  // ── Attachments ──
  const uploadAttachment = async (file: File) => {
    setUploadingAtt(true)
    try {
      const data = await api.uploadAttachment(file)
      setAttachments((prev) => [...prev, data])
      toast.success(`✅ Attached: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`)
    } catch (e: any) {
      toast.error(`❌ Upload failed: ${e.message || 'Unknown error'}`)
    } finally {
      setUploadingAtt(false)
    }
  }
  const onAttDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setAttDragOver(false)
    const files = Array.from(e.dataTransfer.files || [])
    files.forEach(uploadAttachment)
  }
  const removeAttachment = async (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.stagingId !== id))
    api.deleteAttachment(id).catch(() => {})
    toast.info('Attachment removed')
  }

  // ── Variable insertion ──
  const insertVar = (varStr: string) => {
    const ta = document.getElementById('body-html') as HTMLTextAreaElement
    if (!ta) {
      setBodyHtml((p) => p + varStr)
      return
    }
    const start = ta.selectionStart ?? bodyHtml.length
    const end = ta.selectionEnd ?? bodyHtml.length
    const next = bodyHtml.slice(0, start) + varStr + bodyHtml.slice(end)
    setBodyHtml(next)
    setTimeout(() => {
      ta.focus()
      ta.selectionStart = ta.selectionEnd = start + varStr.length
    }, 0)
  }
  const wrapSelection = (before: string, after: string) => {
    const ta = document.getElementById('body-html') as HTMLTextAreaElement
    if (!ta) return
    const start = ta.selectionStart ?? 0
    const end = ta.selectionEnd ?? 0
    const sel = bodyHtml.slice(start, end) || 'text'
    const next = bodyHtml.slice(0, start) + before + sel + after + bodyHtml.slice(end)
    setBodyHtml(next)
    setTimeout(() => ta.focus(), 0)
  }
  const insertSubjectVar = (varStr: string) => setSubject((p) => p + varStr)

  // ── Save / load / delete signature + template (every button wired) ──
  const saveSignature = async () => {
    if (!sigName.trim()) return toast.error('Give your signature a name')
    try {
      if (signatureImage) {
        await api.saveSignature({ name: sigName, type: 'image', content: signatureImage })
      } else if (signatureText) {
        await api.saveSignature({ name: sigName, type: 'text', content: signatureText })
      } else {
        return toast.error('Nothing to save — add text or an image first')
      }
      const d = await api.listSignatures()
      setSignatures(d.signatures as Signature[])
      toast.success('Signature saved to library')
      setSaveSigOpen(false)
      setSigName('')
    } catch (e: any) {
      toast.error(e.message)
    }
  }
  const deleteSignature = async (id: string) => {
    try {
      await api.deleteSignature(id)
      setSignatures((prev) => prev.filter((s) => s.id !== id))
      toast.success('Signature deleted')
    } catch (e: any) {
      toast.error(e.message || 'Delete failed')
    }
  }
  const applyTemplate = (t: EmailTemplate, silent = false) => {
    // A full snapshot restores the complete form — recipients, sender,
    // throttles, category, step and the encrypted app password. Older
    // templates without a snapshot still restore subject/body/signature.
    if (t.snapshot) {
      try {
        const saved = JSON.parse(t.snapshot)
        // Staged uploads are claimed by a campaign when it is created, so old
        // staging IDs can never be attached to a new send. Re-upload if needed.
        saved.attachments = []
        applySnapshot(saved)
        setPickerValue(t.id)
        if (!silent) toast.success(`Loaded "${t.name}" — every field restored`)
        return
      } catch {
        // Fall through to the legacy content-only restore.
      }
    }
    setSubject(t.subject || '')
    setBodyHtml(t.body || '')
    setSignatureText(t.signatureText || '')
    setSignatureImage(t.signatureImage || '')
    setPickerValue(t.id)
    if (!silent) toast.success(`Loaded "${t.name}"`)
  }

  const onTplImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 2 * 1024 * 1024) {
      toast.error('Template image must be under 2MB')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      setTplImageData(reader.result as string)
      if (!tplImageLabel) setTplImageLabel(file.name.replace(/\.[^.]+$/, ''))
      toast.success('Template image added')
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  const saveTemplate = async () => {
    if (!subject.trim() && !bodyHtml.trim()) return toast.error('Write a subject or email body first')
    try {
      const name = tplName.trim() || subject.trim().slice(0, 60) || 'Untitled email'
      const d = await api.saveTemplate({
        name,
        category: tplCategory.trim() || sessionCategory || 'General',
        subject,
        body: bodyHtml,
        signatureText,
        signatureImage,
        snapshot: tplIncludeAll ? JSON.stringify(snapshot()) : null,
        imageData: tplImageData || null,
        imageLabel: tplImageLabel || null,
        fromName,
        fromEmail,
        providerType,
      })
      const list = await api.listTemplates()
      setTemplates(list.templates as EmailTemplate[])
      toast.success(`Saved "${d.template?.name || name}" — open it any time from the dropdown`)
      setSaveTplOpen(false)
      setTplName('')
      setTplImageData('')
      setTplImageLabel('')
    } catch (e: any) {
      toast.error(e.message)
    }
  }
  const deleteTemplate = async (id: string) => {
    try {
      await api.deleteTemplate(id)
      setTemplates((prev) => prev.filter((t) => t.id !== id))
      toast.success('Template deleted')
    } catch (e: any) {
      toast.error(e.message || 'Delete failed')
    }
  }

  // ── Test SMTP (wired to /api/smtp/test) ──
  const testSmtp = async () => {
    const selected = profiles.find((p) => p.id === selectedProfileId)
    const useSaved = !smtpPass && !!selected?.hasPassword && !!selectedProfileId
    if (!smtpUser || (!smtpPass && !useSaved)) return toast.error('Enter your email and app password first')
    setTesting(true)
    setTestResult(null)
    try {
      const res = await api.testSmtp(useSaved
        ? { profileId: selectedProfileId }
        : { providerType, smtpUser, smtpPass, smtpHost, smtpPort: Number(smtpPort), smtpSecure })
      if (!res.ok) {
        setTestResult({ ok: false, message: res.error || 'Failed' })
        toast.error('SMTP test failed — see message')
        return
      }

      if (useSaved && selectedProfileId) {
        const verified = await markVerified(selectedProfileId)
        setTestResult({ ok: true, message: `${verified.fromEmail || verified.smtpUser} verified — ready for campaigns` })
        toast.success('Saved sender verified and ready to use')
        return
      }

      setTestResult({ ok: true, message: res.message || 'SMTP connection verified!' })
      const saved = await persistProfile({ silent: true })
      if (saved?.id) {
        const verified = await markVerified(saved.id)
        // Use the verified saved password from here on. Leaving the typed
        // password in the form would re-save it at launch and clear the flag.
        setSmtpPass('')
        setTestResult({ ok: true, message: `${verified.fromEmail || verified.smtpUser} verified — available in the sender chooser` })
        toast.success('Sender verified and added to your authenticated senders')
      } else {
        toast.success('SMTP connection verified — save the sender to add it to your chooser')
      }
    } catch (e: any) {
      setTestResult({ ok: false, message: e.message })
      toast.error('SMTP test failed')
    } finally {
      setTesting(false)
    }
  }

  // ── Launch ──
  const launch = async () => {
    const missing: string[] = []
    if (recipients.length === 0) missing.push('recipients (CSV or paste)')
    if (!subject.trim()) missing.push('subject (Compose)')
    if (!bodyHtml.trim()) missing.push('email body (Compose)')
    if (!fromEmail.trim()) missing.push('from email (Sender & SMTP)')
    if (!smtpUser.trim() || (!smtpPass && !canSendWithoutTyping)) {
      missing.push(smtpPass ? 'SMTP login (Sender & SMTP)' : 'an authenticated sender (or type the app password)')
    }
    if (providerType === 'smtp' && (!smtpHost.trim() || !smtpPort.trim())) missing.push('custom SMTP host/port')
    if (missing.length > 0) {
      toast.error(`Missing: ${missing.join(', ')}`)
      return
    }
    setLaunching(true)
    try {
      const { session } = await api.createSession({
        name: sessionName || `Campaign ${new Date().toLocaleDateString()}`,
        color: sessionColor,
        category: sessionCategory,
        fromName: fromName || fromEmail.split('@')[0],
        fromEmail,
        providerType,
        smtpHost: smtpHost || null,
        smtpPort: smtpPort ? Number(smtpPort) : null,
        smtpSecure,
        subject,
        bodyHtml,
        signatureText: signatureText || null,
        signatureImage: signatureImage || null,
        batchSize: Number(batchSize),
        batchDelayMs: Number(batchDelayMs),
        perEmailDelayMs: Number(perEmailDelayMs),
        recipients,
        attachments: attachments.map((a) => ({ stagingId: a.stagingId })),
      })
      // Keep the auto-saved snapshot after launch. The campaign is durable,
      // but the same filled form is restored on the next visit so a repeat
      // send never means typing everything again — even if starting failed.
      // Staged attachments were claimed by this campaign, so drop those IDs
      // from the reusable snapshot to keep the next launch error-free.
      window.clearTimeout(draftTimer.current)
      api.saveDraft({ ...snapshot(), attachments: [] }).catch(() => {})
      api.saveSettings({ lastCampaign: { providerType, batchSize, batchDelayMs, perEmailDelayMs } }).catch(() => {})
      // A typed password is used for this campaign and, when remembered, saved
      // to the library. An authenticated chooser selection always wins when no
      // new password was typed.
      let startProfileId = canSendWithoutTyping ? selectedProfileId : null
      if (smtpPass && rememberPass) {
        const saved = await persistProfile({ silent: true })
        if (saved?.id) startProfileId = saved.id
      }
      toast.success('Campaign created. Queueing delivery…')
      try {
        if (startProfileId) {
          await api.startSessionWithProfile(session.id, startProfileId)
        } else if (smtpUser && smtpPass) {
          await api.startSession(session.id, smtpUser, smtpPass)
        } else {
          throw new Error('Choose an authenticated sender or enter the app password.')
        }
      } catch (startError: any) {
        // Do not strand the user on the wizard: the campaign is saved and the
        // session view can retry with "Restart with credentials".
        toast.error(startError.message || 'Campaign created, but the send engine could not start. Retry from the campaign view.')
      }
      onLaunched(session.id)
    } catch (e: any) {
      reportClientIssue('campaign_launch_failed', e?.message || 'Failed to launch campaign', e?.stack)
      toast.error(e.message || 'Failed to launch campaign')
    } finally {
      setLaunching(false)
    }
  }

  // Readiness checklist (powers Review tab + nav hints) — never blocks navigation
  const checks = [
    { label: 'Recipients added', done: recipients.length > 0, detail: recipients.length > 0 ? `${recipients.length} valid` : 'Go to Recipients', step: 0 },
    { label: 'Subject line', done: subject.trim() !== '', detail: subject || 'Go to Compose', step: 1 },
    { label: 'Email body', done: bodyHtml.trim() !== '', detail: bodyHtml ? `${bodyHtml.length} chars` : 'Go to Compose', step: 1 },
    { label: 'Sender identity', done: fromEmail.trim() !== '', detail: fromEmail || 'Go to Sender & SMTP', step: 3 },
    { label: 'SMTP login', done: smtpUser.trim() !== '' && (smtpPass !== '' || canSendWithoutTyping), detail: canSendWithoutTyping && smtpPass === '' ? `Authenticated sender: ${selectedProfile?.fromEmail || selectedProfile?.smtpUser}` : smtpUser || 'Go to Sender & SMTP', step: 3 },
    { label: 'Attachments (optional)', done: true, detail: attachments.length > 0 ? `${attachments.length} file(s)` : 'None — optional', step: 2 },
  ]
  const missingCount = checks.filter((c) => !c.done).length

  // Per-step validity — green means "filled in correctly", never "visited".
  // Previewing a step never marks it complete.
  const stepValid = [
    recipients.length > 0,
    subject.trim() !== '' && bodyHtml.trim() !== '',
    attachments.length > 0, // attachments optional — check only when files uploaded
    fromEmail.trim() !== '' && smtpUser.trim() !== '' && (smtpPass !== '' || canSendWithoutTyping) &&
      (providerType !== 'smtp' || (smtpHost.trim() !== '' && smtpPort.trim() !== '')),
    checks.every((c) => c.done || c.label === 'Attachments (optional)'),
  ]
  const stepHint: string[] = [
    stepValid[0] ? 'Complete' : 'Needs recipients (CSV or paste)',
    stepValid[1] ? 'Complete' : 'Needs subject + body',
    'Optional',
    stepValid[3] ? 'Complete' : 'Needs sender + SMTP login',
    stepValid[4] ? 'Ready to launch' : `${missingCount} item${missingCount === 1 ? '' : 's'} missing`,
  ]

  // Slide direction for the lightweight tab transition
  const [direction, setDirection] = useState(1)
  const goStep = (i: number) => {
    setDirection(i >= step ? 1 : -1)
    setStep(i)
  }

  const samplePreview = (() => {
    const r = recipients[0] || { email: '', name: '' }
    const displayName = r.name || (r.email ? r.email.split('@')[0] : 'your recipient')
    let html = bodyHtml || '<p style="color:#94a3b8">Your email content will appear here. Go to <b>Compose</b> to write it and see the live preview.</p>'
    html = html
      .replace(/\{\{name\}\}/g, displayName)
      .replace(/\{\{first_name\}\}/g, displayName.split(' ')[0])
      .replace(/\{\{email\}\}/g, r.email)
    let sig = ''
    if (signatureText) sig += `<div style="margin-top:24px;font-size:14px;color:#475569;white-space:pre-wrap;border-top:1px solid #e2e8f0;padding-top:12px">${signatureText.replace(/</g, '&lt;')}</div>`
    if (signatureImage) sig += `<div style="margin-top:12px"><img src="${signatureImage}" style="max-height:90px;max-width:320px"/></div>`
    return { subject: (subject || '(no subject yet)').replace(/\{\{name\}\}/g, displayName), body: html + sig, recipient: r }
  })()

  const activeProvider = PROVIDERS.find((p) => p.value === providerType)!
  // Custom SMTP still often uses a Gmail login, so offer the Gmail deep link
  // there too instead of leaving the field without a shortcut.
  const passwordPage = activeProvider.helpUrl
    ? { url: activeProvider.helpUrl, label: `Open ${activeProvider.label} app password page ↗` }
    : /@gmail\.com$/i.test(smtpUser.trim())
      ? { url: PROVIDERS[0].helpUrl || '', label: 'Open Gmail app password page ↗' }
      : null

  // Blocking gate: no edits (paste, upload, template pick) are possible until
  // all saved state has arrived, so nothing can be silently overwritten.
  if (!hydrationReady) {
    return (
      <div className="max-w-5xl mx-auto">
        <Card>
          <CardContent className="p-12 flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin text-brand" />
            Loading your saved setup…
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="max-w-5xl mx-auto">
      {/* Saved setups — one picker available on EVERY step, grouped by category. */}
      <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2.5 flex items-center gap-3 flex-wrap text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-blue-900 shrink-0">
          <History className="h-4 w-4" /> Saved setups
        </span>
        <Select
          value={pickerValue || undefined}
          onValueChange={(v) => {
            const t = templates.find((x) => x.id === v)
            if (t) applyTemplate(t)
          }}
        >
          <SelectTrigger className="h-8 w-64 bg-background text-xs" aria-label="Load a saved template">
            <SelectValue placeholder="Choose a saved template…" />
          </SelectTrigger>
          <SelectContent>
            {templates.length === 0 ? (
              <SelectItem value="_none" disabled>No saved templates yet</SelectItem>
            ) : (
              Object.entries(
                templates.reduce<Record<string, EmailTemplate[]>>((groups, t) => {
                  const key = t.category || 'General'
                  ;(groups[key] = groups[key] || []).push(t)
                  return groups
                }, {}),
              ).map(([category, items]) => (
                <SelectGroup key={category}>
                  <SelectLabel className="text-[10px] uppercase tracking-wide">{category}</SelectLabel>
                  {items.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      <span className="flex items-center gap-2">
                        {t.imageData ? (
                          <img src={t.imageData} alt="" className="h-4 w-4 rounded object-cover shrink-0" />
                        ) : (
                          <FileText className="h-3.5 w-3.5 text-brand shrink-0" />
                        )}
                        <span className="truncate">{t.name}</span>
                        {t.imageLabel && <span className="text-[10px] text-muted-foreground truncate">· {t.imageLabel}</span>}
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))
            )}
          </SelectContent>
        </Select>
        <span className="text-[11px] text-blue-900/70 flex-1 min-w-[180px]">
          Restores every field — recipients, content, sender, throttles and password.
        </span>
        <Button
          variant="outline"
          size="sm"
          className="h-8 text-xs bg-background"
          onClick={() => { setTplName(subject.trim().slice(0, 60)); setTplCategory(sessionCategory); setSaveTplOpen(true) }}
        >
          <Save className="h-3.5 w-3.5" /> Save current setup
        </Button>
      </div>

      {/* Auto-restore notice: the user never has to press "Resume" again. */}
      {autoRestoredAt && (
        <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 flex items-start gap-2 text-xs text-emerald-900">
          <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
          <div className="flex-1 min-w-0">
            <span className="font-semibold">Your saved setup was restored automatically.</span>{' '}
            Everything from {new Date(autoRestoredAt).toLocaleString()} is back — keep going or hit send again.
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setAutoRestoredAt(null)}>Dismiss</Button>
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={resetAll}>Start fresh</Button>
          </div>
        </div>
      )}

      {/* Preview-mode banner: every step inspectable without uploading first */}
      <div className="mb-4 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2.5 flex items-start gap-2 text-xs text-sky-900">
        <Eye className="h-4 w-4 mt-0.5 shrink-0" />
        <div className="flex-1">
          <span className="font-semibold">Preview mode — nothing is locked.</span>{' '}
          Click any step above to inspect every field, button and requirement before adding recipients.
          {missingCount > 0 ? (
            <span> {missingCount} item{missingCount === 1 ? '' : 's'} still needed before launch (see Review).</span>
          ) : (
            <span className="font-medium"> All required fields are filled — ready to launch.</span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={resetAll}>
            <RotateCcw className="h-3.5 w-3.5" /> Reset
          </Button>
        </div>
      </div>

      {/* Stepper — slider tabs: click any step to preview. Green check = filled in, not visited. */}
      <div className="mb-2">
        <div className="flex items-stretch justify-between gap-1" role="tablist" aria-label="Campaign steps">
          {STEPS.map((s, i) => {
            const Icon = s.icon
            const valid = stepValid[i]
            const active = i === step
            return (
              <div key={s.title} className="flex items-stretch flex-1 last:flex-none min-w-0">
                <button
                  role="tab"
                  aria-selected={active}
                  onClick={() => goStep(i)}
                  title={`${s.title} — ${stepHint[i]}. Click to preview.`}
                  className="relative flex flex-1 flex-col items-center gap-1.5 px-1 pt-1 pb-2.5 group cursor-pointer min-w-0"
                >
                  <div
                    className={`h-9 w-9 rounded-full flex items-center justify-center border-2 transition-all duration-200 group-hover:scale-105 ${
                      valid ? 'bg-emerald-600 border-emerald-600 text-white' :
                      active ? 'bg-brand border-brand text-white ring-2 ring-blue-200 scale-105' :
                      'bg-background border-border text-muted-foreground group-hover:border-brand/60'
                    }`}
                  >
                    {valid ? <CheckCircle2 className="h-5 w-5" /> : active ? <Icon className="h-4 w-4" /> : <span className="text-xs font-bold tabular-nums">{i + 1}</span>}
                  </div>
                  <span className={`text-[11px] font-medium hidden sm:block truncate ${active ? 'text-foreground' : 'text-muted-foreground'}`}>{s.title}</span>
                  <span className="text-[10px] text-muted-foreground hidden md:block -mt-1 truncate">{s.hint}</span>
                  {/* sliding active-tab indicator */}
                  <span
                    aria-hidden
                    className={`absolute bottom-0 left-2 right-2 h-0.5 rounded-full bg-brand origin-center transition-transform duration-200 ease-out ${active ? 'scale-x-100' : 'scale-x-0'}`}
                  />
                </button>
                {i < STEPS.length - 1 && (
                  <div className="flex items-center px-0.5 pb-6" aria-hidden>
                    <div className={`h-0.5 w-4 sm:w-8 rounded transition-colors duration-200 ${stepValid[i] ? 'bg-emerald-500' : 'bg-border'}`} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
        <p className="text-center text-[11px] text-muted-foreground mt-1">
          <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-emerald-600" /> green check = step complete</span>
          <span className="mx-1.5">·</span> click any step to preview it
        </p>
      </div>

      <div key={step} className={direction >= 0 ? 'mp-step-enter-right' : 'mp-step-enter-left'}>
      <Card>
        <CardContent className="p-6">
          {/* STEP 1: RECIPIENTS — CSV, bulk paste, or one-by-one */}
          {step === 0 && (
            <div className="space-y-5">
              <RecipientPicker
                recipients={recipients}
                csvMeta={csvMeta}
                parsing={parsing}
                mode={recipientMode}
                source={recipientSource}
                pasteText={pasteText}
                onRecipientsChange={setRecipients}
                onCsvMetaChange={setCsvMeta}
                onCsvFile={handleCsvFile}
                onModeChange={setRecipientMode}
                onSourceChange={setRecipientSource}
                onPasteTextChange={setPasteText}
              />

              <div className="pt-4 border-t space-y-4">
                <div>
                  <Label htmlFor="session-name">Campaign name (optional)</Label>
                  <Input id="session-name" value={sessionName} onChange={(e) => setSessionName(e.target.value)} placeholder="e.g. November Newsletter" className="mt-1" />
                  <p className="text-xs text-muted-foreground mt-1">Shown in history. If blank, the date is used.</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <Label>Campaign category</Label>
                    <select
                      value={sessionCategory}
                      onChange={(e) => setSessionCategory(e.target.value)}
                      className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                    >
                      <option value="General">General</option>
                      <option value="Newsletter">Newsletter</option>
                      <option value="Promotion">Promotion</option>
                      <option value="Announcement">Announcement</option>
                      <option value="Follow-up">Follow-up</option>
                      <option value="Event">Event</option>
                      <option value="Other">Other</option>
                    </select>
                    <p className="text-xs text-muted-foreground mt-1">Categorize this campaign for easy filtering.</p>
                  </div>
                  <div>
                    <Label className="block">Campaign color (for identification)</Label>
                    <div className="flex items-center gap-2 mt-3 flex-wrap">
                      {['#3b82f6', '#8b5cf6', '#ec4899', '#ef4444', '#f59e0b', '#10b981', '#06b6d4', '#6366f1'].map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setSessionColor(c)}
                          className={`h-7 w-7 rounded-full border-2 transition-all ${sessionColor === c ? 'border-foreground scale-110' : 'border-transparent hover:scale-105'}`}
                          style={{ backgroundColor: c }}
                          title={c}
                        />
                      ))}
                      <div className="relative h-8 w-8 rounded-full overflow-hidden border border-border cursor-pointer" style={{ background: 'linear-gradient(135deg, #7c3aed, #ec4899)', filter: 'blur(1px)' }}>
                        <ColorPicker className="absolute inset-0 m-auto h-4 w-4 text-white pointer-events-none z-10" />
                        <input
                          type="color"
                          value={sessionColor}
                          onChange={(e) => setSessionColor(e.target.value)}
                          className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
                          title="Custom color"
                        />
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground mt-3">Pick a color to identify this campaign in your history.</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: COMPOSE */}
          {step === 1 && (
            <div className="space-y-5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-lg font-semibold flex items-center gap-2">
                    <DuoTile icon={PenLine} size="sm" /> Compose your email
                    <Badge variant="secondary" className="text-[10px]">Required</Badge>
                  </h2>
                  <p className="text-sm text-muted-foreground mt-1">Write your message. Use variables to personalize per recipient. Everything previews live on the right.</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => { setTplName(subject.trim().slice(0, 60)); setTplCategory(sessionCategory); setSaveTplOpen(true) }}>
                    <Save className="h-3.5 w-3.5" /> Save current email
                  </Button>
                </div>
              </div>

              <div className="rounded-xl border bg-muted/20 p-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-xs font-medium flex items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5 text-brand" /> Saved emails
                    <Badge variant="outline" className="text-[10px] tabular-nums">{templates.length}</Badge>
                  </p>
                  <p className="text-[11px] text-muted-foreground">Stored in your database — reusable in every campaign.</p>
                </div>
                {templates.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground mt-2">
                    Nothing saved yet. Write the email, then press <b className="text-foreground">Save current setup</b> — subject, body, signature, sender, recipients and settings are kept together.
                  </p>
                ) : (
                  <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-52 overflow-y-auto scroll-thin">
                    {templates.map((t) => (
                      <div key={t.id} className="flex items-stretch rounded-lg border bg-card overflow-hidden">
                        <button
                          onClick={() => applyTemplate(t)}
                          className="min-w-0 flex-1 text-left px-2 py-2 flex items-center gap-2 hover:bg-muted/50 transition-colors"
                          title={`Load "${t.name}" with all saved fields`}
                        >
                          {t.imageData ? (
                            <img src={t.imageData} alt={t.imageLabel || t.name} className="h-10 w-10 rounded object-cover border shrink-0" />
                          ) : (
                            <span className="h-10 w-10 rounded bg-muted flex items-center justify-center shrink-0"><FileText className="h-4 w-4 text-brand" /></span>
                          )}
                          <span className="min-w-0">
                            <span className="block text-xs font-medium truncate">{t.name}</span>
                            <span className="block text-[11px] text-muted-foreground truncate">{t.subject || 'No subject'}</span>
                            <span className="block text-[10px] text-brand truncate">
                              {t.category || 'General'}{t.imageLabel ? ` · ${t.imageLabel}` : ''}{t.snapshot ? ' · full setup' : ''}
                            </span>
                          </span>
                        </button>
                        <button
                          className="w-8 shrink-0 flex items-center justify-center text-muted-foreground hover:bg-rose-100 hover:text-rose-600 dark:hover:bg-rose-500/15 transition-colors"
                          title={`Delete saved email "${t.name}"`}
                          aria-label={`Delete saved email ${t.name}`}
                          onClick={() => deleteTemplate(t.id)}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <Label htmlFor="subject">Subject line <span className="text-rose-500">*</span></Label>
                <Input id="subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Hi {{name}}, here's your update" className="mt-1" />
                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                  <span className="text-xs text-muted-foreground">Insert into subject:</span>
                  {['{{name}}', '{{first_name}}', '{{email}}'].map((v) => (
                    <Button key={v} variant="outline" size="sm" className="h-6 text-[11px] font-mono" onClick={() => insertSubjectVar(v)}>{v}</Button>
                  ))}
                </div>
              </div>

              <div className="grid lg:grid-cols-2 gap-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <Label htmlFor="body-html">Email body (HTML) <span className="text-rose-500">*</span></Label>
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="sm" className="h-7 text-xs" title="Bold selection" onClick={() => wrapSelection('<b>', '</b>')}><Bold className="h-3.5 w-3.5" /></Button>
                      <Button variant="ghost" size="sm" className="h-7 text-xs" title="Italic selection" onClick={() => wrapSelection('<i>', '</i>')}><Italic className="h-3.5 w-3.5" /></Button>
                      <Button variant="ghost" size="sm" className="h-7 text-xs" title="Link selection" onClick={() => wrapSelection('<a href="https://">', '</a>')}><Link2 className="h-3.5 w-3.5" /></Button>
                    </div>
                  </div>
                  <div
                    className="relative mt-1"
                    onDragEnter={onHtmlDragEnter}
                    onDragOver={onHtmlDragOver}
                    onDragLeave={onHtmlDragLeave}
                    onDrop={onHtmlDrop}
                    aria-busy={importingHtml}
                  >
                    <input
                      ref={htmlInputRef}
                      type="file"
                      accept=".html,.htm,text/html"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.currentTarget.value = ''
                        void importHtmlFile(file)
                      }}
                    />
                    <Textarea
                      id="body-html"
                      value={bodyHtml}
                      onChange={(e) => setBodyHtml(e.target.value)}
                      placeholder="<p>Hello {{name}},</p><p>Here is your personalized message…</p>"
                      readOnly={importingHtml}
                      className={`font-mono text-xs min-h-[260px] transition-colors ${htmlDragOver ? 'border-brand ring-2 ring-brand/20' : ''}`}
                    />
                    {(htmlDragOver || importingHtml) && (
                      <div
                        className={`pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed text-center backdrop-blur-sm transition-colors ${
                          importingHtml
                            ? 'border-brand bg-blue-50/95 dark:bg-blue-950/90'
                            : 'border-brand bg-background/90 dark:bg-blue-950/80'
                        }`}
                      >
                        {importingHtml ? (
                          <Loader2 className="h-7 w-7 text-brand animate-spin" />
                        ) : (
                          <FileText className="h-7 w-7 text-brand" />
                        )}
                        <p className="text-sm font-semibold text-blue-900 dark:text-blue-50">
                          {importingHtml ? 'Processing HTML file…' : 'Drop your HTML file here'}
                        </p>
                        <p className="text-xs text-blue-800/70 dark:text-blue-200/70">
                          {importingHtml ? 'Reading the file and updating your email body' : 'Release to replace the current body HTML'}
                        </p>
                      </div>
                    )}
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2 flex-wrap rounded-md border border-dashed border-blue-200 bg-blue-50/40 px-2.5 py-2 dark:border-blue-900 dark:bg-blue-950/20">
                    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <UploadCloud className="h-3.5 w-3.5 text-brand shrink-0" />
                      Drop an <b className="text-foreground">.html</b> file onto the editor to fill the body, or browse for one.
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={importingHtml}
                      onClick={() => htmlInputRef.current?.click()}
                    >
                      Browse HTML
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-2">
                    <span className="text-xs text-muted-foreground">Insert:</span>
                    {['{{name}}', '{{first_name}}', '{{email}}'].map((v) => (
                      <Button key={v} variant="outline" size="sm" className="h-7 text-xs font-mono" onClick={() => insertVar(v)}>{v}</Button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground mt-2">{bodyHtml.length} characters · variables render per recipient</p>
                </div>
                <div>
                  <Label>Live preview <span className="text-xs text-muted-foreground font-normal">· {samplePreview.recipient.email ? `as ${samplePreview.recipient.email}` : 'add a recipient to personalize'}</span></Label>
                  <div className="mt-1 border rounded-lg overflow-hidden bg-card">
                    <div className="px-3 py-2 border-b bg-muted/40 text-xs">
                      <div className="font-medium truncate">Subject: {samplePreview.subject || <span className="text-muted-foreground italic">(no subject)</span>}</div>
                    </div>
                    <div className="p-3 text-sm max-h-[300px] overflow-y-auto scroll-thin" dangerouslySetInnerHTML={{ __html: samplePreview.body }} />
                  </div>
                </div>
              </div>

              {/* Signature */}
              <Separator />
              <div>
                <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
                  <Label className="flex items-center gap-2"><PenLine className="h-4 w-4" /> Signature <Badge variant="outline" className="text-[10px] font-normal">Optional</Badge></Label>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Select onValueChange={(v) => {
                      const s = signatures.find((x) => x.id === v)
                      if (!s) return
                      if (s.type === 'text') { setSignatureText(s.content); setSignatureImage('') }
                      else { setSignatureImage(s.content); setSignatureText('') }
                      toast.success(`Loaded signature "${s.name}"`)
                    }}>
                      <SelectTrigger className="h-8 w-44 text-xs"><SelectValue placeholder="Load signature" /></SelectTrigger>
                      <SelectContent>
                        {signatures.length === 0 ? <SelectItem value="_none" disabled>No saved signatures</SelectItem> :
                          signatures.map((s) => <SelectItem key={s.id} value={s.id}>{s.name} ({s.type})</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setSaveSigOpen(true)}><Save className="h-3.5 w-3.5" /> Save signature</Button>
                  </div>
                </div>
                {signatures.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 items-center text-xs mb-3">
                    <span className="text-muted-foreground">Saved:</span>
                    {signatures.map((s) => (
                      <span key={s.id} className="inline-flex items-center gap-1 border rounded-full pl-2.5 pr-1 py-0.5 bg-muted/40">
                        {s.name} ({s.type})
                        <button
                          className="h-5 w-5 rounded-full hover:bg-rose-100 hover:text-rose-600 flex items-center justify-center"
                          title={`Delete signature "${s.name}"`}
                          onClick={() => deleteSignature(s.id)}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="sig-text" className="text-xs">Text signature</Label>
                    <Textarea id="sig-text" value={signatureText} onChange={(e) => setSignatureText(e.target.value)} placeholder={"Your name\nYour role or company\nContact details (optional)"} className="mt-1 text-xs min-h-[90px]" />
                    {signatureText && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs text-rose-600 mt-1" onClick={() => { setSignatureText(''); toast.info('Text signature cleared') }}>
                        <Trash2 className="h-3.5 w-3.5" /> Clear text
                      </Button>
                    )}
                  </div>
                  <div>
                    <Label className="text-xs">Image signature (handwritten)</Label>
                    <div className="mt-1 border rounded-lg p-3 flex items-center gap-3">
                      {signatureImage ? (
                        <img src={signatureImage} alt="signature" className="max-h-16 max-w-[160px] object-contain" />
                      ) : (
                        <div className="h-16 w-full flex items-center justify-center text-xs text-muted-foreground border border-dashed rounded">No image</div>
                      )}
                      <div className="flex flex-col gap-1">
                        <label className="cursor-pointer">
                          <span className="inline-flex items-center justify-center gap-1.5 text-xs h-8 px-3 rounded-md border bg-background hover:bg-accent"><ImageIcon className="h-3.5 w-3.5" /> Upload</span>
                          <input type="file" accept="image/*" className="hidden" onChange={onSigImage} />
                        </label>
                        {signatureImage && <Button variant="ghost" size="sm" className="h-7 text-xs text-rose-600" onClick={() => { setSignatureImage(''); toast.info('Signature image removed') }}>Remove</Button>}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: ATTACHMENTS */}
          {step === 2 && (
            <div className="space-y-5">
              <div className="flex items-start justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-lg font-semibold flex items-center gap-2">
                    <DuoTile icon={Paperclip} size="sm" /> Attachments
                    <Badge variant="outline" className="text-[10px] font-normal">Optional</Badge>
                  </h2>
                  <p className="text-sm text-muted-foreground mt-1">Add up to 10 files, 4 MiB each and 18 MiB total. Drag &amp; drop or browse.</p>
                </div>
              </div>
              <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground space-y-1">
                <p className="font-medium text-foreground flex items-center gap-1.5"><Info className="h-3.5 w-3.5" /> What this step requires</p>
                <ul className="list-disc pl-5 space-y-0.5">
                  <li>Nothing is required — campaigns send fine with zero attachments.</li>
                  <li>Uploads stay available for 24 hours while you finish the campaign.</li>
                  <li>Use the <b>Remove</b> (×) button on any row to detach before launch.</li>
                </ul>
              </div>
              <div
                onDragOver={(e) => { e.preventDefault(); setAttDragOver(true) }}
                onDragLeave={() => setAttDragOver(false)}
                onDrop={onAttDrop}
                onClick={() => attInputRef.current?.click()}
                className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all ${
                  attDragOver ? 'border-brand bg-blue-50/50' : 'border-border hover:border-brand/60 hover:bg-muted/40'
                }`}
              >
                <input ref={attInputRef} type="file" multiple className="hidden" onChange={(e) => { Array.from(e.target.files || []).forEach(uploadAttachment); e.currentTarget.value = '' }} />
                <div className="flex flex-col items-center gap-2">
                  {uploadingAtt ? <Loader2 className="h-7 w-7 text-brand animate-spin" /> : <UploadCloud className="h-7 w-7 text-brand" />}
                  <p className="font-medium text-sm">{uploadingAtt ? 'Uploading…' : 'Drop files here or click to browse'}</p>
                  <p className="text-xs text-muted-foreground">Documents, images, PDFs…</p>
                </div>
              </div>
              {attachments.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">{attachments.length} file(s) staged — each will attach to every email</p>
                  {attachments.map((a) => (
                    <div key={a.stagingId} className="flex items-center gap-3 border rounded-lg p-3 bg-emerald-50/50 border-emerald-200">
                      <div className="h-9 w-9 rounded bg-emerald-100 flex items-center justify-center"><CheckCircle2 className="h-4 w-4 text-emerald-600" /></div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{a.filename}</p>
                        <p className="text-xs text-muted-foreground">{formatBytes(a.size)} · {a.mimetype || 'file'}</p>
                      </div>
                      <Button variant="ghost" size="sm" className="h-8 text-rose-600" title={`Remove ${a.filename}`} onClick={() => removeAttachment(a.stagingId)}><X className="h-4 w-4" /></Button>
                    </div>
                  ))}
                </div>
              )}
              {attachments.length === 0 && (
                <p className="text-xs text-muted-foreground text-center">No attachments — this step is optional. You can skip it.</p>
              )}
            </div>
          )}

          {/* STEP 4: SENDER & SMTP */}
          {step === 3 && (
            <div className="space-y-5">
              <div className="flex items-start justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-lg font-semibold flex items-center gap-2">
                    <DuoTile icon={ShieldCheck} size="sm" /> Sender &amp; SMTP configuration
                    <Badge variant="secondary" className="text-[10px]">Required</Badge>
                  </h2>
                  <p className="text-sm text-muted-foreground mt-1">
                    Add a sender once, verify its SMTP login, then choose an authenticated sender for every campaign. Passwords stay encrypted in your database.
                  </p>
                </div>
              </div>

              <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground space-y-1">
                <p className="font-medium text-foreground flex items-center gap-1.5"><Info className="h-3.5 w-3.5" /> What this step requires</p>
                <ul className="list-disc pl-5 space-y-0.5">
                  <li><b>Add new sender</b> — clears only the sender form so you can enter another identity.</li>
                  <li><b>From name + From email</b> — what recipients see in their inbox.</li>
                  <li><b>Provider</b> — pick by logo below; host/port auto-fill (Custom SMTP needs host + port).</li>
                  <li><b>SMTP username + app password</b> — never your normal login; use the app password page link beside the field.</li>
                  <li><b>Test connection</b> — verifies and adds the sender to your authenticated chooser.</li>
                  <li><b>Choose sender</b> — pick from all verified senders before you launch. Throttling is optional but recommended.</li>
                </ul>
              </div>

              {/* Sender library — add, verify, rename, select, delete */}
              <div className="rounded-xl border bg-card p-4">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <p className="text-sm font-medium flex items-center gap-2 flex-wrap">
                      <History className="h-4 w-4 text-brand" /> Sender library
                      <Badge variant="outline" className="text-[10px] border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 tabular-nums">
                        {authenticatedProfiles.length} ready
                      </Badge>
                      <Badge variant="outline" className="text-[10px] tabular-nums">{profiles.length} saved</Badge>
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Add as many senders as you like. Only verified senders appear in the campaign chooser.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={() => persistProfile({ force: true })}
                      disabled={savingSender || !smtpUser}
                      title="Save the current form without verifying it"
                    >
                      {savingSender ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save current sender
                    </Button>
                    <Button size="sm" className="h-8 text-xs" onClick={startNewSender}>
                      <UserPlus className="h-3.5 w-3.5" /> Add new sender
                    </Button>
                  </div>
                </div>

                <div className="mt-3 rounded-lg border bg-background p-3">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                      <p className="text-sm font-medium">Sender for this campaign</p>
                      <p className="text-xs text-muted-foreground">Choose from your authenticated senders.</p>
                    </div>
                    <Select
                      value={selectedProfileId || undefined}
                      onValueChange={(id) => {
                        const p = profiles.find((x) => x.id === id)
                        if (p) useProfile(p)
                      }}
                    >
                      <SelectTrigger className="h-8 w-64 text-xs" aria-label="Choose an authenticated sender">
                        <SelectValue placeholder="Choose an authenticated sender" />
                      </SelectTrigger>
                      <SelectContent>
                        {authenticatedProfiles.length === 0 ? (
                          <SelectItem value="_none" disabled>No authenticated senders yet</SelectItem>
                        ) : (
                          authenticatedProfiles.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {p.name || p.fromName || p.fromEmail} — {p.fromEmail || p.smtpUser}
                            </SelectItem>
                          ))
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                  {selectedProfileId && !canSendWithoutTyping && (
                    <p className="mt-2 text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      This sender is not authenticated yet. Verify it below or type its app password to launch.
                    </p>
                  )}
                </div>

                {profiles.length === 0 ? (
                  <div className="mt-3 rounded-lg border border-dashed px-3 py-4 text-xs text-muted-foreground">
                    No senders yet. Click <b>Add new sender</b>, enter the details, then press <b>Test connection</b>. Verified senders stay available after logout, refresh and redeploy.
                  </div>
                ) : (
                  <div className="mt-3 space-y-2">
                    {[...profiles]
                      .sort((a, b) => Number(b.isAuthenticated) - Number(a.isAuthenticated))
                      .map((p) => {
                        const inUse = selectedProfileId === p.id
                        const ready = Boolean(p.hasPassword && p.verifiedAt)
                        const provider = PROVIDERS.find((x) => x.value === p.providerType) || activeProvider
                        return (
                          <div
                            key={p.id}
                            className={`rounded-lg border p-3 flex items-center gap-3 flex-wrap transition-colors ${
                              inUse ? 'border-brand/60 bg-blue-50/50 dark:bg-blue-500/10' : 'bg-background'
                            }`}
                          >
                            <ProviderLogo provider={provider} size={22} />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium flex items-center gap-2 flex-wrap">
                                <span className="truncate">{p.name || p.fromName || p.smtpUser}</span>
                                {p.isDefault && <Badge variant="outline" className="text-[10px] border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300">Default</Badge>}
                                {inUse && <Badge variant="outline" className="text-[10px] border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">In use</Badge>}
                                {ready ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-normal text-emerald-600 dark:text-emerald-400">
                                    <CheckCircle2 className="h-3 w-3" /> Verified
                                  </span>
                                ) : p.hasPassword ? (
                                  <span className="text-[11px] font-normal text-amber-600 dark:text-amber-400">Needs verification</span>
                                ) : (
                                  <span className="text-[11px] font-normal text-amber-600 dark:text-amber-400">No password</span>
                                )}
                              </p>
                              <p className="text-xs text-muted-foreground truncate">
                                {p.fromEmail || p.smtpUser} · {provider.label}
                                {p.smtpHost ? ` · ${p.smtpHost}` : ''}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {ready ? (
                                <Button
                                  size="sm"
                                  variant={inUse ? 'secondary' : 'outline'}
                                  className="h-7 text-xs"
                                  onClick={() => useProfile(p)}
                                  disabled={inUse}
                                  title="Use this authenticated sender for the campaign"
                                >
                                  {inUse ? 'In use' : 'Use'}
                                </Button>
                              ) : p.hasPassword ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs"
                                  onClick={() => verifySavedProfile(p)}
                                  disabled={authenticatingProfileId === p.id}
                                  title="Verify the saved password with SMTP, then use this sender"
                                >
                                  {authenticatingProfileId === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                                  Verify &amp; use
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs"
                                  onClick={() => useProfile(p)}
                                  disabled={inUse}
                                  title="Load this sender, then add its app password"
                                >
                                  {inUse ? 'In use' : 'Use'}
                                </Button>
                              )}
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7 text-muted-foreground"
                                aria-label={`Rename ${p.name || p.fromEmail || p.smtpUser}`}
                                title="Rename sender"
                                onClick={() => { setRenamingProfileId(p.id); setRenameValue(p.name || p.fromName || '') }}
                              >
                                <PenLine className="h-3.5 w-3.5" />
                              </Button>
                              {ready && !p.isDefault && (
                                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => makeDefault(p.id)}>
                                  Make default
                                </Button>
                              )}
                              {p.hasPassword && (
                                <AlertDialog>
                                  <AlertDialogTrigger asChild>
                                    <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground">
                                      Revoke password
                                    </Button>
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>Revoke the saved password?</AlertDialogTitle>
                                      <AlertDialogDescription>
                                        The sender details stay saved, but the encrypted app password is deleted. You will need to type it again and verify the sender before sending.
                                      </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                      <AlertDialogCancel>Keep password</AlertDialogCancel>
                                      <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" onClick={() => forgetPassword(p.id)}>
                                        Revoke password
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>
                              )}
                              <AlertDialog>
                                <AlertDialogTrigger asChild>
                                  <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive" aria-label={`Remove saved sender ${p.fromEmail || p.smtpUser}`}>
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                </AlertDialogTrigger>
                                <AlertDialogContent>
                                  <AlertDialogHeader>
                                    <AlertDialogTitle>Remove this saved sender?</AlertDialogTitle>
                                    <AlertDialogDescription>
                                      This deletes {p.fromEmail || p.smtpUser} and its encrypted password from your database. You can add it again later.
                                    </AlertDialogDescription>
                                  </AlertDialogHeader>
                                  <AlertDialogFooter>
                                    <AlertDialogCancel>Keep sender</AlertDialogCancel>
                                    <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" onClick={() => removeProfile(p.id)}>
                                      Remove sender
                                    </AlertDialogAction>
                                  </AlertDialogFooter>
                                </AlertDialogContent>
                              </AlertDialog>
                            </div>
                          </div>
                        )
                      })}
                  </div>
                )}

                <Dialog open={!!renamingProfileId} onOpenChange={(open) => { if (!open) setRenamingProfileId(null) }}>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Rename sender</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-2">
                      <Label htmlFor="sender-rename">Name</Label>
                      <Input
                        id="sender-rename"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        placeholder="e.g. Work Gmail"
                        onKeyDown={(e) => { if (e.key === 'Enter') submitRename() }}
                      />
                      <p className="text-xs text-muted-foreground">Only the label changes — the SMTP login and verification are kept.</p>
                    </div>
                    <DialogFooter>
                      <Button variant="outline" onClick={() => setRenamingProfileId(null)}>Cancel</Button>
                      <Button onClick={submitRename} disabled={renaming || !renameValue.trim()}>
                        {renaming ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save name
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="from-name">From name <span className="text-rose-500">*</span></Label>
                  <Input id="from-name" value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="Your name or brand" className="mt-1" />
                  <p className="text-xs text-muted-foreground mt-1">Display name in the inbox.</p>
                </div>
                <div>
                  <Label htmlFor="from-email">From email <span className="text-rose-500">*</span></Label>
                  <Input id="from-email" type="email" value={fromEmail} onChange={(e) => setFromEmail(e.target.value)} placeholder="Your sending address" className="mt-1" />
                  <p className="text-xs text-muted-foreground mt-1">Must match your SMTP account.</p>
                </div>
              </div>

              <div>
                <Label>Provider <span className="text-rose-500">*</span> <span className="text-xs text-muted-foreground font-normal">· logos load from a public logo API</span></Label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-1">
                  {PROVIDERS.map((p) => (
                    <button
                      key={p.value}
                      onClick={() => { setProviderType(p.value); setTestResult(null) }}
                      title={`${p.label} — ${p.hint}`}
                      className={`text-left p-3 rounded-lg border-2 transition-all flex items-start gap-2.5 ${
                        providerType === p.value ? 'border-brand bg-blue-50/50 ring-1 ring-brand/30' : 'border-border hover:border-brand/40'
                      }`}
                    >
                      <ProviderLogo provider={p} size={26} />
                      <span className="min-w-0">
                        <span className="text-sm font-medium flex items-center gap-1.5">
                          {p.label}
                          {providerType === p.value && <CheckCircle2 className="h-3.5 w-3.5 text-brand" />}
                        </span>
                        <span className="text-[10px] text-muted-foreground mt-0.5 leading-tight block">{p.hint}</span>
                      </span>
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1.5">
                  <ProviderLogo provider={activeProvider} size={16} />
                  Selected: <b>{activeProvider.label}</b> — {activeProvider.hint}
                </p>
              </div>

              {providerType === 'smtp' && (
                <div className="grid sm:grid-cols-3 gap-3 p-3 border rounded-lg bg-muted/30">
                  <div>
                    <Label htmlFor="smtp-host" className="text-xs">SMTP host <span className="text-rose-500">*</span></Label>
                    <Input id="smtp-host" value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="Your provider's SMTP host" className="mt-1" />
                  </div>
                  <div>
                    <Label htmlFor="smtp-port" className="text-xs">Port <span className="text-rose-500">*</span></Label>
                    <Input id="smtp-port" value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} placeholder="587" className="mt-1" />
                  </div>
                  <div className="flex items-end">
                    <label className="flex items-center gap-2 text-sm cursor-pointer h-10">
                      <input type="checkbox" checked={smtpSecure} onChange={(e) => setSmtpSecure(e.target.checked)} className="h-4 w-4 rounded" />
                      Use SSL/TLS (port 465)
                    </label>
                  </div>
                </div>
              )}
              {providerType !== 'smtp' && (
                <div className="text-xs text-muted-foreground border rounded-lg px-3 py-2 bg-muted/30">
                  Using preset <b>{activeProvider.label}</b>: host <code className="bg-muted px-1 rounded">{smtpHost || '—'}</code> port <code className="bg-muted px-1 rounded">{smtpPort}</code> {smtpSecure ? '(SSL)' : '(STARTTLS)'}. Pick <b>Custom SMTP</b> to edit these.
                </div>
              )}

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="smtp-user">Email / SMTP username <span className="text-rose-500">*</span></Label>
                  <Input ref={smtpUserRef} id="smtp-user" value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} placeholder="Your SMTP username" className="mt-1" autoComplete="username" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <Label htmlFor="smtp-pass">App password <span className="text-rose-500">*</span></Label>
                    {passwordPage && (
                      <a
                        href={passwordPage.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] font-medium text-brand underline underline-offset-2"
                        title={`${passwordPage.label} (opens in a new tab)`}
                      >
                        {passwordPage.label}
                      </a>
                    )}
                  </div>
                  <Input id="smtp-pass" type="password" value={smtpPass} onChange={(e) => setSmtpPass(e.target.value)} placeholder={canSendWithoutTyping ? 'Saved — leave empty to send with it' : 'Paste your app password'} className="mt-1" autoComplete="current-password" />
                </div>
              </div>

              <label className="flex items-start gap-2 text-xs text-muted-foreground cursor-pointer select-none" title="Encrypted (AES-256-GCM) before it is stored in your database">
                <input type="checkbox" checked={rememberPass} onChange={(e) => setRememberPass(e.target.checked)} className="h-4 w-4 mt-0.5 rounded cursor-pointer" />
                <span>
                  <b className="text-foreground">Save this sender automatically</b> — the password is encrypted in your sender library and stays available on every visit. If this is unchecked, the campaign still stores an encrypted temporary copy in Neon for up to seven days so background delivery and retries can finish.
                  {canSendWithoutTyping ? (
                    <span className="block mt-0.5 text-emerald-600 font-medium">✓ {selectedProfile?.name || selectedProfile?.fromEmail || smtpUser} is authenticated — you can launch without typing a password.</span>
                  ) : selectedProfile?.hasPassword ? (
                    <span className="block mt-0.5 text-amber-600 font-medium">A password is saved, but this sender still needs a successful Test connection.</span>
                  ) : null}
                </span>
              </label>

              <div className="flex items-center gap-3 flex-wrap">
                <Button
                  variant="outline"
                  onClick={testSmtp}
                  disabled={testing || !smtpUser || (!smtpPass && !selectedProfile?.hasPassword)}
                  title="Verify the SMTP login and add the sender to your authenticated chooser"
                >
                  {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />} Test connection
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => persistProfile({ force: true })}
                  disabled={savingSender || !smtpUser}
                  title="Save this sender and password to your database"
                >
                  {savingSender ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save sender
                </Button>
                {testResult && (
                  <span className={`inline-flex items-center gap-1.5 text-sm ${testResult.ok ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {testResult.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
                    {testResult.message}
                  </span>
                )}
              </div>

              <Separator />
              <div>
                <div className="flex items-center gap-2 mb-2 flex-wrap">
                  <Settings2 className="h-4 w-4 text-muted-foreground" />
                  <h3 className="text-sm font-medium">Throttling &amp; batching</h3>
                  <Badge variant="outline" className="text-[10px] font-normal">Optional</Badge>
                  <div className="ml-auto flex gap-1.5">
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => { setBatchSize('5'); setBatchDelayMs('5000'); setPerEmailDelayMs('1000'); toast.success('Safe preset applied') }}>Safe</Button>
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => { setBatchSize('10'); setBatchDelayMs('2000'); setPerEmailDelayMs('500'); toast.success('Balanced preset applied') }}>Balanced</Button>
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => { setBatchSize('25'); setBatchDelayMs('1000'); setPerEmailDelayMs('200'); toast.success('Fast preset applied') }}>Fast</Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground mb-3">Control the send rate to avoid provider limits. Gmail allows ~500/day; keep batches small with pauses.</p>
                <div className="grid sm:grid-cols-3 gap-3">
                  <div>
                    <Label htmlFor="batch-size" className="text-xs">Batch size</Label>
                    <Input id="batch-size" type="number" min={1} max={100} value={batchSize} onChange={(e) => setBatchSize(e.target.value)} className="mt-1" />
                  </div>
                  <div>
                    <Label htmlFor="batch-delay" className="text-xs">Pause between batches (ms)</Label>
                    <Input id="batch-delay" type="number" min={0} value={batchDelayMs} onChange={(e) => setBatchDelayMs(e.target.value)} className="mt-1" />
                  </div>
                  <div>
                    <Label htmlFor="per-email" className="text-xs">Delay per email (ms)</Label>
                    <Input id="per-email" type="number" min={0} value={perEmailDelayMs} onChange={(e) => setPerEmailDelayMs(e.target.value)} className="mt-1" />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 5: REVIEW & LAUNCH */}
          {step === 4 && (
            <div className="space-y-5">
              <div className="flex items-start justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-lg font-semibold flex items-center gap-2"><DuoTile icon={Send} size="sm" /> Review &amp; launch</h2>
                  <p className="text-sm text-muted-foreground mt-1">Confirm everything looks right, then launch. You&apos;ll see live logs and per-recipient status immediately.</p>
                </div>
                {missingCount === 0 ? (
                  <Badge className="bg-emerald-600 text-white">Ready to launch</Badge>
                ) : (
                  <Badge variant="secondary">{missingCount} item{missingCount === 1 ? '' : 's'} missing</Badge>
                )}
              </div>

              {/* Smart suggestions — local engine, uses your data + provider limits */}
              {suggestions.length > 0 && suggestionsOpen && (
                <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3">
                  <div className="flex items-center gap-2 mb-2">
                    <DuoTile icon={Sparkles} size="sm" />
                    <h3 className="text-sm font-semibold">Smart suggestions</h3>
                    <Badge variant="outline" className="text-[10px] font-normal">runs on your machine</Badge>
                    <button className="ml-auto text-muted-foreground hover:text-foreground cursor-pointer" onClick={() => setSuggestionsOpen(false)} title="Hide suggestions" aria-label="Hide suggestions">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="space-y-2">
                    {suggestions.map((s) => (
                      <div key={s.id} className="flex items-start gap-3 rounded-lg border border-blue-100 bg-card p-2.5">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium">{s.title}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">{s.detail}</p>
                        </div>
                        {s.apply && (
                          <Button size="sm" variant="outline" className="h-7 text-xs shrink-0 bg-card" onClick={() => applySuggestion(s)}>Apply</Button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Sender choice is still editable at launch time */}
              <div className="rounded-xl border bg-card p-4">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <p className="text-sm font-medium flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-brand" /> Sender for this campaign</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {canSendWithoutTyping
                        ? `Using ${selectedProfile?.name || selectedProfile?.fromEmail || selectedProfile?.smtpUser} with its verified saved password.`
                        : smtpPass
                          ? `Using ${smtpUser || 'the typed SMTP login'} for this send.`
                          : 'Choose an authenticated sender or go back to Sender & SMTP.'}
                    </p>
                  </div>
                  <Select
                    value={selectedProfileId || undefined}
                    onValueChange={(id) => {
                      const p = profiles.find((x) => x.id === id)
                      if (p) useProfile(p)
                    }}
                  >
                    <SelectTrigger className="h-8 w-64 text-xs" aria-label="Choose an authenticated sender">
                      <SelectValue placeholder="Choose an authenticated sender" />
                    </SelectTrigger>
                    <SelectContent>
                      {authenticatedProfiles.length === 0 ? (
                        <SelectItem value="_none" disabled>No authenticated senders yet</SelectItem>
                      ) : (
                        authenticatedProfiles.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name || p.fromName || p.fromEmail} — {p.fromEmail || p.smtpUser}
                          </SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Readiness checklist — each row jumps to its step */}
              <div className="space-y-2">
                {checks.map((c) => (
                  <button
                    key={c.label}
                    onClick={() => goStep(c.step)}
                    title={`Go to step ${c.step + 1}`}
                    className={`w-full flex items-center gap-3 border rounded-lg p-3 text-left transition-colors hover:border-brand/50 ${
                      c.done ? 'border-emerald-200 bg-emerald-50/40' : 'border-amber-200 bg-amber-50/40'
                    }`}
                  >
                    {c.done ? <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" /> : <CircleAlert className="h-4 w-4 text-amber-600 shrink-0" />}
                    <span className="flex-1 min-w-0">
                      <span className="text-sm font-medium block">{c.label}</span>
                      <span className="text-xs text-muted-foreground truncate block">{c.detail}</span>
                    </span>
                    <span className="text-xs text-brand underline shrink-0">Review →</span>
                  </button>
                ))}
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <ReviewItem icon={FileSpreadsheet} label="Recipients" value={`${recipients.length} valid`} />
                <ReviewItem icon={Mail} label="Sender" value={fromEmail ? `${fromName || fromEmail.split('@')[0]} <${fromEmail}>` : '— (add in Sender & SMTP)'} />
                <div className="flex items-center gap-3 border rounded-lg p-3">
                  <div className="h-8 w-8 rounded bg-muted flex items-center justify-center shrink-0">
                    <ProviderLogo provider={activeProvider} size={20} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Provider</p>
                    <p className="text-sm font-medium truncate">{activeProvider.label} · {smtpHost}:{smtpPort}</p>
                  </div>
                </div>
                <ReviewItem icon={User} label="SMTP user" value={smtpUser || '—'} />
                <ReviewItem icon={PenLine} label="Subject" value={subject || '—'} />
                <ReviewItem icon={Paperclip} label="Attachments" value={`${attachments.length} file(s)`} />
                <ReviewItem icon={Settings2} label="Throttle" value={`${batchSize}/batch · ${batchDelayMs}ms pause · ${perEmailDelayMs}ms/email`} />
                <ReviewItem icon={PenLine} label="Signature" value={signatureText ? 'Text' : signatureImage ? 'Image' : 'None'} />
              </div>
              <div className="border rounded-lg overflow-hidden">
                <div className="bg-muted/60 px-3 py-2 text-xs font-medium flex items-center justify-between gap-3">
                  <span>Email preview</span>
                  <span className="font-normal text-muted-foreground truncate">Subject: {subject || '(no subject)'}</span>
                </div>
                <div className="p-3 text-sm max-h-52 overflow-y-auto scroll-thin bg-card" dangerouslySetInnerHTML={{ __html: samplePreview.body }} />
              </div>
              {attachments.length > 0 && (
                <div className="text-xs text-muted-foreground border rounded-lg p-3">
                  <span className="font-medium">Staged attachments:</span> {attachments.map((a) => a.filename).join(', ')}
                </div>
              )}
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 flex items-start gap-2 text-xs text-amber-800">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>MailPulse verifies your SMTP login before queueing the campaign. Vercel Queues sends recipients in resumable batches, and Neon stores the campaign, progress, attachments, and encrypted temporary SMTP credentials. Check your provider’s sending limits and email only recipients you are allowed to contact.</span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      </div>

      {/* Nav buttons — never locked: you can always move between steps */}
      <div className="flex items-center justify-between mt-4 flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => { resetAll(); onCancel() }}>Cancel</Button>
          <Button variant="ghost" size="sm" className="text-xs" onClick={resetAll}>
            <RotateCcw className="h-3.5 w-3.5" /> Start over
          </Button>
        </div>
        <div className="flex items-center gap-2">
          {step > 0 && (
            <Button variant="outline" onClick={() => goStep(step - 1)}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
          )}
          {step < STEPS.length - 1 ? (
            <Button onClick={() => goStep(step + 1)} className="bg-brand text-white hover:bg-blue-700">
              Next: {STEPS[step + 1].title} <ArrowRight className="h-4 w-4" />
            </Button>
          ) : (
            <Button onClick={launch} disabled={launching} className="bg-brand text-white hover:bg-blue-700">
              {launching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {launching ? 'Launching…' : `Create & Send to ${recipients.length || '—'}`}
            </Button>
          )}
        </div>
      </div>
      <p className="text-center text-xs text-muted-foreground mt-2">
        Free navigation is on — use Back / Next or click any step. Launch validates {checks.filter((c) => !c.done && c.label !== 'Attachments (optional)').length === 0 ? 'successfully ✓' : 'and will list exactly what is missing'}.
      </p>

      {/* Save signature dialog */}
      <Dialog open={saveSigOpen} onOpenChange={setSaveSigOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save signature to library</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-muted-foreground">Save your current {signatureImage ? 'image' : 'text'} signature so you can reuse it in future campaigns.</p>
            <Input value={sigName} onChange={(e) => setSigName(e.target.value)} placeholder="Signature name (e.g. Work signature)" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveSigOpen(false)}>Cancel</Button>
            <Button onClick={saveSignature} className="bg-brand text-white hover:bg-blue-700">Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Save template dialog — stores a full, reusable form snapshot */}
      <Dialog open={saveTplOpen} onOpenChange={setSaveTplOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Save this setup for reuse</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-muted-foreground">
              Saved in your database. Pick it from the dropdown on any step and every field comes back —
              recipients, subject, HTML, signature, sender, throttles and the password (encrypted at rest).
            </p>
            <p className="text-xs text-muted-foreground">Subject: <b className="text-foreground">{subject || '(none)'}</b></p>
            <div>
              <Label htmlFor="tpl-name">Template name</Label>
              <Input
                id="tpl-name"
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
                placeholder="Name this template (defaults to the subject)"
                className="mt-1"
                onKeyDown={(e) => { if (e.key === 'Enter') saveTemplate() }}
              />
            </div>
            <div>
              <Label htmlFor="tpl-category">Category</Label>
              <Input
                id="tpl-category"
                list="tpl-category-suggestions"
                value={tplCategory}
                onChange={(e) => setTplCategory(e.target.value)}
                placeholder="Type a name for this group, e.g. Newsletter"
                className="mt-1"
              />
              <datalist id="tpl-category-suggestions">
                {Array.from(new Set([
                  'General', 'Newsletter', 'Promotion', 'Announcement', 'Follow-up', 'Event',
                  ...templates.map((t) => t.category).filter(Boolean) as string[],
                ])).map((c) => <option key={c} value={c} />)}
              </datalist>
              <p className="text-[11px] text-muted-foreground mt-1">
                Use any name you like — saved setups with the same category appear together in every campaign.
              </p>
            </div>
            <div className="rounded-lg border p-3">
              <Label className="text-xs">Identifying image (optional)</Label>
              <div className="mt-2 flex items-center gap-3 flex-wrap">
                {tplImageData ? (
                  <img src={tplImageData} alt={tplImageLabel || 'Template'} className="h-14 w-14 rounded object-cover border" />
                ) : (
                  <span className="h-14 w-14 rounded bg-muted flex items-center justify-center"><ImageIcon className="h-5 w-5 text-muted-foreground" /></span>
                )}
                <input ref={tplImageInputRef} type="file" accept="image/*" className="hidden" onChange={onTplImage} />
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => tplImageInputRef.current?.click()}>
                    <ImageIcon className="h-3.5 w-3.5" /> {tplImageData ? 'Change image' : 'Upload image'}
                  </Button>
                  {tplImageData && (
                    <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setTplImageData(''); setTplImageLabel('') }}>
                      <X className="h-3.5 w-3.5" /> Remove
                    </Button>
                  )}
                </div>
              </div>
              <div className="mt-3">
                <Label htmlFor="tpl-image-label" className="text-xs">Image label</Label>
                <Input
                  id="tpl-image-label"
                  value={tplImageLabel}
                  onChange={(e) => setTplImageLabel(e.target.value)}
                  placeholder="e.g. Blue newsletter header"
                  className="mt-1 h-8 text-xs"
                />
              </div>
            </div>
            <label className="flex items-start gap-2 text-xs text-muted-foreground cursor-pointer select-none">
              <input type="checkbox" checked={tplIncludeAll} onChange={(e) => setTplIncludeAll(e.target.checked)} className="h-4 w-4 mt-0.5 rounded cursor-pointer" />
              <span>
                <b className="text-foreground">Save the complete form</b> — including recipients, sender, app password and throttles, so selecting this template is a one-click resume.
              </span>
            </label>
            <p className="text-[11px] text-muted-foreground">Saving under an existing name updates that template instead of duplicating it.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveTplOpen(false)}>Cancel</Button>
            <Button onClick={saveTemplate} className="bg-brand text-white hover:bg-blue-700">Save template</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ReviewItem({ icon: Icon, label, value }: { icon: any; label: string; value: string }) {
  return (
    <div className="flex items-center gap-3 border rounded-lg p-3">
      <div className="h-8 w-8 rounded bg-muted flex items-center justify-center shrink-0"><Icon className="h-4 w-4 text-muted-foreground" /></div>
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-sm font-medium truncate">{value}</p>
      </div>
    </div>
  )
}
