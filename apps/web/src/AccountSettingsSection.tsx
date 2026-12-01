import type { AuthUser, SessionItem } from '@firstwrite/shared';
import React, { useEffect, useRef, useState } from 'react';
import {
  AuthApiError,
  deleteAccount,
  fetchActiveSessions,
  logoutAllSessions,
  revokeSessionById,
} from './authApi.js';

export interface AccountSettingsSectionProps {
  user: AuthUser;
  csrfToken: string;
  onCsrfTokenChange: (token: string) => void;
  onSignOut: () => Promise<void>;
  onSignedOutLocally: (notice: string) => void;
  onSessionExpired: (message?: string) => void;
}

function formatDateLabel(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export function AccountSettingsSection({
  user,
  csrfToken,
  onCsrfTokenChange,
  onSignOut,
  onSignedOutLocally,
  onSessionExpired,
}: AccountSettingsSectionProps) {
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState<boolean>(false);
  const [accountNotice, setAccountNotice] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [isSigningOut, setIsSigningOut] = useState<boolean>(false);
  const [confirmLogoutAll, setConfirmLogoutAll] = useState<boolean>(false);
  const [isLoggingOutAll, setIsLoggingOutAll] = useState<boolean>(false);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);

  // Account deletion confirmation form state
  const [showDeleteForm, setShowDeleteForm] = useState<boolean>(false);
  const [deletePassword, setDeletePassword] = useState<string>('');
  const [showDeletePassword, setShowDeletePassword] = useState<boolean>(false);
  const [deletePasswordError, setDeletePasswordError] = useState<string | null>(null);
  const [deleteServerError, setDeleteServerError] = useState<string | null>(null);
  const [isDeletingAccount, setIsDeletingAccount] = useState<boolean>(false);
  const deletePasswordRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadSessions() {
      try {
        const result = await fetchActiveSessions();
        if (cancelled) return;
        if (result.csrfToken) {
          onCsrfTokenChange(result.csrfToken);
        }
        setSessions(result.sessions);
        setSessionsLoaded(true);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof AuthApiError && err.status === 401) {
          onSessionExpired('Your session has expired. Please sign in again.');
          return;
        }
        setSessionsLoaded(true);
      }
    }

    void loadSessions();
    return () => {
      cancelled = true;
    };
  }, [onCsrfTokenChange, onSessionExpired]);

  const handleSignOutClick = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    setAccountError(null);
    try {
      await onSignOut();
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Unable to sign out right now.');
      setIsSigningOut(false);
    }
  };

  const handleRevokeSession = async (session: SessionItem) => {
    if (revokingSessionId) return;
    setRevokingSessionId(session.id);
    setAccountError(null);
    setAccountNotice(null);
    try {
      await revokeSessionById(session.id, csrfToken);
      if (session.current) {
        onSignedOutLocally('You have been signed out of this session.');
        return;
      }
      setSessions((prev) => prev.filter((item) => item.id !== session.id));
      setAccountNotice('Session revoked.');
    } catch (err) {
      if (err instanceof AuthApiError && err.status === 401) {
        onSessionExpired('Your session has expired. Please sign in again.');
        return;
      }
      setAccountError(err instanceof Error ? err.message : 'Unable to revoke that session.');
    } finally {
      setRevokingSessionId(null);
    }
  };

  const handleLogoutAllConfirm = async () => {
    if (isLoggingOutAll) return;
    setIsLoggingOutAll(true);
    setAccountError(null);
    try {
      await logoutAllSessions(csrfToken);
      onSignedOutLocally('Signed out of all devices.');
    } catch (err) {
      if (err instanceof AuthApiError && err.status === 401) {
        onSessionExpired('Your session has expired. Please sign in again.');
        return;
      }
      setAccountError(err instanceof Error ? err.message : 'Unable to sign out of all sessions.');
      setIsLoggingOutAll(false);
    }
  };

  const handleDeleteAccountSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isDeletingAccount) return;

    setDeleteServerError(null);
    if (!deletePassword) {
      setDeletePasswordError('Please enter your current password to confirm account deletion.');
      deletePasswordRef.current?.focus();
      return;
    }

    setDeletePasswordError(null);
    setIsDeletingAccount(true);
    try {
      const result = await deleteAccount(deletePassword, csrfToken);
      onSignedOutLocally(
        `Your account is scheduled for permanent deletion on ${formatDateLabel(result.deletionHardDeleteAt)}. Sign back in before then to restore your journal.`,
      );
    } catch (err) {
      if (err instanceof AuthApiError && err.code === 'UNAUTHORIZED') {
        onSessionExpired('Your session has expired. Please sign in again.');
        return;
      }
      setDeleteServerError(
        err instanceof Error ? err.message : 'Unable to schedule account deletion.',
      );
      setIsDeletingAccount(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Account Overview & Sign Out */}
      <div className="rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">Account</h3>
            <p className="text-xs text-stone-700 dark:text-stone-300 font-mono">{user.email}</p>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span
                className={`text-xs px-2 py-0.5 rounded-full ${
                  user.emailVerified
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                }`}
              >
                {user.emailVerified ? 'Email verified' : 'Email unverified'}
              </span>
              <span className="text-xs text-stone-500 dark:text-stone-400">
                Timezone: <span className="font-mono">{user.timezone}</span>
              </span>
            </div>
          </div>

          <button
            type="button"
            disabled={isSigningOut}
            onClick={() => void handleSignOutClick()}
            className="min-h-[44px] px-4 py-2 rounded-lg border border-stone-300 dark:border-stone-700 text-xs font-medium text-stone-800 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-stone-900 dark:focus-visible:outline-stone-100"
          >
            {isSigningOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>

        {accountNotice && (
          <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">
            {accountNotice}
          </p>
        )}
        {accountError && (
          <p role="alert" className="text-xs text-red-700 dark:text-red-400">
            {accountError}
          </p>
        )}
      </div>

      {/* Active Sessions */}
      <div className="rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">
              Active Sessions
            </h3>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
              Devices currently signed in to your Morning Pages account.
            </p>
          </div>

          {!confirmLogoutAll ? (
            <button
              type="button"
              onClick={() => setConfirmLogoutAll(true)}
              className="px-3 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 text-xs font-medium text-stone-800 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800"
            >
              Log out everywhere
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isLoggingOutAll}
                onClick={() => void handleLogoutAllConfirm()}
                className="px-3 py-1.5 rounded-lg bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 text-xs font-medium disabled:opacity-60"
              >
                {isLoggingOutAll ? 'Signing out…' : 'Confirm log out everywhere'}
              </button>
              <button
                type="button"
                disabled={isLoggingOutAll}
                onClick={() => setConfirmLogoutAll(false)}
                className="px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 text-xs"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {!sessionsLoaded ? (
          <p className="text-xs text-stone-500">Loading active sessions…</p>
        ) : sessions.length === 0 ? (
          <p className="text-xs text-stone-500">No active sessions reported.</p>
        ) : (
          <ul className="divide-y divide-stone-200 dark:divide-stone-800">
            {sessions.map((session) => (
              <li
                key={session.id}
                className="py-2.5 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-medium text-stone-800 dark:text-stone-200 truncate">
                      {session.userAgent || 'Browser session'}
                    </p>
                    {session.current && (
                      <span className="shrink-0 px-2 py-0.5 rounded-full bg-stone-200 dark:bg-stone-800 text-stone-700 dark:text-stone-300 text-[11px]">
                        Current
                      </span>
                    )}
                  </div>
                  <p className="text-stone-500 dark:text-stone-400">
                    Signed in {formatDateLabel(session.createdAt)}
                    {session.ip ? ` · ${session.ip}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={revokingSessionId === session.id}
                  onClick={() => void handleRevokeSession(session)}
                  className="px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-60 shrink-0"
                >
                  {revokingSessionId === session.id ? 'Revoking…' : 'Revoke'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Delete Account (14-day grace period with password re-entry confirmation) */}
      <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-stone-900 p-5 space-y-4">
        <div>
          <h3
            id="delete-account-heading"
            className="text-sm font-medium text-red-900 dark:text-red-300"
          >
            Delete Account
          </h3>
          <p className="text-xs text-stone-600 dark:text-stone-400 mt-1">
            Deleting your account immediately signs out all devices and schedules permanent deletion
            of your journal after a 14-day grace period. You can cancel deletion by signing back in
            during those 14 days.
          </p>
        </div>

        {!showDeleteForm ? (
          <button
            type="button"
            onClick={() => {
              setShowDeleteForm(true);
              setDeletePassword('');
              setDeletePasswordError(null);
              setDeleteServerError(null);
            }}
            className="px-3.5 py-2 rounded-lg border border-red-300 dark:border-red-800 text-xs font-medium text-red-800 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40"
          >
            Delete account
          </button>
        ) : (
          <form
            method="post"
            action="/api/account"
            aria-labelledby="delete-account-heading"
            noValidate
            onSubmit={(e) => void handleDeleteAccountSubmit(e)}
            className="space-y-3 pt-2 border-t border-stone-200 dark:border-stone-800"
          >
            {deleteServerError && (
              <p role="alert" className="text-xs text-red-700 dark:text-red-400">
                <span role="img" aria-label="Error" className="font-bold mr-1">
                  !
                </span>
                {deleteServerError}
              </p>
            )}

            <div className="auth-field flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="delete-account-password"
                  className="text-xs font-medium text-stone-900 dark:text-stone-100"
                >
                  Confirm your password <span aria-hidden="true">*</span>
                </label>
                <button
                  type="button"
                  aria-pressed={showDeletePassword}
                  aria-label={showDeletePassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowDeletePassword((prev) => !prev)}
                  className="text-xs underline text-stone-600 dark:text-stone-400"
                >
                  {showDeletePassword ? 'Hide password' : 'Show password'}
                </button>
              </div>
              <input
                ref={deletePasswordRef}
                id="delete-account-password"
                name="password"
                type={showDeletePassword ? 'text' : 'password'}
                autoComplete="current-password"
                enterKeyHint="done"
                required
                value={deletePassword}
                onChange={(e) => {
                  setDeletePassword(e.target.value);
                  setDeleteServerError(null);
                  if (deletePasswordError && e.target.value.length > 0) {
                    setDeletePasswordError(null);
                  }
                }}
                aria-invalid={deletePasswordError ? 'true' : 'false'}
                aria-describedby={deletePasswordError ? 'delete-account-password-error' : undefined}
                className={`auth-input w-full rounded-lg border border-stone-400 dark:border-stone-600 bg-transparent px-3 py-2 text-sm text-stone-900 dark:text-stone-100 ${
                  deletePasswordError ? 'user-invalid-fallback' : ''
                }`}
              />
              {deletePasswordError && (
                <p
                  id="delete-account-password-error"
                  className="text-xs text-red-700 dark:text-red-400"
                >
                  <span role="img" aria-label="Error" className="font-bold mr-1">
                    !
                  </span>
                  {deletePasswordError}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={isDeletingAccount}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-red-700 text-white text-xs font-medium hover:bg-red-800 disabled:opacity-60"
              >
                {isDeletingAccount ? 'Scheduling deletion…' : 'Confirm account deletion'}
              </button>
              <button
                type="button"
                disabled={isDeletingAccount}
                onClick={() => {
                  setShowDeleteForm(false);
                  setDeletePassword('');
                  setDeletePasswordError(null);
                  setDeleteServerError(null);
                }}
                className="min-h-[44px] px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-700 text-xs"
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
