export function wardObservationFailure(code: string, status?: number) {
  if (status === 401 || status === 403 || code === 'active_ward_claim_required') {
    return { clearClaim: true, refreshPlan: false, resetEntry: true, message: 'Your ward claim is no longer active. Clinical details were closed.' }
  }
  if (code === 'observation_plan_stale' || code === 'observation_plan_required') {
    return { clearClaim: false, refreshPlan: true, resetEntry: true, message: 'The doctor changed or removed the observation plan. Your old entry was cleared. Review the current plan before recording again.' }
  }
  if (code === 'observation_conflict' || code === 'observation_amendment_target_invalid') {
    return { clearClaim: false, refreshPlan: true, resetEntry: true, message: 'This measurement has changed. Review the latest history before starting a new amendment.' }
  }
  return { clearClaim: false, refreshPlan: false, resetEntry: false, message: 'The measurement could not be confirmed. Refresh or retry the same entry.' }
}
