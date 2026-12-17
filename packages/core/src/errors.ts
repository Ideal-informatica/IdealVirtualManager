export type IvmErrorCode =
  | 'AUTHENTICATION'
  | 'PERMISSION'
  | 'TLS_TRUST'
  | 'UNSUPPORTED_OPERATION'
  | 'VERSION_MISMATCH'
  | 'TIMEOUT'
  | 'PROVIDER_UNAVAILABLE'
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'SECRET_STORAGE_UNAVAILABLE'
  | 'NOT_IMPLEMENTED';

export class IvmError extends Error {
  readonly code: IvmErrorCode;
  constructor(code: IvmErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export class AuthenticationError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('AUTHENTICATION', message, options); }
}
export class PermissionError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('PERMISSION', message, options); }
}
export class TlsTrustError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('TLS_TRUST', message, options); }
}
export class UnsupportedOperationError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('UNSUPPORTED_OPERATION', message, options); }
}
export class VersionMismatchError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('VERSION_MISMATCH', message, options); }
}
export class TimeoutError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('TIMEOUT', message, options); }
}
export class ProviderUnavailableError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('PROVIDER_UNAVAILABLE', message, options); }
}
export class ValidationError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('VALIDATION', message, options); }
}
export class NotFoundError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('NOT_FOUND', message, options); }
}
export class SecretStorageUnavailableError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('SECRET_STORAGE_UNAVAILABLE', message, options); }
}
export class NotImplementedError extends IvmError {
  constructor(message: string, options?: { cause?: unknown }) { super('NOT_IMPLEMENTED', message, options); }
}
