import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { Controller, useForm, type Control, type FieldPath, type FieldValues } from 'react-hook-form'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ApiError, apiSend, useApi } from '@/lib/api.ts'
import { authClient } from '@/lib/auth-client.ts'
import { formatDate } from '@/lib/tickets.ts'

type AdminUser = {
  id: string
  name: string
  email: string
  role: 'ADMIN' | 'AGENT'
  createdAt: string
  activeAssignedTickets: number
}

const ROLE_LABELS: Record<AdminUser['role'], string> = { ADMIN: 'מנהל/ת', AGENT: 'נציג/ה' }

const nameSchema = z.string().trim().min(1, 'יש להזין שם.').max(100, 'השם ארוך מדי (עד 100 תווים).')
const emailSchema = z.string().trim().min(1, 'יש להזין כתובת אימייל.').pipe(z.email('כתובת האימייל לא תקינה.'))
const createSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: z.string().min(8, 'הסיסמה צריכה להכיל לפחות 8 תווים.').max(128, 'הסיסמה ארוכה מדי (עד 128 תווים).'),
})
const editSchema = z.object({ name: nameSchema, email: emailSchema })
type CreateValues = z.infer<typeof createSchema>
type EditValues = z.infer<typeof editSchema>

/** Hebrew text for a failed user request (server codes from server/src/routes/users.ts). */
function userErrorMessage(error: unknown) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'EMAIL_TAKEN':
        return 'כבר קיים משתמש עם כתובת האימייל הזו.'
      case 'INVALID_INPUT':
        return 'הפרטים לא תקינים. בדקו את השדות ונסו שוב.'
      case 'SELF_DELETE':
        return 'אי אפשר למחוק את החשבון שלך.'
      case 'LAST_ADMIN':
        return 'זה המנהל/ת האחרון/ה במערכת, ולכן אי אפשר למחוק אותו/ה.'
      case 'HAS_ASSIGNED_TICKETS':
        return 'המשתמש/ת עדיין משויך/ת לפניות שלא נסגרו. יש להעביר אותן למישהו אחר לפני המחיקה.'
      case 'NOT_FOUND':
        return 'המשתמש/ת לא נמצא/ה. ייתכן שכבר נמחק/ה.'
    }
    if (error.status === 401) return 'פג תוקף ההתחברות. יש להתחבר מחדש.'
    if (error.status === 403) return 'רק מנהלים יכולים לנהל משתמשים.'
  }
  return 'הפעולה נכשלה. בדקו את החיבור ונסו שוב.'
}

/** Users page (admins only): list, create agent, edit name and email, delete. */
export default function UsersPage() {
  const { state, reload, setData } = useApi<{ users: AdminUser[] }>('/api/users')
  const { data: session } = authClient.useSession()
  const [notice, setNotice] = useState<string | null>(null)

  const users = state.kind === 'ready' ? state.data.users : []
  const replaceUsers = (next: AdminUser[]) => setData({ users: next })

  return (
    <main className="px-4 py-10">
      <div className="mx-auto max-w-5xl">
        <h1 className="text-3xl font-bold">משתמשים</h1>

        {notice && (
          <p role="status" className="mt-4 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
            {notice}
          </p>
        )}

        <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_20rem]">
          <section aria-labelledby="users-list" aria-busy={state.kind === 'loading'}>
            <h2 id="users-list" className="text-lg font-semibold">
              כל המשתמשים
            </h2>
            {state.kind === 'loading' && <p className="py-10 text-center text-muted-foreground">טוען משתמשים…</p>}
            {state.kind === 'error' && (
              <div role="alert" className="mt-3 rounded-lg bg-destructive/10 px-4 py-6 text-center text-destructive">
                <p>{userErrorMessage(state.error)}</p>
                <Button type="button" variant="outline" className="mt-3" onClick={reload}>
                  נסו שוב
                </Button>
              </div>
            )}
            {state.kind === 'ready' && users.length === 0 && (
              <p className="mt-3 rounded-lg border border-dashed px-4 py-10 text-center text-muted-foreground">אין משתמשים.</p>
            )}
            {state.kind === 'ready' && users.length > 0 && (
              <ul className="mt-3 divide-y rounded-lg border bg-white">
                {users.map((user) => (
                  <UserRow
                    key={user.id}
                    user={user}
                    isMe={user.id === session?.user.id}
                    onSaved={(updated) => {
                      replaceUsers(users.map((u) => (u.id === updated.id ? updated : u)))
                      setNotice(`הפרטים של ${updated.name} עודכנו.`)
                    }}
                    onDeleted={() => {
                      replaceUsers(users.filter((u) => u.id !== user.id))
                      setNotice(`${user.name} נמחק/ה. כל החיבורים שלו/ה בוטלו, וההיסטוריה בפניות נשמרה.`)
                    }}
                  />
                ))}
              </ul>
            )}
          </section>

          <CreateAgentCard
            onCreated={(user) => {
              if (state.kind === 'ready') replaceUsers([...users, user])
              setNotice(`${user.name} נוסף/ה כנציג/ה ויכול/ה להתחבר עם האימייל והסיסמה שהזנתם.`)
            }}
          />
        </div>
      </div>
    </main>
  )
}

