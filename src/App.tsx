import { useEffect, useState } from 'react'
import { PlusIcon } from '@heroicons/react/24/outline'
import type { FormEvent } from 'react'
import { useAppwrite, useAuth } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { appwriteConfig } from './lib/appwrite'
import { clearPendingCommands } from './lib/pending-commands'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Icon } from '@astryxdesign/core/Icon'
import { Center } from '@astryxdesign/core/Center'
import { Divider } from '@astryxdesign/core/Divider'
import { Heading, Text } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import { VStack } from '@astryxdesign/core/Layout'
import { StaffShell } from './components/StaffShell'
import { PatientPortal } from './components/PatientPortal'
import { GeneralInformation } from './components/GeneralInformation'

export default function App() {
  const { user, isLoading, signIn, signUp, signOut, error } = useAuth()
  const { account, functions } = useAppwrite()
  const recoveryQuery = new URLSearchParams(window.location.search)
  const [mode, setMode] = useState<'sign-in' | 'sign-up' | 'recover-request' | 'recover-complete'>(
    recoveryQuery.has('userId') && recoveryQuery.has('secret') ? 'recover-complete' : 'sign-in',
  )
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [access, setAccess] = useState<{
    userId: string
    state: 'authorized' | 'denied' | 'error'
    roles: string[]
    displayName: string
  } | null>(null)
  const [accessRetry, setAccessRetry] = useState(0)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [localError, setLocalError] = useState('')
  const [hashRoute, setHashRoute] = useState(window.location.hash)

  useEffect(() => {
    const onHashChange = () => setHashRoute(window.location.hash)
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
  const pending = signIn.isPending || signUp.isPending || signOut.isPending || isSubmitting
  const accessState = !user
    ? 'idle'
    : access?.userId === user.$id
      ? access.state
      : 'loading'
  const roles = user && access && access.userId === user.$id ? access.roles : []
  const accessName = user && access && access.userId === user.$id ? access.displayName : ''
  const isCentralAdmin = roles.includes('Central administration · central_admin')
  const isDepartmentHead = roles.some((role) => role.endsWith(' · department_head'))
  const isReception = roles.some((role) => role.endsWith(' · reception'))
  const isTriage = roles.some((role) => role.endsWith(' · triage_nurse'))
  const isDoctor = roles.some((role) => role.endsWith(' · doctor'))
  const isLab = roles.some((role) => role.endsWith(' · lab_staff'))
  const isPharmacist = roles.some((role) => role.endsWith(' · pharmacist'))
  const isWardNurse = roles.some((role) => role.endsWith(' · ward_nurse'))

  useEffect(() => {
    if (!user) return
    const userId = user.$id

    let isCurrent = true
    let sequence = 0

    function refreshAccess() {
      const currentSequence = ++sequence
      functions.createExecution({
        functionId: appwriteConfig.sessionFunctionId,
        method: ExecutionMethod.GET,
      }).then((execution) => {
        if (!isCurrent || sequence !== currentSequence) return
        if (execution.responseStatusCode === 200) {
          const access = JSON.parse(execution.responseBody) as {
            authorized: boolean
            displayName: string
            roles: Array<{ department: string; role: string }>
          }
          setAccess({
            userId,
            displayName: access.displayName,
            roles: access.roles.map(({ department, role }) => `${department} · ${role}`),
            state: access.authorized ? 'authorized' : 'denied',
          })
        } else if (execution.responseStatusCode === 401 || execution.responseStatusCode === 403) {
          setAccess({ userId, displayName: '', roles: [], state: 'denied' })
        } else {
          setAccess({ userId, displayName: '', roles: [], state: 'error' })
        }
      }).catch((cause: unknown) => {
        if (!isCurrent || sequence !== currentSequence) return
        const code = cause && typeof cause === 'object'
          ? Number('code' in cause ? cause.code : 'status' in cause ? cause.status : 0)
          : 0
        setAccess({
          userId,
          displayName: '',
          roles: [],
          state: code === 403 || code === 401 ? 'denied' : 'error',
        })
      })
    }
    refreshAccess()
    const interval = window.setInterval(refreshAccess, 60_000)
    window.addEventListener('focus', refreshAccess)
    window.addEventListener('online', refreshAccess)
    return () => {
      isCurrent = false
      window.clearInterval(interval)
      window.removeEventListener('focus', refreshAccess)
      window.removeEventListener('online', refreshAccess)
    }
  }, [accessRetry, functions, user])

  async function requestRecovery() {
    setIsSubmitting(true)
    setLocalError('')
    setFeedback('')
    try {
      await account.createRecovery({ email: email.trim(), url: `${window.location.origin}/` })
      setFeedback('If an account exists for this address, a password reset email is on its way.')
    } catch {
      setLocalError('We could not start password recovery. Check the address and try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  async function completeRecovery() {
    setIsSubmitting(true)
    setLocalError('')
    setFeedback('')
    try {
      await account.updateRecovery({
        userId: recoveryQuery.get('userId') ?? '',
        secret: recoveryQuery.get('secret') ?? '',
        password,
      })
      window.history.replaceState({}, '', window.location.pathname)
      setPassword('')
      setMode('sign-in')
      setFeedback('Your password has been updated. Sign in with the new password.')
    } catch {
      setLocalError('This reset link may have expired. Request a new password reset email.')
    } finally {
      setIsSubmitting(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setLocalError('')
    setFeedback('')
    if (mode === 'sign-up') {
      signUp.emailPassword({ email: email.trim(), password, name: name.trim() })
    } else if (mode === 'sign-in') {
      signIn.emailPassword({ email: email.trim(), password })
    } else if (mode === 'recover-request') {
      void requestRecovery()
    } else {
      void completeRecovery()
    }
  }

  function handleSignOut() {
    clearPendingCommands()
    setName('')
    setEmail('')
    setPassword('')
    setAccess(null)
    setMode('sign-in')
    setFeedback('')
    setLocalError('')
    signOut.signOut({
      onError: () => {
        setLocalError("We couldn't sign you out. Check your connection and try again.")
        setAccessRetry((value) => value + 1)
      },
    })
  }

  if (hashRoute === '#information') {
    return <GeneralInformation onBack={() => { window.location.hash = '' }} />
  }

  if (user && accessState === 'authorized') {
    return (
      <StaffShell
        key={`${user.$id}:${[...roles].sort().join('|')}`}
        displayName={accessName || user.name || user.email}
        roles={roles}
        isAdmin={isCentralAdmin}
        isDepartmentHead={isDepartmentHead}
        isReception={isReception}
        isTriage={isTriage}
        isDoctor={isDoctor}
        isLab={isLab}
        isPharmacist={isPharmacist}
        isWardNurse={isWardNurse}
        isSigningOut={signOut.isPending}
        signOutError={localError}
        onSignOut={handleSignOut}
      />
    )
  }

  return (
    <Center axis="both" padding={4} minHeight="100vh" role="main">
      <VStack gap={5} hAlign="stretch" width="100%" maxWidth="32.5rem">
        <VStack gap={2} hAlign="start">
          <Icon icon={PlusIcon} size="lg" color="accent" label="DialecticMD" />
          <VStack gap={0.5} hAlign="start">
            <Heading level={1}>DialecticMD</Heading>
            <Text color="secondary">Care, connected from arrival to discharge.</Text>
          </VStack>
        </VStack>

        <Card padding={10} elevation="none" width="100%">
          {isLoading ? (
            <Text role="status">Checking your session…</Text>
          ) : user ? (
            <VStack gap={4} hAlign="stretch">
              {localError && <Text role="alert">{localError}</Text>}
              <VStack gap={2}>
                <Heading level={2}>Account access</Heading>
                <Text color="secondary">{user.name || user.email}</Text>
                {accessState === 'loading' && <Text role="status">Checking your current access…</Text>}
                {accessState === 'denied' && (
                  <PatientPortal key={user.$id} />
                )}
                {accessState === 'error' && (
                  <Text role="alert">We could not verify your access. Try again shortly.</Text>
                )}
              </VStack>
              <Button
                label={signOut.isPending ? 'Signing out…' : 'Sign out'}
                variant="primary"
                isLoading={signOut.isPending}
                onClick={handleSignOut}
              />
              {accessState === 'error' && (
                <Button
                  label="Try access check again"
                  variant="secondary"
                  onClick={() => setAccessRetry((value) => value + 1)}
                />
              )}
            </VStack>
          ) : (
            <VStack gap={4} hAlign="stretch">
              <VStack gap={1}>
                <Heading level={2} id="auth-heading">
                  {mode === 'sign-in' && 'Welcome back'}
                  {mode === 'sign-up' && 'Create your patient account'}
                  {mode === 'recover-request' && 'Reset your password'}
                  {mode === 'recover-complete' && 'Choose a new password'}
                </Heading>
                <Text color="secondary">
                  {mode === 'sign-in'
                    ? 'Sign in to continue to your account.'
                    : mode === 'sign-up'
                      ? 'Staff accounts are managed by your administrator.'
                      : mode === 'recover-request'
                        ? 'We’ll email you a secure link if the account is registered.'
                        : 'Use a new password to finish resetting your account.'}
                </Text>
              </VStack>

              <form onSubmit={submit} aria-labelledby="auth-heading">
                <VStack gap={3} hAlign="stretch">
                  {mode === 'sign-up' && (
                    <TextInput
                      label="Full name"
                      autoComplete="name"
                      value={name}
                      onChange={setName}
                      isRequired
                      isDisabled={pending}
                      size="lg"
                      width="100%"
                    />
                  )}
                  {mode !== 'recover-complete' && (
                    <TextInput
                      label="Email address"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={setEmail}
                      isRequired
                      isDisabled={pending}
                      size="lg"
                      width="100%"
                    />
                  )}
                  {mode !== 'recover-request' && (
                    <TextInput
                      label={mode === 'recover-complete' ? 'New password' : 'Password'}
                      type="password"
                      autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={setPassword}
                      isRequired
                      isDisabled={pending}
                      size="lg"
                      width="100%"
                    />
                  )}
                  <Button
                    label={mode === 'sign-in' ? 'Sign in' : mode === 'sign-up' ? 'Create patient account' : mode === 'recover-request' ? 'Send reset link' : 'Update password'}
                    type="submit"
                    variant="primary"
                    size="lg"
                    width="100%"
                    isLoading={pending}
                  />
                </VStack>
              </form>

              {error && <Text role="alert">{error.message}</Text>}
              {localError && <Text role="alert">{localError}</Text>}
              {feedback && <Text role="status">{feedback}</Text>}

              {mode === 'sign-in' && (
                <Button
                  label="Forgot password?"
                  variant="secondary"
                  width="100%"
                  isDisabled={pending}
                  onClick={() => { setMode('recover-request'); setPassword(''); setLocalError(''); setFeedback('') }}
                />
              )}

              <Divider />

              {mode === 'sign-in' || mode === 'sign-up' ? (
                <>
                  <Text color="secondary" justify="center">
                    {mode === 'sign-in' ? 'New to DialecticMD?' : 'Already have an account?'}
                  </Text>
                  <Button
                    label={mode === 'sign-in' ? 'Create a patient account' : 'Return to sign in'}
                    variant="secondary"
                    width="100%"
                    isDisabled={pending}
                    onClick={() => {
                      setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in')
                      setPassword('')
                      setLocalError('')
                      setFeedback('')
                    }}
                  />
                </>
              ) : (
                <Button
                  label="Return to sign in"
                  variant="secondary"
                  width="100%"
                  isDisabled={pending}
                  onClick={() => { setMode('sign-in'); setPassword(''); setLocalError(''); setFeedback('') }}
                />
              )}

              <Button
                label="General health information"
                variant="secondary"
                width="100%"
                onClick={() => { window.location.hash = '#information' }}
              />
            </VStack>
          )}
        </Card>

        <VStack gap={1} hAlign="center">
          <Text color="secondary" justify="center">For staff access, contact your administrator.</Text>
          <Text color="secondary" justify="center">Your account only shows information linked to you.</Text>
        </VStack>
      </VStack>
    </Center>
  )
}
