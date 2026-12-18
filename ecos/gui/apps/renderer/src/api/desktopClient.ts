/**
 * SPI-15 Renderer Desktop Client Boundary.
 *
 * Preload passes pure DTOs across contextBridge (never Error subclasses).
 * Renderer unwraps DesktopResult<T> into values or typed DesktopClientError instances.
 */
export interface DesktopEcosErrorEnvelope {
  readonly schema_version: 1
  readonly occurrence_id: string
  readonly code: string
  readonly category: string
  readonly retryable: boolean
  readonly retry_mode: string
  readonly message: string
  readonly request_id?: string | null
}

export interface DesktopErrorDto {
  readonly code?: string
  readonly details?: unknown
  readonly ecos_error?: DesktopEcosErrorEnvelope
  readonly message: string
  readonly name: string
  readonly requestId?: string
  readonly retryable?: boolean
}

export type DesktopResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: DesktopErrorDto }

export class DesktopClientError extends Error {
  readonly code: string
  readonly requestId: string | null
  readonly retryable: boolean
  readonly details?: unknown
  readonly ecosError: DesktopEcosErrorEnvelope | null

  constructor(dto: DesktopErrorDto) {
    super(dto.message)
    this.name = dto.name || 'DesktopClientError'
    this.code = dto.code ?? dto.ecos_error?.code ?? 'DESKTOP_IPC_ERROR'
    this.requestId = dto.requestId ?? dto.ecos_error?.request_id ?? null
    this.retryable = dto.retryable ?? dto.ecos_error?.retryable ?? false
    this.details = dto.details
    this.ecosError = dto.ecos_error ?? null
  }
}

export function isDesktopErrorResult(
  value: unknown,
): value is { readonly ok: false; readonly error: DesktopErrorDto } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'ok' in value &&
    (value as { ok?: unknown }).ok === false &&
    'error' in value &&
    typeof (value as { error?: unknown }).error === 'object' &&
    (value as { error?: unknown }).error !== null &&
    typeof ((value as { error: { message?: unknown } }).error.message) === 'string'
  )
}

export function unwrapDesktop<T>(result: DesktopResult<T>): T {
  if (!result.ok) {
    throw new DesktopClientError(result.error)
  }
  return result.data
}

export function toDesktopClientError(error: unknown): DesktopClientError {
  if (error instanceof DesktopClientError) return error
  if (isDesktopErrorResult(error)) return new DesktopClientError(error.error)
  if (error instanceof Error) {
    const ext = error as Error & {
      code?: string
      details?: unknown
      ecos_error?: DesktopEcosErrorEnvelope
      requestId?: string
      retryable?: boolean
    }
    return new DesktopClientError({
      code: ext.code,
      details: ext.details,
      ecos_error: ext.ecos_error,
      message: error.message,
      name: error.name,
      requestId: ext.requestId,
      retryable: ext.retryable,
    })
  }
  return new DesktopClientError({
    code: 'DESKTOP_UNKNOWN_ERROR',
    message: String(error),
    name: 'DesktopClientError',
  })
}
