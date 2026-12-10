import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Heading, Text } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import { Selector } from '@astryxdesign/core/Selector'
import { Skeleton } from '@astryxdesign/core/Skeleton'
import { Table } from '@astryxdesign/core/Table'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { Icon } from '@astryxdesign/core/Icon'
import { KeyIcon, ShieldCheckIcon, UserCircleIcon } from '@heroicons/react/24/outline'
import { appwriteConfig } from '../lib/appwrite'


type Department = { id: string; name: string; role: string }
type AccessRequest = {
  id: string
  subject_name: string
  subject_email: string
  department_id: string
  requested_role: string
  reason: string
  status: string
  provisioning_state: string
}
type StaffAssignment = { departmentId: string; department: string; role: string }
type StaffMember = {
  userId: string
  displayName: string
  email: string
  active: boolean
  assignments: StaffAssignment[]
}
type Workspace = { departments: Department[]; requests: AccessRequest[]; staff: StaffMember[] }

type Props = {
  isAdmin: boolean
  isDepartmentHead: boolean
  section?: 'requests' | 'staff' | 'roles'
}

const requestStatusVariant = (status: string) => {
  if (status === 'provisioning_failed') return 'error' as const
  if (status === 'pending') return 'warning' as const
  if (status === 'active') return 'success' as const
  if (status === 'provisioning') return 'info' as const
  return 'neutral' as const
}

function LoadingRows() {
  return (
    <VStack gap={2} hAlign="stretch">
      {[0, 1, 2].map((index) => <Skeleton key={index} height={36} index={index} />)}
    </VStack>
  )
}

