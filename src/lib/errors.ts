import { Errors } from 'incur'

export type AppErrorCode =
  // Addresses, names and input
  | 'INVALID_TARGET'
  | 'ENS_NOT_FOUND'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'DUPLICATE'
  | 'AMBIGUOUS'
  | 'NO_ACCOUNT'
  | 'NO_WALLETS'
  | 'TTY_REQUIRED'
  // The chain
  | 'CHAIN_MISMATCH'
  | 'UNSUPPORTED_CHAIN'
  | 'RPC_ERROR'
  | 'INSUFFICIENT_FUNDS'
  | 'NOT_OWNER'
  | 'TX_REVERTED'
  // Prices
  | 'PRICE_UNAVAILABLE'
  | 'PROOF_FAILED'
  // Swaps and the ETHmetal API
  | 'NO_ROUTE'
  | 'API_NOT_CONFIGURED'
  | 'API_ERROR'
  // Storage
  | 'STORAGE_ERROR'
  | 'DATABASE_TOO_NEW'

/**
 * An expected failure with a stable code that agents can branch on.
 * It extends IncurError, so a command can just throw it and incur renders the
 * error envelope (code, message, retryable) and exits non-zero.
 */
export class AppError extends Errors.IncurError {
  override name = 'AppError'
  declare code: AppErrorCode

  constructor(code: AppErrorCode, message: string, options: { retryable?: boolean; hint?: string } = {}) {
    super({ code, message, ...options })
  }
}
