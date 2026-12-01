import {
  authUserSchema,
  type ApiErrorResponse,
  type AuthUser,
  type LoginRequest,
  type RegisterRequest,
  type ResetPasswordRequest,
  type SessionItem,
} from '@firstwrite/shared';

const CACHED_USER_STORAGE_KEY = 'firstwrite.auth.user.v1';

export class AuthApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AuthApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface AuthSessionResult {
  user: AuthUser;
  csrfToken: string;
}

export interface AccountDeletionPendingDetails {
  deletionScheduledAt: string;
  deletionHardDeleteAt: string;
  canCancelDeletion: boolean;
}

export interface DeleteAccountResult {
  status: 'ok';
  deletionScheduledAt: string;
  deletionHardDeleteAt: string;
}

export function isAccountDeletionPendingDetails(
  details: unknown,
): details is AccountDeletionPendingDetails {
  if (typeof details !== 'object' || details === null) return false;
  const candidate = details as Record<string, unknown>;
  return (
    typeof candidate.deletionScheduledAt === 'string' &&
    typeof candidate.deletionHardDeleteAt === 'string' &&
    candidate.canCancelDeletion === true
  );
}

async function parseErrorResponse(res: Response, fallbackMessage: string): Promise<AuthApiError> {
  try {
    const body = (await res.json()) as Partial<ApiErrorResponse>;
    if (body?.error && typeof body.error.message === 'string') {
      return new AuthApiError(
        res.status,
        typeof body.error.code === 'string' ? body.error.code : 'REQUEST_FAILED',
        body.error.message,
        body.error.details,
      );
    }
  } catch {
    // Non-JSON error body
  }
  return new AuthApiError(res.status, 'REQUEST_FAILED', fallbackMessage);
}

function extractCsrfToken(res: Response, bodyToken: unknown): string {
  const headerToken = res.headers.get('X-CSRF-Token');
  if (headerToken) return headerToken;
  if (typeof bodyToken === 'string') return bodyToken;
  return '';
}

export async function fetchCurrentSession(): Promise<AuthSessionResult | null> {
  const res = await fetch('/api/auth/me', {
    method: 'GET',
    credentials: 'include',
  });

  if (res.status === 401) {
    return null;
  }

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Unable to verify your session right now.');
  }

  const data = (await res.json()) as { user?: unknown; csrfToken?: unknown };
  const parsedUser = authUserSchema.safeParse(data.user);
  if (!parsedUser.success) {
    throw new AuthApiError(500, 'INVALID_RESPONSE', 'Unexpected session response from server.');
  }

  return {
    user: parsedUser.data,
    csrfToken: extractCsrfToken(res, data.csrfToken),
  };
}

export async function loginUser(payload: LoginRequest): Promise<AuthSessionResult> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Sign in failed. Please check your email and password.');
  }

  const data = (await res.json()) as { user: AuthUser; csrfToken?: string };
  return {
    user: data.user,
    csrfToken: extractCsrfToken(res, data.csrfToken),
  };
}

export async function registerUser(payload: RegisterRequest): Promise<AuthSessionResult> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Unable to create your account. Please try again.');
  }

  const data = (await res.json()) as { user: AuthUser; csrfToken?: string };
  return {
    user: data.user,
    csrfToken: extractCsrfToken(res, data.csrfToken),
  };
}

export async function logoutUser(csrfToken: string): Promise<void> {
  const res = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'X-CSRF-Token': csrfToken,
    },
  });

  if (!res.ok && res.status !== 401) {
    throw await parseErrorResponse(res, 'Unable to sign out cleanly.');
  }
}

export async function verifyEmailToken(
  token: string,
): Promise<{ status: 'ok'; user: AuthUser | null }> {
  const res = await fetch('/api/auth/verify-email', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ token }),
  });

  if (!res.ok) {
    throw await parseErrorResponse(
      res,
      'Verification link is invalid, expired, or has already been used.',
    );
  }

  const data = (await res.json()) as { status: 'ok'; user?: AuthUser | null };
  return {
    status: 'ok',
    user: data.user ?? null,
  };
}

export async function requestPasswordReset(
  email: string,
): Promise<{ status: 'ok'; message: string }> {
  const res = await fetch('/api/auth/request-reset', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email }),
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Unable to request a password reset right now.');
  }

  const data = (await res.json()) as { status: 'ok'; message?: string };
  return {
    status: 'ok',
    message:
      data.message ??
      'If an account exists for that email address, password reset instructions have been sent.',
  };
}

export async function resetPassword(payload: ResetPasswordRequest): Promise<void> {
  const res = await fetch('/api/auth/reset-password', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw await parseErrorResponse(
      res,
      'Password reset link is invalid, expired, or has already been used.',
    );
  }
}

export async function fetchActiveSessions(): Promise<{
  sessions: SessionItem[];
  csrfToken: string | null;
}> {
  const res = await fetch('/api/auth/sessions', {
    method: 'GET',
    credentials: 'include',
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Unable to load active sessions.');
  }

  const data = (await res.json()) as { sessions?: SessionItem[] };
  return {
    sessions: Array.isArray(data.sessions) ? data.sessions : [],
    csrfToken: res.headers.get('X-CSRF-Token'),
  };
}

export async function revokeSessionById(sessionId: string, csrfToken: string): Promise<void> {
  const res = await fetch(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: {
      'X-CSRF-Token': csrfToken,
    },
  });

  if (!res.ok && res.status !== 401) {
    throw await parseErrorResponse(res, 'Unable to revoke that session.');
  }
}

export async function logoutAllSessions(csrfToken: string): Promise<void> {
  const res = await fetch('/api/auth/logout-all', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'X-CSRF-Token': csrfToken,
    },
  });

  if (!res.ok && res.status !== 401) {
    throw await parseErrorResponse(res, 'Unable to sign out of all sessions.');
  }
}

export async function deleteAccount(
  password: string,
  csrfToken: string,
): Promise<DeleteAccountResult> {
  const res = await fetch('/api/account', {
    method: 'DELETE',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ password }),
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Unable to schedule account deletion.');
  }

  return (await res.json()) as DeleteAccountResult;
}

/**
 * Stores non-sensitive AuthUser metadata (never tokens, passwords, or journal text)
 * so an installed PWA opened offline can still access locally queued drafts and re-verify on reconnect.
 */
export function readCachedUserProfile(): AuthUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CACHED_USER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = authUserSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      window.localStorage.removeItem(CACHED_USER_STORAGE_KEY);
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeCachedUserProfile(user: AuthUser): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CACHED_USER_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function clearCachedUserProfile(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CACHED_USER_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
