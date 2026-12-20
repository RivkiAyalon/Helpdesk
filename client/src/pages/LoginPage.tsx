import { zodResolver } from '@hookform/resolvers/zod'
import { Controller, useForm } from 'react-hook-form'
import { Navigate, useLocation, useNavigate } from 'react-router'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { authClient } from '@/lib/auth-client.ts'

const loginSchema = z.object({
  email: z.string().trim().min(1, 'יש להזין כתובת אימייל.').pipe(z.email('כתובת האימייל לא תקינה.')),
  password: z.string().min(1, 'יש להזין סיסמה.'),
})

type LoginValues = z.infer<typeof loginSchema>

export default function LoginPage() {
  const { data: session, isPending } = authClient.useSession()
  const navigate = useNavigate()
  const locationState = useLocation().state as { signedOut?: boolean; from?: string } | null
  const justSignedOut = locationState?.signedOut === true
  // Set by RequireAdmin, so signing in returns to the page that sent the user here.
  const redirectTo = locationState?.from ?? '/'
  const form = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  })
  const { errors, isSubmitting } = form.formState

  // Already signed in: nothing to do here.
  if (!isPending && session && !justSignedOut) return <Navigate to={redirectTo} replace />

  async function onSubmit({ email, password }: LoginValues) {
    const { error } = await authClient.signIn.email({ email, password })
    if (error) {
      form.setError('root.server', {
        message:
          error.status === 401 ? 'האימייל או הסיסמה שגויים.' : 'ההתחברות נכשלה. נסו שוב.',
      })
      return
    }
    navigate(redirectTo, { replace: true })
  }

  return (
    <main className="flex justify-center px-4 py-16">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-2xl">התחברות</CardTitle>
          <CardDescription>התחברו עם החשבון שמנהל המערכת יצר עבורכם.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={form.handleSubmit(onSubmit)} noValidate>
            <FieldGroup>
              <Controller
                name="email"
                control={form.control}
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid}>
                    <FieldLabel htmlFor="login-email">אימייל</FieldLabel>
                    <Input
                      {...field}
                      id="login-email"
                      type="email"
                      dir="ltr"
                      autoComplete="email"
                      aria-invalid={fieldState.invalid}
                    />
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />

              <Controller
                name="password"
                control={form.control}
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid}>
                    <FieldLabel htmlFor="login-password">סיסמה</FieldLabel>
                    <Input
                      {...field}
                      id="login-password"
                      type="password"
                      dir="ltr"
                      autoComplete="current-password"
                      aria-invalid={fieldState.invalid}
                    />
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />

              {errors.root?.server && (
                <FieldError className="rounded-md bg-destructive/10 px-3 py-2">{errors.root.server.message}</FieldError>
              )}

              <Button type="submit" className="w-full" disabled={isSubmitting}>
                {isSubmitting ? 'מתחברים…' : 'התחברות'}
              </Button>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </main>
  )
}
