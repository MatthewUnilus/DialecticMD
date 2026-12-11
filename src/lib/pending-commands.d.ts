export type PendingCommand = {
  requestId: string
  payload: Record<string, unknown>
}

export function getCommandErrorStatus(cause: unknown): number
export function normalizeCommandError(cause: unknown, fallbackMessage: string): unknown
export function getPendingCommand(scope: string): PendingCommand | null
export function beginPendingCommand(scope: string, requestId: string, payload: Record<string, unknown>): PendingCommand
export function resolvePendingCommand(scope: string, requestId: string): void
export function clearPendingCommands(): void
export function rejectPendingCommand(scope: string, requestId: string, status: number): void
