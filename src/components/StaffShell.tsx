import { useState } from 'react'
import { AppShell } from '@astryxdesign/core/AppShell'
import {
  SideNav,
  SideNavHeading,
  SideNavItem,
  SideNavSection,
} from '@astryxdesign/core/SideNav'
import { NavIcon } from '@astryxdesign/core/NavIcon'
import { Divider } from '@astryxdesign/core/Divider'
import { Card } from '@astryxdesign/core/Card'
import { Center } from '@astryxdesign/core/Center'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Icon } from '@astryxdesign/core/Icon'
import { VStack } from '@astryxdesign/core/Layout'
import {
  BoltIcon,
  CalendarDaysIcon,
  Cog6ToothIcon,
  ShieldCheckIcon,
  UserPlusIcon,
  PlusIcon,
  HeartIcon,
  BeakerIcon,
  HomeModernIcon,
  BellAlertIcon,
  ChartBarIcon,
  ClipboardDocumentListIcon,
  DocumentCheckIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline'
import { StaffAccessWorkspace } from './StaffAccessWorkspace'
import { ReceptionWorkspace } from './ReceptionWorkspace'
import { AppointmentsWorkspace } from './AppointmentsWorkspace'
import { TriageQueueWorkspace } from './TriageQueueWorkspace'
import { DoctorWorkspace } from './DoctorWorkspace'
import { LabWorkspace } from './LabWorkspace'
import { PharmacyWorkspace } from './PharmacyWorkspace'
import { WardWorkspace } from './WardWorkspace'
import { AlertsWorkspace } from './AlertsWorkspace'
import { OperationsWorkspace } from './OperationsWorkspace'
import { appwriteConfig } from '../lib/appwrite'

type Props = {
  displayName: string
  roles: string[]
  isAdmin: boolean
  isDepartmentHead: boolean
  isReception: boolean
  isTriage: boolean
  isDoctor: boolean
  isLab: boolean
  isPharmacist: boolean
  isWardNurse: boolean
  isSigningOut: boolean
  signOutError: string
  onSignOut: () => void
}

type WorkspaceTab = {
  value: string
  label: string
  icon: typeof CalendarDaysIcon
}

export function StaffShell({
  displayName,
  roles,
  isAdmin,
  isDepartmentHead,
  isReception,
  isTriage,
  isDoctor,
  isLab,
  isPharmacist,
  isWardNurse,
  isSigningOut,
  signOutError,
  onSignOut,
}: Props) {
  const tabs: WorkspaceTab[] = [
    ...(isReception
      ? [
          { value: 'reception', label: 'Reception', icon: UserPlusIcon },
          { value: 'appointments', label: 'Appointments', icon: CalendarDaysIcon },
        ]
      : []),
    ...(isAdmin || isDepartmentHead
      ? [
          { value: 'access', label: 'Access requests', icon: ShieldCheckIcon },
          ...(isAdmin
            ? [
                { value: 'access-staff', label: 'Current staff', icon: UserCircleIcon },
                { value: 'access-roles', label: 'Change department role', icon: ClipboardDocumentListIcon },
              ]
            : []),
        ]
      : []),
    ...(isTriage
      ? [{ value: 'triage', label: 'Patient triage', icon: BoltIcon }]
      : []),
    ...(isDoctor
      ? [
          { value: 'doctor', label: 'Consultation', icon: HeartIcon },
          { value: 'doctor-lab', label: 'Lab orders', icon: BeakerIcon },
          { value: 'doctor-medication', label: 'Medication', icon: ClipboardDocumentListIcon },
          { value: 'doctor-admission', label: 'Admission', icon: HomeModernIcon },
          { value: 'doctor-discharge', label: 'Discharge review', icon: DocumentCheckIcon },
        ]
      : []),
    ...(isLab
      ? [{ value: 'lab', label: 'Laboratory', icon: BeakerIcon }]
      : []),
    ...(isPharmacist
      ? [{ value: 'pharmacy', label: 'Pharmacy', icon: HeartIcon }]
      : []),
    ...(isWardNurse
      ? [{ value: 'ward', label: 'Ward admissions', icon: HomeModernIcon }]
      : []),
    ...(appwriteConfig.operationsFunctionId
      ? [
          { value: 'alerts', label: 'Operational alerts', icon: BellAlertIcon },
          ...(isAdmin || isDepartmentHead ? [{ value: 'operations', label: 'Operations overview', icon: ChartBarIcon }] : []),
        ]
      : []),
  ]
  const [requestedTab, setRequestedTab] = useState('')
  const [patientForCheckIn, setPatientForCheckIn] = useState<{ id: string; displayName: string } | null>(null)
  const activeTab = tabs.some((tab) => tab.value === requestedTab) ? requestedTab : tabs[0]?.value ?? ''
  const doctorSection = activeTab === 'doctor-lab'
    ? 'lab'
    : activeTab === 'doctor-medication'
      ? 'medication'
      : activeTab === 'doctor-admission'
        ? 'admission'
        : activeTab === 'doctor-discharge'
          ? 'discharge'
          : 'consultation'
  const doctorTabs = ['doctor', 'doctor-lab', 'doctor-medication', 'doctor-admission', 'doctor-discharge']
  const accessSection = activeTab === 'access-staff'
    ? 'staff' as const
    : activeTab === 'access-roles'
      ? 'roles' as const
      : 'requests' as const
  const accessTabs = ['access', 'access-staff', 'access-roles']

  return (
    <AppShell
      contentPadding={0}
      height="auto"
      sideNav={(
        <SideNav
          resizable={{ defaultWidth: 224, minWidth: 224, maxWidth: 224 }}
          header={(
            <SideNavHeading
              heading="DialecticMD"
              icon={<NavIcon icon={<Icon icon={PlusIcon} size="sm" />} />}
              subheading="Hospital workflow"
            />
          )}
          topContent={<Text color="secondary">Search workspace</Text>}
          footer={(
            <VStack gap={2} hAlign="stretch">
              <Divider />
              <Text weight="semibold">{displayName}</Text>
              <Text color="secondary">Signed in · Demo</Text>
              {(isAdmin || isDepartmentHead) && appwriteConfig.operationsFunctionId && (
                <SideNavItem label="Threshold settings" icon={Cog6ToothIcon} onClick={() => setRequestedTab('alerts')} />
              )}
              <SideNavItem
                label={isSigningOut ? 'Signing out' : 'Sign out'}
                icon={ShieldCheckIcon}
                isDisabled={isSigningOut}
                onClick={onSignOut}
              />
            </VStack>
          )}
        >
          <SideNavSection title="Workspace">
            {tabs.map((tab) => (
              <SideNavItem
                key={tab.value}
                label={tab.label}
                icon={tab.icon}
                isSelected={activeTab === tab.value}
                onClick={() => setRequestedTab(tab.value)}
              />
            ))}
          </SideNavSection>
        </SideNav>
      )}
    >
      <Center axis="horizontal" padding={6}>
        <VStack gap={5} hAlign="stretch" width="100%" maxWidth="76rem" id={`workspace-${activeTab}`} role="tabpanel">
          {activeTab === 'reception' && (
            <ReceptionWorkspace onStartCheckIn={(patient) => {
              setPatientForCheckIn(patient)
              setRequestedTab('appointments')
            }} />
          )}
          {activeTab === 'appointments' && (
            <AppointmentsWorkspace
              patientForCheckIn={patientForCheckIn}
              onCheckInComplete={() => setPatientForCheckIn(null)}
            />
          )}
          {accessTabs.includes(activeTab) && (
            <StaffAccessWorkspace isAdmin={isAdmin} isDepartmentHead={isDepartmentHead} section={accessSection} />
          )}
          {activeTab === 'triage' && (
            <TriageQueueWorkspace />
          )}
          {doctorTabs.includes(activeTab) && (
            <DoctorWorkspace
              section={doctorSection}
              onSectionChange={(section) => setRequestedTab(section === 'consultation' ? 'doctor' : `doctor-${section}`)}
            />
          )}
          {activeTab === 'lab' && <LabWorkspace />}
          {activeTab === 'pharmacy' && <PharmacyWorkspace />}
          {activeTab === 'ward' && <WardWorkspace />}
          {activeTab === 'alerts' && <AlertsWorkspace functionId={appwriteConfig.operationsFunctionId} />}
          {activeTab === 'operations' && (isAdmin || isDepartmentHead) && <OperationsWorkspace functionId={appwriteConfig.operationsFunctionId} isAdmin={isAdmin} />}
          {tabs.length === 0 && (
            <Card padding={6} elevation="low">
              <VStack gap={2} hAlign="stretch">
                <Heading level={2}>Staff workspace</Heading>
                <Text color="secondary">Your account is active but no workspace matches your current roles.</Text>
                {roles.map((role) => <Text key={role} color="secondary">{role}</Text>)}
              </VStack>
            </Card>
          )}
          {signOutError && <Text role="alert">{signOutError}</Text>}
        </VStack>
      </Center>
    </AppShell>
  )
}
