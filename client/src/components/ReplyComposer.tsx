import { zodResolver } from '@hookform/resolvers/zod'
import { useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import { AIBadge } from '@/components/AIBits.tsx'
import { aiErrorMessage, type AIReply, type AIText, type KbSource } from '@/lib/ai.ts'
import { ApiError, apiGet, apiSend, useApi } from '@/lib/api.ts'

const MAX_LENGTH = 20_000

type Draft = { id: number; body: string; version: number; status: 'DRAFT' | 'APPROVED' }
type Preview = { to: string; toName: string | null; subject: string; body: string }

const schema = z.object({
  body: z.string().refine((v) => v.trim().length > 0, 'יש לכתוב תשובה לפני השמירה.').max(MAX_LENGTH, `התשובה ארוכה מדי (עד ${MAX_LENGTH.toLocaleString('he-IL')} תווים).`),
})
type Values = z.infer<typeof schema>

/** Hebrew text for a failed draft request (codes from server/src/routes/drafts.ts). */
function draftError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'STALE_VERSION':
        return 'מישהו אחר שמר את הטיוטה בינתיים. הטקסט שלך נשאר בעורך; שמירה נוספת תחליף את הגרסה ששמר.'
      case 'DRAFT_CHANGED':
        return 'הטיוטה השתנתה אחרי התצוגה המקדימה, ולכן לא נשלחה. בדקו את הנוסח והציגו תצוגה מקדימה שוב.'
      case 'ALREADY_APPROVED':
      case 'DRAFT_APPROVED':
        return 'הטיוטה הזו כבר אושרה (אולי בחלון אחר). התשובה מופיעה בשיחה.'
      case 'TICKET_CLOSED':
        return 'הפנייה נסגרה, ולכן אי אפשר להשיב עליה.'
      case 'ACTION_ID_REUSED':
        return 'בקשת האישור התנגשה בבקשה קודמת. לחצו שוב על "אישור ושליחה".'
      case 'INVALID_INPUT':
        return 'התשובה לא תקינה. בדקו שהיא לא ריקה ולא ארוכה מדי.'
      case 'NOT_FOUND':
        return 'הטיוטה או הפנייה לא נמצאו. רעננו את הדף.'
    }
    if (error.status === 401) return 'פג תוקף ההתחברות. התחברו מחדש; הטקסט נשאר בעורך.'
    if (error.status === 403) return 'אין הרשאה לפעולה הזו.'
    if (error.status >= 500) return 'שגיאה בשרת. הטקסט נשאר בעורך; נסו שוב בעוד רגע.'
  }
  return 'אין חיבור לשרת. הטקסט נשאר בעורך; נסו שוב.'
}

/** An error we got a definite answer for (the server refused); anything else may have gone through. */
const isDefinite = (error: unknown) => error instanceof ApiError && error.status < 500

/**
 * Reply editor for a ticket: write and save a draft, edit it, preview it (recipient and
 * subject come from the server), and approve it into the outbox.
 */
export default function ReplyComposer({ ticketId, closed, onSent }: { ticketId: number; closed: boolean; onSent: () => Promise<void> }) {
  const drafts = useApi<{ drafts: Draft[] }>(`/api/tickets/${ticketId}/drafts`)
  // Lives here, not in the form: the form is replaced after an approval.
  const [approvedNotice, setApprovedNotice] = useState<string | null>(null)

  if (closed) {
    return (
      <section aria-labelledby="reply-heading" className="mt-8">
        <h2 id="reply-heading" className="text-lg font-semibold">
          תשובה לפונה
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">הפנייה סגורה, ולכן אי אפשר להשיב עליה.</p>
      </section>
    )
  }

  return (
    <section aria-labelledby="reply-heading" className="mt-8">
      <h2 id="reply-heading" className="text-lg font-semibold">
        תשובה לפונה
      </h2>
      {approvedNotice && (
        <p role="status" className="mt-2 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
          {approvedNotice}
        </p>
      )}
      {drafts.state.kind === 'loading' && <p className="mt-2 text-sm text-muted-foreground">טוען טיוטה…</p>}
      {drafts.state.kind === 'error' && (
        <div role="alert" className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {draftError(drafts.state.error)}{' '}
          <Button type="button" variant="outline" size="sm" onClick={drafts.reload}>
            נסו שוב
          </Button>
        </div>
      )}
      {drafts.state.kind === 'ready' &&
        (() => {
          // The newest draft that hasn't been approved yet (approved ones are in the thread).
          const current = drafts.state.data.drafts.find((d) => d.status === 'DRAFT') ?? null
          return (
            <DraftForm
              key={current?.id ?? 'new'}
              ticketId={ticketId}
              initial={current}
              onApproved={() => setApprovedNotice('התשובה אושרה ונכנסה לתור השליחה. הסטטוס שלה מופיע בשיחה למעלה.')}
              onEdit={() => setApprovedNotice(null)}
              refreshDrafts={async () => {
                drafts.setData(await apiGet<{ drafts: Draft[] }>(`/api/tickets/${ticketId}/drafts`))
              }}
              onSent={onSent}
            />
          )
        })()}
    </section>
  )
}