export function StaffAccessWorkspace({ isAdmin, isDepartmentHead, section = 'requests' }: Props) {
  const { functions } = useAppwrite()
  const [workspace, setWorkspace] = useState<Workspace>({ departments: [], requests: [], staff: [] })
  const [selectedDepartment, setSelectedDepartment] = useState('')
  const [selectedStaff, setSelectedStaff] = useState('')
  const [selectedRole, setSelectedRole] = useState('')
  const [resetPassword, setResetPassword] = useState('')
  const [resetPasswordConfirmation, setResetPasswordConfirmation] = useState('')
  const [subjectName, setSubjectName] = useState('')
  const [subjectEmail, setSubjectEmail] = useState('')
  const [reason, setReason] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [hasLoadedWorkspace, setHasLoadedWorkspace] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [localError, setLocalError] = useState('')

  const execute = useCallback(async (
    path: string,
    method: ExecutionMethod,
    data?: Record<string, unknown>,
  ) => {
    const execution = await functions.createExecution({
      functionId: appwriteConfig.staffAdminFunctionId,
      xpath: path,
      method,
      body: data ? JSON.stringify(data) : '',
    })
    const payload = execution.responseBody ? JSON.parse(execution.responseBody) as Record<string, unknown> : {}
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      throw new Error(typeof payload.error === 'string' ? payload.error : 'staff_admin_request_failed')
    }
    return payload
  }, [functions])

  const refresh = useCallback(async () => {
    setIsLoading(true)
    setLocalError('')
    try {
      const payload = await execute('/workspace', ExecutionMethod.GET) as Workspace
      setWorkspace(payload)
      setHasLoadedWorkspace(true)
      setSelectedDepartment((current) => current || payload.departments[0]?.id || '')
      setSelectedStaff((current) => current || payload.staff.find((staff) => staff.active)?.userId || '')
      setFeedback('')
    } catch {
      setLocalError('Staff access could not be loaded. Check your connection and try again.')
    } finally {
      setIsLoading(false)
    }
  }, [execute])

  useEffect(() => {
    if (!isAdmin && !isDepartmentHead) return
    let isCurrent = true
    execute('/workspace', ExecutionMethod.GET).then((payload) => {
      if (!isCurrent) return
      const loaded = payload as Workspace
      setWorkspace(loaded)
      setHasLoadedWorkspace(true)
      setSelectedDepartment((current) => current || loaded.departments[0]?.id || '')
      setSelectedStaff((current) => current || loaded.staff.find((staff) => staff.active)?.userId || '')
      setFeedback('')
      setLocalError('')
      setIsLoading(false)
    }).catch(() => {
      if (!isCurrent) return
      setHasLoadedWorkspace(false)
      setLocalError('Staff access could not be loaded. Check your connection and try again.')
      setIsLoading(false)
    })
    return () => { isCurrent = false }
  }, [execute, isAdmin, isDepartmentHead])

  const previousSectionRef = useRef(section)
  useEffect(() => {
    const previousSection = previousSectionRef.current
    if (previousSection === section) return
    // Do not consume the section change while a load is still in flight:
    // when isLoading flips back to false this effect re-runs (isLoading is a
    // dependency) and can then retry if the initial load failed.
    if (isLoading && !hasLoadedWorkspace) return
    previousSectionRef.current = section
    if (section !== 'requests' && !hasLoadedWorkspace) {
      void refresh()
    }
  }, [hasLoadedWorkspace, isLoading, refresh, section])

  const departmentOptions = useMemo(() => workspace.departments.map((department) => ({
    value: department.id,
    label: department.name,
    description: `${department.role.replaceAll('_', ' ')} access`,
  })), [workspace.departments])
  const chosenDepartment = workspace.departments.find((department) => department.id === selectedDepartment)
  const staffOptions = useMemo(() => workspace.staff.map((staff) => ({
    value: staff.userId,
    label: staff.displayName,
    description: staff.email,
  })), [workspace.staff])
  const waitingRequests = workspace.requests.filter((item) => item.status === 'pending' || item.status === 'provisioning_failed')

  async function submitRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!chosenDepartment || isSubmitting) return
    setIsSubmitting(true)
    setLocalError('')
    setFeedback('')
    try {
      await execute('/requests', ExecutionMethod.POST, {
        requestId: crypto.randomUUID(),
        subjectName,
        subjectEmail,
        departmentId: chosenDepartment.id,
        role: chosenDepartment.role,
        reason,
      })
      setSubjectName('')
      setSubjectEmail('')
      setReason('')
      setFeedback('The staff access request was submitted for central review.')
      await refresh()
    } catch (cause) {
      const message = cause instanceof Error && cause.message === 'matching_request_already_pending'
        ? 'A request for this person is already waiting for review.'
        : 'The request could not be submitted. Check your connection and try again.'
      setLocalError(message)
    } finally {
      setIsSubmitting(false)
    }
  }

  async function decide(request: AccessRequest, decision: 'approve' | 'reject') {
    setIsSubmitting(true)
    setLocalError('')
    setFeedback('')
    try {
      await execute(`/requests/${request.id}/decision`, ExecutionMethod.POST, {
        decision,
        idempotencyKey: request.id,
      })
      setFeedback(decision === 'approve'
        ? 'Staff access was provisioned. The new staff member can use Forgot password to set a sign-in password.'
        : 'The access request was declined.')
      await refresh()
    } catch {
      setLocalError('The decision could not be completed. Check the request status and try again; provisioning can be retried safely.')
    } finally {
      setIsSubmitting(false)
    }
  }

  async function setStaffActive(staff: StaffMember, active: boolean) {
    setIsSubmitting(true)
    setLocalError('')
    setFeedback('')
    try {
      await execute(`/staff/${staff.userId}/status`, ExecutionMethod.PATCH, { active })
      setFeedback(active ? 'Staff access was restored.' : 'Staff access was deactivated.')
      await refresh()
    } catch {
      setLocalError('Staff status was not changed. Refresh the list and try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  async function updateRole(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedStaff || !chosenDepartment || !selectedRole || isSubmitting) return
    setIsSubmitting(true)
    setLocalError('')
    setFeedback('')
    try {
      await execute(`/staff/${selectedStaff}/role`, ExecutionMethod.PATCH, {
        departmentId: chosenDepartment.id,
        role: selectedRole,
      })
      setFeedback('The staff role was updated.')
      await refresh()
    } catch {
      setLocalError('The role was not changed. Refresh the staff list and try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  async function resetStaffPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedStaff || isSubmitting) return
    if (resetPassword.length < 8) {
      setLocalError('Enter a new password of at least 8 characters.')
      return
    }
    if (resetPassword !== resetPasswordConfirmation) {
      setLocalError('The new password and confirmation do not match.')
      return
    }

    const staff = workspace.staff.find((item) => item.userId === selectedStaff)
    setIsSubmitting(true)
    setLocalError('')
    setFeedback('')
    try {
      await execute(`/staff/${selectedStaff}/password`, ExecutionMethod.PATCH, {
        newPassword: resetPassword,
        requestId: crypto.randomUUID(),
      })
      setResetPassword('')
      setResetPasswordConfirmation('')
      await refresh()
      setFeedback(
        `Password reset for ${staff?.displayName ?? 'the selected staff member'}. `
        + 'Their existing sessions were revoked. Give them the new password securely.',
      )
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : ''
      setLocalError(
        message === 'password_too_short'
          ? 'Enter a new password of at least 8 characters.'
          : message === 'password_policy_rejected'
            ? 'Appwrite rejected that password under the project password policy. Choose a stronger password.'
            : message === 'cannot_reset_current_admin_password'
              ? 'You cannot reset your own central-admin password here. Use separate account recovery for your own account.'
              : message === 'central_admin_requires_separate_recovery'
                ? 'Another central admin’s password requires separate recovery.'
                : message === 'password_reset_sessions_not_revoked'
                  ? 'The password was changed, but existing sessions could not be revoked. Retry the reset before using the account.'
                  : 'The password was not reset. Refresh the staff list and try again.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  const requestColumns = [
    {
      key: 'staff',
      header: 'Staff member',
      renderCell: (item: AccessRequest) => (
        <VStack gap={0}>
          <Text>{item.subject_name}</Text>
          <Text color="secondary">{item.subject_email}</Text>
        </VStack>
      ),
    },
    {
      key: 'request',
      header: 'Department and role',
      renderCell: (item: AccessRequest) => {
        const department = workspace.departments.find((entry) => entry.id === item.department_id)
        return <Text>{department?.name ?? 'Department'} · {item.requested_role.replaceAll('_', ' ')}</Text>
      },
    },
    { key: 'reason', header: 'Reason', renderCell: (item: AccessRequest) => <Text color="secondary">{item.reason}</Text> },
    {
      key: 'status',
      header: 'Status',
      renderCell: (item: AccessRequest) => (
        <Badge label={item.status.replaceAll('_', ' ')} variant={requestStatusVariant(item.status)} />
      ),
    },
    {
      key: 'actions',
      header: 'Review',
      renderCell: (item: AccessRequest) => item.status === 'pending' || item.status === 'provisioning_failed' ? (
        <HStack gap={2}>
          <Button label={item.status === 'provisioning_failed' ? 'Retry provision' : 'Approve'} size="sm" isDisabled={isSubmitting} onClick={() => void decide(item, 'approve')} />
          {item.status === 'pending' && <Button label="Decline" variant="secondary" size="sm" isDisabled={isSubmitting} onClick={() => void decide(item, 'reject')} />}
        </HStack>
      ) : <Text color="secondary">No action</Text>,
    },
  ]

  const staffColumns = [
    {
      key: 'staff',
      header: 'Staff member',
      renderCell: (staff: StaffMember) => (
        <VStack gap={0}>
          <Text>{staff.displayName}</Text>
          <Text color="secondary">{staff.email}</Text>
        </VStack>
      ),
    },
    {
      key: 'assignments',
      header: 'Department roles',
      renderCell: (staff: StaffMember) => (
        <VStack gap={0}>
          {staff.assignments.map((assignment) => (
            <Text key={`${staff.userId}-${assignment.departmentId}-${assignment.role}`}>
              {assignment.department} · {assignment.role.replaceAll('_', ' ')}
            </Text>
          ))}
          {staff.assignments.length === 0 && <Text color="secondary">No department role</Text>}
        </VStack>
      ),
    },
    {
      key: 'status',
      header: 'Access',
      renderCell: (staff: StaffMember) => (
        <Badge label={staff.active ? 'Active' : 'Inactive'} variant={staff.active ? 'success' : 'neutral'} />
      ),
    },
    {
      key: 'actions',
      header: 'Action',
      renderCell: (staff: StaffMember) => (
        <Button
          label={staff.active ? 'Deactivate' : 'Reactivate'}
          variant={staff.active ? 'secondary' : 'primary'}
          size="sm"
          isDisabled={isSubmitting}
          onClick={() => void setStaffActive(staff, !staff.active)}
        />
      ),
    },
  ]

  if (!isAdmin && !isDepartmentHead) return null

  return (
    <VStack gap={4} hAlign="stretch">
      <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
        <VStack gap={0.5}>
          <Heading level={2}>
            {!isAdmin || section === 'requests'
              ? 'Access requests'
              : section === 'staff'
                ? 'Current staff'
                : 'Change department role'}
          </Heading>
          <Text color="secondary">
            {!isAdmin
              ? 'Request a role for someone in your department.'
              : section === 'staff'
                ? 'Review staff access and reset a staff member’s password.'
                : section === 'roles'
                  ? 'Assign the selected staff member to a department role.'
                  : 'Review department-head requests and provision approved staff.'}
          </Text>
        </VStack>
        <Button label={isLoading ? 'Refreshing…' : 'Refresh'} variant="secondary" isDisabled={isLoading || isSubmitting} onClick={() => void refresh()} />
      </HStack>

      {isDepartmentHead && section === 'requests' && (
        <Card padding={4} elevation="low">
          <VStack gap={3} hAlign="stretch">
            <HStack gap={2} vAlign="center">
              <Icon icon={UserCircleIcon} size="md" color="accent" />
              <Heading level={3}>Request staff access</Heading>
            </HStack>
            <Text color="secondary">The requested role is set by the selected department. Central administration must approve it.</Text>
            {workspace.departments.length > 1 && (
              <Selector label="Department" options={departmentOptions} value={selectedDepartment || undefined} onChange={(value) => setSelectedDepartment(value ?? '')} isRequired isDisabled={isSubmitting} />
            )}
            {chosenDepartment && <Text color="secondary">Requested role: {chosenDepartment.role.replaceAll('_', ' ')}</Text>}
            <form onSubmit={(event) => void submitRequest(event)}>
              <VStack gap={2} hAlign="stretch">
                <TextInput label="Staff member name" autoComplete="name" value={subjectName} onChange={setSubjectName} isRequired isDisabled={isSubmitting} />
                <TextInput label="Staff member email" type="email" autoComplete="email" value={subjectEmail} onChange={setSubjectEmail} isRequired isDisabled={isSubmitting} />
                <TextInput label="Reason for access" value={reason} onChange={setReason} isRequired isDisabled={isSubmitting} />
                <Button label="Submit access request" type="submit" isLoading={isSubmitting} isDisabled={!chosenDepartment || isLoading} />
              </VStack>
            </form>
          </VStack>
        </Card>
      )}

      {isAdmin && (
        <VStack gap={4} hAlign="stretch">
          {section === 'requests' && (
          <VStack gap={2} hAlign="stretch">
            <HStack gap={2} vAlign="center">
              <Heading level={3}>Requests for review</Heading>
              <Badge label={String(waitingRequests.length)} variant={waitingRequests.length > 0 ? 'warning' : 'neutral'} />
            </HStack>
            <Table
              data={workspace.requests}
              columns={requestColumns}
              idKey="id"
              hasHover
              emptyState={isLoading ? <LoadingRows /> : (
                <EmptyState
                  isCompact
                  title="No access requests"
                  description="New department-head requests appear here for approval."
                  icon={<Icon icon={ShieldCheckIcon} size="md" />}
                />
              )}
            />
          </VStack>
          )}

          {section === 'staff' && (
            <>
          <VStack gap={2} hAlign="stretch">
            <HStack gap={2} vAlign="center">
              <Heading level={3}>Current staff</Heading>
              <Badge label={String(workspace.staff.length)} variant="neutral" />
            </HStack>
            <Table
              data={workspace.staff}
              columns={staffColumns}
              idKey="userId"
              hasHover
              emptyState={isLoading || !hasLoadedWorkspace ? <LoadingRows /> : (
                <EmptyState
                  isCompact
                  title="No staff profiles"
                  description="Approved access requests create staff profiles here."
                  icon={<Icon icon={UserCircleIcon} size="md" />}
                />
              )}
            />
          </VStack>

          <Card padding={4} elevation="low">
            <form onSubmit={(event) => void resetStaffPassword(event)}>
              <VStack gap={3} hAlign="stretch">
                <HStack gap={2} vAlign="center">
                  <Icon icon={KeyIcon} size="md" color="accent" />
                  <Heading level={3}>Reset staff password</Heading>
                </HStack>
                <Text color="secondary">
                  Set a new temporary password for a staff member. Existing sessions for that account are revoked.
                  Central admins cannot reset their own or another central admin’s password here.
                </Text>
                {isLoading || !hasLoadedWorkspace
                  ? <Text color="secondary">Loading staff…</Text>
                  : workspace.staff.length === 0
                    ? <Text color="secondary">Provision a staff account before resetting a password.</Text>
                    : (
                  <>
                    <Selector label="Staff member" options={staffOptions} value={selectedStaff || undefined} onChange={(value) => setSelectedStaff(value ?? '')} isRequired isDisabled={isSubmitting} />
                    <TextInput
                      label="New password"
                      type="password"
                      autoComplete="new-password"
                      value={resetPassword}
                      onChange={setResetPassword}
                      isRequired
                      isDisabled={isSubmitting}
                    />
                    <TextInput
                      label="Confirm new password"
                      type="password"
                      autoComplete="new-password"
                      value={resetPasswordConfirmation}
                      onChange={setResetPasswordConfirmation}
                      isRequired
                      isDisabled={isSubmitting}
                    />
                    <Button
                      label="Reset password"
                      type="submit"
                      variant="primary"
                      isLoading={isSubmitting}
                      isDisabled={!selectedStaff || resetPassword.length < 8 || resetPassword !== resetPasswordConfirmation}
                    />
                  </>
                )}
              </VStack>
            </form>
          </Card>
            </>
          )}

          {section === 'roles' && (
          <Card padding={4} elevation="low">
            <form onSubmit={(event) => void updateRole(event)}>
              <VStack gap={3} hAlign="stretch">
                <Heading level={3}>Change department role</Heading>
                {isLoading || !hasLoadedWorkspace
                  ? <Text color="secondary">Loading staff…</Text>
                  : workspace.staff.length === 0
                    ? <Text color="secondary">Provision a staff account before assigning a role.</Text>
                    : (
                  <>
                    <Selector label="Staff member" options={staffOptions} value={selectedStaff || undefined} onChange={(value) => setSelectedStaff(value ?? '')} isRequired isDisabled={isSubmitting} />
                    <Selector label="Department" options={departmentOptions} value={selectedDepartment || undefined} onChange={(value) => setSelectedDepartment(value ?? '')} isRequired isDisabled={isSubmitting} />
                    <Selector
                      label="Role"
                      options={[
                        ...(chosenDepartment ? [{ value: chosenDepartment.role, label: chosenDepartment.role.replaceAll('_', ' ') }] : []),
                        { value: 'department_head', label: 'Department head' },
                      ]}
                      value={selectedRole || undefined}
                      onChange={(value) => setSelectedRole(value ?? '')}
                      isRequired
                      isDisabled={!chosenDepartment || isSubmitting}
                    />
                    <Button label="Save role" type="submit" isDisabled={!selectedStaff || !selectedRole || !selectedDepartment || isSubmitting} isLoading={isSubmitting} />
                  </>
                )}
              </VStack>
            </form>
          </Card>
          )}
        </VStack>
      )}

      {localError && <Text role="alert">{localError}</Text>}
      {feedback && <Text role="status">{feedback}</Text>}
    </VStack>
  )
}
