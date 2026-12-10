function requiredSetting(name: string, value: string | undefined): string {
  if (!value?.trim()) {
    throw new Error(`Missing ${name}. Configure .env.local and restart Vite.`)
  }
  return value.trim()
}

// Public identifiers only. AppwriteProvider owns the shared Web SDK client.
export const appwriteConfig = {
  endpoint: requiredSetting(
    'VITE_APPWRITE_ENDPOINT',
    import.meta.env.VITE_APPWRITE_ENDPOINT,
  ),
  projectId: requiredSetting(
    'VITE_APPWRITE_PROJECT_ID',
    import.meta.env.VITE_APPWRITE_PROJECT_ID,
  ),
  databaseId: requiredSetting(
    'VITE_APPWRITE_DATABASE_ID',
    import.meta.env.VITE_APPWRITE_DATABASE_ID,
  ),
  sessionFunctionId: requiredSetting(
    'VITE_APPWRITE_SESSION_FUNCTION_ID',
    import.meta.env.VITE_APPWRITE_SESSION_FUNCTION_ID,
  ),
  staffAdminFunctionId: requiredSetting(
    'VITE_APPWRITE_STAFF_ADMIN_FUNCTION_ID',
    import.meta.env.VITE_APPWRITE_STAFF_ADMIN_FUNCTION_ID,
  ),
  receptionFunctionId: requiredSetting(
    'VITE_APPWRITE_RECEPTION_FUNCTION_ID',
    import.meta.env.VITE_APPWRITE_RECEPTION_FUNCTION_ID,
  ),
  patientFunctionId: requiredSetting(
    'VITE_APPWRITE_PATIENT_FUNCTION_ID',
    import.meta.env.VITE_APPWRITE_PATIENT_FUNCTION_ID,
  ),
  appointmentsFunctionId: requiredSetting(
    'VITE_APPWRITE_APPOINTMENTS_FUNCTION_ID',
    import.meta.env.VITE_APPWRITE_APPOINTMENTS_FUNCTION_ID,
  ),
  intakeFunctionId: requiredSetting(
    'VITE_APPWRITE_INTAKE_FUNCTION_ID',
    import.meta.env.VITE_APPWRITE_INTAKE_FUNCTION_ID,
  ),
  aiFunctionId: requiredSetting(
    'VITE_APPWRITE_AI_FUNCTION_ID',
    import.meta.env.VITE_APPWRITE_AI_FUNCTION_ID,
  ),
  // Pending deployment must not break the existing clinical workspaces.
  operationsFunctionId: import.meta.env.VITE_APPWRITE_OPERATIONS_FUNCTION_ID?.trim() || '',
}