function DraftForm({
  ticketId,
  initial,
  refreshDrafts,
  onSent,
  onApproved,
  onEdit,
}: {
  ticketId: number
  initial: Draft | null
  refreshDrafts: () => Promise<void>
  onSent: () => Promise<void>
  onApproved: () => void
  onEdit: () => void
}) {
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { body: initial?.body ?? '' } })
  const [saved, setSaved] = useState<Draft | null>(initial)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState<null | 'save' | 'preview' | 'approve'>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // One action id per approval. Kept only while that approval's outcome is unclear
  // (network or server error), so retrying it can't send twice. A ref, not state: two clicks
  // in the same tick must see the same value.
  const pending = useRef<{ actionId: string; draftId: number; body: string } | null>(null)
  // Set synchronously, so a double click can't start a second request before React re-renders
  // and disables the buttons.
  const inFlight = useRef(false)
  const begin = () => {
    if (inFlight.current) return false
    inFlight.current = true
    return true
  }
  /** The draft is approved (here or elsewhere): start a new, empty one. */
  const startOver = () => {
    pending.current = null
    setSaved(null)
    setPreview(null)
    form.reset({ body: '' })
  }

  const text = useWatch({ control: form.control, name: 'body' }) ?? ''
  // AI help: a suggested or polished text, shown until the agent uses or dismisses it.
  const [aiText, setAiText] = useState<(AIText & { action: 'suggest' | 'polish'; reply?: Pick<AIReply, 'kind' | 'sources'> }) | null>(null)
  const [aiBusy, setAiBusy] = useState<null | 'suggest' | 'polish'>(null)
  const [aiError, setAiError] = useState<string | null>(null)

  async function askAI(kind: 'suggest' | 'polish') {
    setAiBusy(kind)
    setAiError(null)
    try {
      if (kind === 'suggest') {
        const r = await apiSend<AIReply>('POST', `/api/tickets/${ticketId}/ai/suggest-reply`, {})
        setAiText({ body: r.body, provider: r.provider, mock: r.mock, action: 'suggest', reply: { kind: r.kind, sources: r.sources } })
      } else {
        const r = await apiSend<AIText>('POST', `/api/tickets/${ticketId}/ai/polish`, { draft: text })
        setAiText({ ...r, action: 'polish' })
      }
    } catch (e) {
      setAiError(aiErrorMessage(e)) // the editor and its text are untouched
    } finally {
      setAiBusy(null)
    }
  }

  /** Puts the AI text in the editor as an unsaved change: the agent still saves, previews and approves. */
  function applyAIText() {
    if (!aiText) return
    form.setValue('body', aiText.body, { shouldDirty: true, shouldValidate: true })
    setPreview(null)
    setAiText(null)
  }
  const dirty = text !== (saved?.body ?? '')
  const canPreview = saved !== null && !dirty && busy === null
  const canApprove = preview !== null && saved !== null && !dirty && preview.body === saved.body && busy === null

  async function save(values: Values) {
    if (!begin()) return
    setBusy('save')
    setError(null)
    setNotice(null)
    try {
      const { draft } = saved
        ? await apiSend<{ draft: Draft }>('PATCH', `/api/tickets/${ticketId}/drafts/${saved.id}`, { body: values.body, version: saved.version })
        : await apiSend<{ draft: Draft }>('POST', `/api/tickets/${ticketId}/drafts`, { body: values.body })
      setSaved(draft)
      setPreview(null)
      setNotice('הטיוטה נשמרה.')
    } catch (e) {
      setError(draftError(e))
      if (e instanceof ApiError && e.code === 'STALE_VERSION' && saved) {
        // Take the latest version so the next save is deliberate; the editor keeps the user's text.
        const latest = await apiGet<{ drafts: Draft[] }>(`/api/tickets/${ticketId}/drafts`).catch(() => null)
        const fresh = latest?.drafts.find((d) => d.id === saved.id)
        if (fresh) setSaved(fresh)
      }
      if (e instanceof ApiError && e.code === 'DRAFT_APPROVED') {
        startOver()
        await refreshDrafts()
      }
      if (e instanceof ApiError && (e.code === 'DRAFT_APPROVED' || e.code === 'TICKET_CLOSED')) await onSent()
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  async function showPreview() {
    if (!saved || !begin()) return
    setBusy('preview')
    setError(null)
    setNotice(null)
    try {
      const res = await apiGet<{ preview: Preview }>(`/api/tickets/${ticketId}/drafts/${saved.id}/preview`)
      setPreview(res.preview)
    } catch (e) {
      setError(draftError(e))
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  async function approve() {
    if (!saved || !preview || !begin()) return
    const p = pending.current
    const actionId = p && p.draftId === saved.id && p.body === preview.body ? p.actionId : crypto.randomUUID()
    pending.current = { actionId, draftId: saved.id, body: preview.body }
    setBusy('approve')
    setError(null)
    setNotice(null)
    try {
      await apiSend('POST', `/api/tickets/${ticketId}/drafts/${saved.id}/approve`, { actionId, body: preview.body })
      // Approved: reset this form explicitly (a draft created on this page keeps the same form,
      // so a remount can't be relied on), then reload drafts and the ticket (reply shows as queued).
      startOver()
      onApproved()
      await refreshDrafts()
      await onSent()
    } catch (e) {
      if (isDefinite(e)) pending.current = null // refused: a new approval gets a new id
      setError(
        isDefinite(e)
          ? draftError(e)
          : 'לא התקבלה תשובה מהשרת, ולא ידוע אם האישור נקלט. הטיוטה נשמרה. לחצו שוב על "אישור ושליחה": הבקשה תישלח עם אותו מזהה, כך שהתשובה לא תישלח פעמיים.',
      )
      if (e instanceof ApiError && e.code === 'DRAFT_CHANGED') {
        setPreview(null)
        await refreshDrafts()
      }
      if (e instanceof ApiError && e.code === 'ALREADY_APPROVED') startOver() // the error stays on screen
      if (e instanceof ApiError && (e.code === 'ALREADY_APPROVED' || e.code === 'TICKET_CLOSED')) {
        await refreshDrafts()
        await onSent()
      }
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  return (
    <form onSubmit={(e) => void form.handleSubmit(save)(e)} noValidate className="mt-3 space-y-3" aria-label="עורך תשובה">
      <div>
        <label htmlFor="reply-body" className="sr-only">
          תוכן התשובה
        </label>
        <textarea
          id="reply-body"
          dir="auto"
          rows={6}
          {...form.register('body', { onChange: onEdit })}
          aria-invalid={form.formState.errors.body ? true : undefined}
          placeholder="כתבו כאן תשובה לפונה…"
          className="w-full rounded-lg border border-input bg-white px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive"
        />
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>
            {saved ? (dirty ? 'יש שינויים שלא נשמרו' : 'הטיוטה שמורה') : 'טיוטה חדשה (לא שמורה)'}
          </span>
          <span className="tabular-nums">
            {text.length.toLocaleString('he-IL')} / {MAX_LENGTH.toLocaleString('he-IL')}
          </span>
        </div>
        {form.formState.errors.body && <FieldError errors={[form.formState.errors.body]} />}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="outline" disabled={busy !== null || (saved !== null && !dirty)}>
          {busy === 'save' ? 'שומר…' : saved ? 'שמירת שינויים' : 'שמירת טיוטה'}
        </Button>
        <Button type="button" variant="outline" disabled={!canPreview} onClick={showPreview}>
          {busy === 'preview' ? 'טוען…' : 'תצוגה מקדימה'}
        </Button>
      </div>
      {saved && dirty && <p className="text-xs text-muted-foreground">שמרו את השינויים כדי לראות תצוגה מקדימה ולאשר.</p>}

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-violet-200 p-2">
        <span className="text-xs text-muted-foreground">עוזר אוטומטי:</span>
        <Button type="button" size="sm" variant="ghost" disabled={aiBusy !== null} onClick={() => askAI('suggest')}>
          {aiBusy === 'suggest' ? 'מנסח…' : 'הצעת תשובה'}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={aiBusy !== null || !text.trim()} onClick={() => askAI('polish')}>
          {aiBusy === 'polish' ? 'מלטש…' : 'ליטוש הטקסט'}
        </Button>
      </div>
      {aiText && (
        <div aria-label={aiText.action === 'suggest' ? 'הצעת תשובה' : 'טקסט מלוטש'} className="rounded-md bg-violet-50/50 p-3 text-sm ring-1 ring-violet-200">
          <p className="flex items-center gap-2 font-medium">
            <AIBadge mock={aiText.mock} />
            {aiText.action === 'suggest' ? (aiText.reply?.kind === 'CLARIFY' ? 'הצעה: לבקש פרטים נוספים' : 'הצעת תשובה') : 'הטקסט שלך אחרי ליטוש'}
          </p>
          <p dir="auto" className="mt-2 text-start break-words whitespace-pre-wrap">
            {aiText.body}
          </p>
          {aiText.action === 'polish' && <p className="mt-2 text-xs text-muted-foreground">נבדק שכל המספרים, התאריכים, הקישורים וההתחייבויות מהטקסט שלך נשמרו.</p>}
          {aiText.reply && <KbSources kind={aiText.reply.kind} sources={aiText.reply.sources} />}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" onClick={applyAIText}>
              {text.trim() ? 'החלפת הטקסט בעורך' : 'העתקה לעורך'}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setAiText(null)}>
              ביטול
            </Button>
            <span className="text-xs text-muted-foreground">הטקסט ייכנס לעורך כשינוי שלא נשמר; בדקו, שמרו ואשרו כרגיל.</span>
          </div>
        </div>
      )}
      {aiError && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {aiError}
        </p>
      )}

      {preview && !dirty && (
        <div aria-label="תצוגה מקדימה" className="rounded-lg border bg-slate-50 p-4 text-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">אל</dt>
            <dd>
              {preview.toName && <span>{preview.toName} </span>}
              <span dir="ltr">&lt;{preview.to}&gt;</span>
            </dd>
            <dt className="text-muted-foreground">נושא</dt>
            <dd dir="auto" className="text-start">
              {preview.subject}
            </dd>
          </dl>
          <p dir="auto" className="mt-3 border-t pt-3 text-start break-words whitespace-pre-wrap">
            {preview.body}
          </p>
          <div className="mt-3 flex items-center gap-3">
            <Button type="button" disabled={!canApprove} aria-busy={busy === 'approve'} onClick={approve}>
              {busy === 'approve' ? 'שולח…' : 'אישור ושליחה'}
            </Button>
            <span className="text-xs text-muted-foreground">הנמען נקבע לפי הפנייה ואי אפשר לשנות אותו.</span>
          </div>
        </div>
      )}

      {notice && (
        <p role="status" className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  )
}

/** The knowledge-base articles a suggested reply is based on (or why there are none). */
function KbSources({ kind, sources }: { kind: 'ANSWER' | 'CLARIFY'; sources: KbSource[] }) {
  if (kind === 'CLARIFY' || sources.length === 0) {
    return (
      <p className="mt-2 text-xs text-muted-foreground" data-kb-sources="none">
        לא נמצא מאמר מתאים במאגר הידע, ולכן ההצעה מבקשת מהפונה פרטים נוספים במקום לענות.
      </p>
    )
  }
  return (
    <div className="mt-3 border-t border-violet-200 pt-2" data-kb-sources={sources.map((s) => s.key).join(',')}>
      <p className="text-xs font-medium">מקורות ממאגר הידע:</p>
      <ul className="mt-1 space-y-1">
        {sources.map((s) => (
          <li key={s.key}>
            <details className="text-xs">
              <summary className="cursor-pointer">
                <span dir="ltr" className="font-mono">{s.key}</span> · גרסה {s.version} · {s.title}
              </summary>
              <p dir="auto" className="mt-1 rounded bg-white p-2 text-start whitespace-pre-wrap ring-1 ring-violet-100">
                {s.content}
              </p>
            </details>
          </li>
        ))}
      </ul>
    </div>
  )
}
