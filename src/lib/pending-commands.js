const pendingCommands = new Map()

export function getCommandErrorStatus(cause) {
  if (!cause || typeof cause !== 'object') return 0
  for (const key of ['status', 'responseStatusCode', 'code']) {
    const status = Number(cause[key])
    if (Number.isInteger(status) && status >= 100 && status <= 599) return status
  }
  return 0
}

export function normalizeCommandError(cause, fallbackMessage) {
  const status = getCommandErrorStatus(cause)
  if (!status || (cause instanceof Error && cause.status === status)) return cause
  const error = Object.assign(new Error(fallbackMessage), { status, cause })
  return error
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

export function getPendingCommand(scope) {
  const command = pendingCommands.get(scope)
  return command ? { requestId: command.requestId, payload: clone(command.payload) } : null
}

export function beginPendingCommand(scope, requestId, payload) {
  const existing = pendingCommands.get(scope)
  if (existing) {
    if (JSON.stringify(existing.payload) !== JSON.stringify(payload)) {
      throw new Error('uncertain_command_requires_exact_retry')
    }
    return { requestId: existing.requestId, payload: clone(existing.payload) }
  }
  const command = { requestId, payload: clone(payload) }
  pendingCommands.set(scope, command)
  return { requestId: command.requestId, payload: clone(command.payload) }
}

export function resolvePendingCommand(scope, requestId) {
  if (pendingCommands.get(scope)?.requestId === requestId) pendingCommands.delete(scope)
}

export function clearPendingCommands() {
  pendingCommands.clear()
}

export function rejectPendingCommand(scope, requestId, status) {
  if (status >= 400 && status < 500) resolvePendingCommand(scope, requestId)
}