function UserRow({
  user,
  isMe,
  onSaved,
  onDeleted,
}: {
  user: AdminUser
  isMe: boolean
  onSaved: (user: AdminUser) => void
  onDeleted: () => void
}) {
  const [mode, setMode] = useState<'view' | 'edit' | 'confirm-delete'>('view')
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  async function remove() {
    setDeleting(true)
    setError(null)
    try {
      await apiSend('DELETE', `/api/users/${encodeURIComponent(user.id)}`, {})
      onDeleted()
    } catch (e) {
      setError(userErrorMessage(e))
      setMode('view')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <li className="px-4 py-3">
      {mode === 'edit' ? (
        <EditUserForm
          user={user}
          onCancel={() => setMode('view')}
          onSaved={(updated) => {
            setMode('view')
            onSaved(updated)
          }}
        />
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {user.name}
              {isMe && <span className="ms-2 text-xs font-normal text-muted-foreground">(החשבון שלך)</span>}
            </p>
            <p className="truncate text-sm text-muted-foreground">
              <span dir="ltr">{user.email}</span>
            </p>
            <p className="text-xs text-muted-foreground">
              {ROLE_LABELS[user.role]} · נוצר/ה {formatDate(user.createdAt)}
              {user.activeAssignedTickets > 0 && ` · משויך/ת ל-${user.activeAssignedTickets} פניות פתוחות`}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setMode('edit')}>
              עריכה
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isMe || deleting}
              title={isMe ? 'אי אפשר למחוק את החשבון שלך' : undefined}
              onClick={() => setMode('confirm-delete')}
            >
              מחיקה
            </Button>
          </div>
        </div>
      )}

      {mode === 'confirm-delete' && (
        <div role="alertdialog" aria-label={`אישור מחיקת ${user.name}`} className="mt-3 rounded-md bg-amber-50 p-3 text-sm">
          <p>
            למחוק את {user.name}? אי אפשר לבטל מחיקה. המשתמש/ת ינותק/ו מכל החיבורים ולא יוכל/ו להתחבר יותר. ההודעות
            והפעולות שלו/ה בפניות יישמרו ויוצגו כ"משתמש שנמחק".
          </p>
          <div className="mt-2 flex gap-2">
            <Button type="button" variant="destructive" size="sm" disabled={deleting} onClick={remove}>
              {deleting ? 'מוחקים…' : 'כן, למחוק'}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={deleting} onClick={() => setMode('view')}>
              ביטול
            </Button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </li>
  )
}

function EditUserForm({
  user,
  onCancel,
  onSaved,
}: {
  user: AdminUser
  onCancel: () => void
  onSaved: (user: AdminUser) => void
}) {
  const form = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: { name: user.name, email: user.email },
  })

  async function onSubmit(values: EditValues) {
    try {
      const { user: updated } = await apiSend<{ user: AdminUser }>('PATCH', `/api/users/${encodeURIComponent(user.id)}`, values)
      onSaved(updated)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EMAIL_TAKEN') {
        form.setError('email', { message: userErrorMessage(e) })
      } else {
        form.setError('root.server', { message: userErrorMessage(e) })
      }
    }
  }

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} noValidate aria-label={`עריכת ${user.name}`}>
      <FieldGroup className="gap-3">
        <TextField control={form.control} name="name" label="שם" id={`edit-name-${user.id}`} autoComplete="off" />
        <TextField control={form.control} name="email" label="אימייל" id={`edit-email-${user.id}`} type="email" ltr autoComplete="off" />
        {form.formState.errors.root?.server && (
          <FieldError className="rounded-md bg-destructive/10 px-3 py-2">{form.formState.errors.root.server.message}</FieldError>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? 'שומרים…' : 'שמירה'}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            ביטול
          </Button>
        </div>
      </FieldGroup>
    </form>
  )
}

function CreateAgentCard({ onCreated }: { onCreated: (user: AdminUser) => void }) {
  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { name: '', email: '', password: '' },
  })

  async function onSubmit(values: CreateValues) {
    try {
      const { user } = await apiSend<{ user: AdminUser }>('POST', '/api/users', values)
      form.reset()
      onCreated(user)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EMAIL_TAKEN') {
        form.setError('email', { message: userErrorMessage(e) })
      } else {
        form.setError('root.server', { message: userErrorMessage(e) })
      }
    }
  }

  return (
    <Card className="h-fit">
      <CardHeader>
        <CardTitle>הוספת נציג/ה</CardTitle>
        <CardDescription>החשבון ייווצר עם הרשאות נציג/ה. מסרו לנציג/ה את הסיסמה בדרך בטוחה.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate aria-label="הוספת נציג/ה">
          <FieldGroup>
            <TextField control={form.control} name="name" label="שם" id="new-user-name" autoComplete="off" />
            <TextField control={form.control} name="email" label="אימייל" id="new-user-email" type="email" ltr autoComplete="off" />
            <TextField control={form.control} name="password" label="סיסמה (8 תווים לפחות)" id="new-user-password" type="password" ltr autoComplete="new-password" />
            {form.formState.errors.root?.server && (
              <FieldError className="rounded-md bg-destructive/10 px-3 py-2">{form.formState.errors.root.server.message}</FieldError>
            )}
            <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? 'יוצרים…' : 'הוספה'}
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}

/** A labelled input wired to React Hook Form, with its Zod error underneath. */
function TextField<T extends FieldValues>({
  control,
  name,
  label,
  id,
  type = 'text',
  ltr = false,
  autoComplete,
}: {
  control: Control<T>
  name: FieldPath<T>
  label: string
  id: string
  type?: string
  ltr?: boolean
  autoComplete?: string
}) {
  return (
    <Controller
      name={name}
      control={control}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid}>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <Input {...field} id={id} type={type} dir={ltr ? 'ltr' : undefined} autoComplete={autoComplete} aria-invalid={fieldState.invalid} />
          {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
      )}
    />
  )
}
