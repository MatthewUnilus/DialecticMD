const SUPPORTED_STATUSES = ['synthetic_unvalidated', 'validated']
const MAX_CONFIG_LENGTH = 4096
const MAX_BAND_MINUTES = 1440

/**
 * Reads the facility's configured stage-band estimate.
 *
 * The method is deliberately narrow: only a JSON config that declares
 * `configured_stage_band` with a supported validation status and an integer
 * min/max band for the exact stage produces an estimate. Anything else returns
 * null so the portal shows "estimate unavailable" instead of a made-up time.
 *
 * Structural validation only: it proves the band is well formed, not that the
 * clinical timing is accurate.
 */
export function configuredWaitEstimate(rawConfig, stage) {
  if (typeof rawConfig !== 'string' || rawConfig.length > MAX_CONFIG_LENGTH) return null
  if (typeof stage !== 'string' || !stage) return null
  let config
  try { config = JSON.parse(rawConfig) } catch { return null }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null
  if (!SUPPORTED_STATUSES.includes(config.status)) return null
  if (config.method !== 'configured_stage_band') return null
  const stages = config.stages
  if (!stages || typeof stages !== 'object' || Array.isArray(stages)) return null
  const band = stages[stage]
  if (!band || typeof band !== 'object' || Array.isArray(band)) return null
  const minMinutes = Number(band.minMinutes)
  const maxMinutes = Number(band.maxMinutes)
  if (!Number.isInteger(minMinutes) || !Number.isInteger(maxMinutes)) return null
  if (minMinutes < 0 || maxMinutes < minMinutes || maxMinutes > MAX_BAND_MINUTES) return null
  return { minMinutes, maxMinutes, status: config.status }
}
