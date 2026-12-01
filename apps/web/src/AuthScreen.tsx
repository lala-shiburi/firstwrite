import { passwordSchema, type AuthUser } from '@firstwrite/shared';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AuthApiError,
  isAccountDeletionPendingDetails,
  loginUser,
  registerUser,
  requestPasswordReset,
  resetPassword,
  verifyEmailToken,
  type AccountDeletionPendingDetails,
  type AuthSessionResult,
} from './authApi.js';

export type AuthMode = 'login' | 'register' | 'forgot-password' | 'reset-password' | 'verify-email';

export interface AuthScreenProps {
  initialMode?: AuthMode;
  initialToken?: string | null;
  initialNotice?: string | null;
  timezone: string;
  isOffline?: boolean;
  onAuthenticated: (session: AuthSessionResult) => void;
  onEmailVerified?: (user: AuthUser | null) => void;
  onClearUrlRoute?: () => void;
}

function supportsUserInvalidSelector(): boolean {
  try {
    return (
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('selector(:user-invalid)')
    );
  } catch {
    return false;
  }
}

function validateEmailValue(value: string, inputEl: HTMLInputElement | null): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return 'Please enter your email address.';
  }
  if (inputEl && inputEl.validity.typeMismatch) {
    return 'Enter an email address in the format you@example.com.';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return 'Enter an email address in the format you@example.com.';
  }
  return null;
}

function validateNewPasswordValue(value: string): string | null {
  if (!value) {
    return 'Please choose a password of at least 10 characters.';
  }
  const parsed = passwordSchema.safeParse(value);
  if (!parsed.success) {
    return (
      parsed.error.issues[0]?.message ?? 'Password does not meet all the requirements listed above.'
    );
  }
  return null;
}

function validateLoginPasswordValue(value: string): string | null {
  if (!value) {
    return 'Please enter your password.';
  }
  return null;
}

function formatReadableDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export function AuthScreen({
  initialMode = 'login',
  initialToken = null,
  initialNotice = null,
  timezone,
  isOffline = false,
  onAuthenticated,
  onEmailVerified,
  onClearUrlRoute,
}: AuthScreenProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  // Field-level interaction & error tracking (shown only after blur or submit attempt)
  const [emailTouched, setEmailTouched] = useState<boolean>(false);
  const [emailEdited, setEmailEdited] = useState<boolean>(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  const [passwordTouched, setPasswordTouched] = useState<boolean>(false);
  const [passwordEdited, setPasswordEdited] = useState<boolean>(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // Form-level server errors, notices, and submission state
  const [serverError, setServerError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(initialNotice);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [pendingDeletion, setPendingDeletion] = useState<AccountDeletionPendingDetails | null>(
    null,
  );
  const [resetRequestedMessage, setResetRequestedMessage] = useState<string | null>(null);

  // Email verification route state
  const [verifyState, setVerifyState] = useState<'idle' | 'verifying' | 'verified' | 'error'>(
    initialMode === 'verify-email' ? 'verifying' : 'idle',
  );
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);
  const verifiedTokenAttemptedRef = useRef<string | null>(null);

  // Polite live region for delayed blur validation announcements
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const useFallbackClasses = !supportsUserInvalidSelector();

  useEffect(() => {
    setNotice(initialNotice);
  }, [initialNotice]);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  const announceFieldError = useCallback((fieldLabel: string, message: string) => {
    if (announceTimerRef.current !== null) {
      clearTimeout(announceTimerRef.current);
    }
    setLiveAnnouncement('');
    // Wait briefly so screen readers finish announcing the next focused control first
    announceTimerRef.current = setTimeout(() => {
      setLiveAnnouncement(`${fieldLabel}: Error: ${message}`);
    }, 500);
  }, []);

  const clearAnnouncement = useCallback(() => {
    if (announceTimerRef.current !== null) {
      clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
    }
    setLiveAnnouncement('');
  }, []);

  const switchMode = useCallback(
    (nextMode: AuthMode, nextNotice: string | null = null) => {
      setMode(nextMode);
      setPassword('');
      setShowPassword(false);
      setEmailTouched(false);
      setEmailEdited(false);
      setEmailError(null);
      setPasswordTouched(false);
      setPasswordEdited(false);
      setPasswordError(null);
      setServerError(null);
      setPendingDeletion(null);
      setResetRequestedMessage(null);
      setNotice(nextNotice);
      clearAnnouncement();
      if (emailInputRef.current) emailInputRef.current.setCustomValidity('');
      if (passwordInputRef.current) passwordInputRef.current.setCustomValidity('');
      if (nextMode !== 'verify-email' && nextMode !== 'reset-password') {
        onClearUrlRoute?.();
      }
      // Move focus to the new view's heading after render
      setTimeout(() => {
        headingRef.current?.focus();
      }, 0);
    },
    [clearAnnouncement, onClearUrlRoute],
  );

  // Automatic verification when opened via /verify-email?token=... (guarded against StrictMode double-invoke)
  useEffect(() => {
    if (mode !== 'verify-email') return;
    if (!initialToken || initialToken.trim().length === 0) {
      setVerifyState('error');
      setVerifyMessage('This verification link is missing its token. Please check your email.');
      return;
    }
    if (verifiedTokenAttemptedRef.current === initialToken) {
      return;
    }
    verifiedTokenAttemptedRef.current = initialToken;

    let cancelled = false;
    setVerifyState('verifying');
    setVerifyMessage(null);

    void verifyEmailToken(initialToken)
      .then((result) => {
        if (cancelled) return;
        setVerifyState('verified');
        setVerifyMessage('Your email address has been verified.');
        onEmailVerified?.(result.user);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setVerifyState('error');
        setVerifyMessage(
          err instanceof Error
            ? err.message
            : 'Verification link is invalid, expired, or has already been used.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [mode, initialToken, onEmailVerified]);

  const isNewPasswordMode = mode === 'register' || mode === 'reset-password';

  const handleEmailChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    setEmail(next);
    setEmailEdited(true);
    setServerError(null);
    setPendingDeletion(null);
    e.target.setCustomValidity('');

    // Clear error on input as soon as the value becomes valid
    if (emailError) {
      const err = validateEmailValue(next, e.target);
      if (!err) {
        setEmailError(null);
        clearAnnouncement();
      }
    }
  };

  const handleEmailBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    if (!emailEdited && !emailTouched) return;
    setEmailTouched(true);
    const err = validateEmailValue(e.target.value, e.target);
    e.target.setCustomValidity(err ?? '');
    setEmailError(err);
    if (err) {
      announceFieldError('Email address', err);
    }
  };

  const handlePasswordChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    setPassword(next);
    setPasswordEdited(true);
    setServerError(null);
    setPendingDeletion(null);
    e.target.setCustomValidity('');

    if (passwordError) {
      const err = isNewPasswordMode
        ? validateNewPasswordValue(next)
        : validateLoginPasswordValue(next);
      if (!err) {
        setPasswordError(null);
        clearAnnouncement();
      }
    }
  };

  const handlePasswordBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    if (!passwordEdited && !passwordTouched) return;
    setPasswordTouched(true);
    const err = isNewPasswordMode
      ? validateNewPasswordValue(e.target.value)
      : validateLoginPasswordValue(e.target.value);
    e.target.setCustomValidity(err ?? '');
    setPasswordError(err);
    if (err) {
      announceFieldError(isNewPasswordMode ? 'New password' : 'Password', err);
    }
  };

  const handleLoginSubmit = async (cancelDeletion = false) => {
    setServerError(null);
    const nextEmailErr = validateEmailValue(email, emailInputRef.current);
    const nextPasswordErr = validateLoginPasswordValue(password);

    setEmailTouched(true);
    setPasswordTouched(true);
    if (emailInputRef.current) emailInputRef.current.setCustomValidity(nextEmailErr ?? '');
    if (passwordInputRef.current) passwordInputRef.current.setCustomValidity(nextPasswordErr ?? '');
    setEmailError(nextEmailErr);
    setPasswordError(nextPasswordErr);

    if (nextEmailErr) {
      emailInputRef.current?.focus();
      return;
    }
    if (nextPasswordErr) {
      passwordInputRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const session = await loginUser({
        email: email.trim(),
        password,
        ...(cancelDeletion ? { cancelDeletion: true } : {}),
      });
      setPendingDeletion(null);
      onAuthenticated(session);
    } catch (err) {
      if (
        err instanceof AuthApiError &&
        err.code === 'ACCOUNT_DELETION_PENDING' &&
        isAccountDeletionPendingDetails(err.details)
      ) {
        setPendingDeletion(err.details);
        setServerError(null);
      } else if (err instanceof AuthApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to reach the server. Please check your connection and try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegisterSubmit = async () => {
    setServerError(null);
    const nextEmailErr = validateEmailValue(email, emailInputRef.current);
    const nextPasswordErr = validateNewPasswordValue(password);

    setEmailTouched(true);
    setPasswordTouched(true);
    if (emailInputRef.current) emailInputRef.current.setCustomValidity(nextEmailErr ?? '');
    if (passwordInputRef.current) passwordInputRef.current.setCustomValidity(nextPasswordErr ?? '');
    setEmailError(nextEmailErr);
    setPasswordError(nextPasswordErr);

    if (nextEmailErr) {
      emailInputRef.current?.focus();
      return;
    }
    if (nextPasswordErr) {
      passwordInputRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const session = await registerUser({
        email: email.trim(),
        password,
        timezone,
      });
      onAuthenticated(session);
    } catch (err) {
      if (err instanceof AuthApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to reach the server. Please check your connection and try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleForgotPasswordSubmit = async () => {
    setServerError(null);
    const nextEmailErr = validateEmailValue(email, emailInputRef.current);
    setEmailTouched(true);
    if (emailInputRef.current) emailInputRef.current.setCustomValidity(nextEmailErr ?? '');
    setEmailError(nextEmailErr);

    if (nextEmailErr) {
      emailInputRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await requestPasswordReset(email.trim());
      setResetRequestedMessage(result.message);
    } catch (err) {
      if (err instanceof AuthApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to reach the server. Please check your connection and try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetPasswordSubmit = async () => {
    setServerError(null);
    if (!initialToken || initialToken.trim().length === 0) {
      setServerError('This password reset link is missing its token. Please request a new one.');
      return;
    }

    const nextPasswordErr = validateNewPasswordValue(password);
    setPasswordTouched(true);
    if (passwordInputRef.current) passwordInputRef.current.setCustomValidity(nextPasswordErr ?? '');
    setPasswordError(nextPasswordErr);

    if (nextPasswordErr) {
      passwordInputRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      await resetPassword({ token: initialToken, password });
      onClearUrlRoute?.();
      switchMode(
        'login',
        'Your password has been updated and all other sessions were signed out. Please sign in with your new password.',
      );
    } catch (err) {
      if (err instanceof AuthApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to reach the server. Please check your connection and try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (mode === 'login') {
      void handleLoginSubmit(false);
    } else if (mode === 'register') {
      void handleRegisterSubmit();
    } else if (mode === 'forgot-password') {
      void handleForgotPasswordSubmit();
    } else if (mode === 'reset-password') {
      void handleResetPasswordSubmit();
    }
  };

  const formAction =
    mode === 'register'
      ? '/api/auth/register'
      : mode === 'forgot-password'
        ? '/api/auth/request-reset'
        : mode === 'reset-password'
          ? '/api/auth/reset-password'
          : '/api/auth/login';

  const headingText =
    mode === 'register'
      ? 'Create your account'
      : mode === 'forgot-password'
        ? 'Reset your password'
        : mode === 'reset-password'
          ? 'Choose a new password'
          : mode === 'verify-email'
            ? 'Verify your email'
            : 'Sign in to Morning Pages';

  const emailFallbackClass = emailError
    ? 'user-invalid-fallback'
    : useFallbackClasses && emailTouched && email.trim().length > 0
      ? 'user-valid-fallback'
      : '';

  const passwordFallbackClass = passwordError
    ? 'user-invalid-fallback'
    : useFallbackClasses && passwordTouched && password.length > 0
      ? 'user-valid-fallback'
      : '';

  return (
    <div className="min-h-screen bg-[#faf8f5] dark:bg-stone-950 text-stone-900 dark:text-stone-100 flex flex-col px-4 py-8 sm:py-12">
      <div className="visually-hidden" aria-live="polite" role="status">
        {liveAnnouncement}
      </div>

      <main className="w-full max-w-md mx-auto space-y-6">
        <header className="space-y-1">
          <p className="text-sm font-serif text-stone-600 dark:text-stone-400">Morning Pages</p>
          <h1
            id="auth-heading"
            ref={headingRef}
            tabIndex={-1}
            className="text-2xl font-serif tracking-tight text-stone-900 dark:text-stone-100 focus:outline-none"
          >
            {headingText}
          </h1>
        </header>

        {isOffline && (
          <div
            role="status"
            className="rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
          >
            You appear to be offline. Reconnect to sign in or create an account.
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200"
          >
            {notice}
          </div>
        )}

        {serverError && (
          <div
            role="alert"
            className="rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-900 dark:text-red-200"
          >
            <span role="img" aria-label="Error" className="font-bold mr-1.5">
              !
            </span>
            {serverError}
          </div>
        )}

        {/* Account pending deletion recovery prompt */}
        {pendingDeletion && mode === 'login' && (
          <section
            role="alert"
            aria-label="Account deletion pending"
            className="rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/50 p-4 space-y-3 text-sm text-amber-950 dark:text-amber-100"
          >
            <p className="font-medium">Your account is scheduled for deletion</p>
            <p className="text-xs leading-relaxed">
              Permanent deletion is scheduled for{' '}
              <strong>{formatReadableDate(pendingDeletion.deletionHardDeleteAt)}</strong>. You can
              cancel deletion and restore full access to your journal now.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => void handleLoginSubmit(true)}
                className="min-h-[48px] px-4 py-2 rounded-lg bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 text-sm font-medium disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 dark:focus-visible:outline-stone-100"
              >
                {isSubmitting ? 'Restoring account…' : 'Restore account & sign in'}
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setPendingDeletion(null)}
                className="min-h-[48px] px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-700 text-sm"
              >
                Cancel
              </button>
            </div>
          </section>
        )}

        {/* Verify email flow */}
        {mode === 'verify-email' ? (
          <section
            aria-label="Email verification status"
            className="rounded-2xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-6 space-y-4 shadow-sm"
          >
            {verifyState === 'verifying' && (
              <p role="status" className="text-sm text-stone-700 dark:text-stone-300">
                Verifying your email address…
              </p>
            )}
            {verifyState === 'verified' && (
              <div className="space-y-4">
                <p role="status" className="text-sm text-emerald-800 dark:text-emerald-300">
                  {verifyMessage ?? 'Your email address has been verified.'}
                </p>
                <button
                  type="button"
                  onClick={() =>
                    switchMode('login', 'Email verified. Sign in to open your journal.')
                  }
                  className="w-full min-h-[48px] px-4 py-2.5 rounded-lg bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 dark:focus-visible:outline-stone-100"
                >
                  Continue to sign in
                </button>
              </div>
            )}
            {verifyState === 'error' && (
              <div className="space-y-4">
                <p role="alert" className="text-sm text-red-800 dark:text-red-300">
                  {verifyMessage ??
                    'Verification link is invalid, expired, or has already been used.'}
                </p>
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="w-full min-h-[48px] px-4 py-2.5 rounded-lg bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 text-sm font-medium"
                >
                  Back to sign in
                </button>
              </div>
            )}
          </section>
        ) : (
          <div className="rounded-2xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-6 shadow-sm space-y-5">
            {resetRequestedMessage && mode === 'forgot-password' ? (
              <div className="space-y-4">
                <p role="status" className="text-sm text-stone-800 dark:text-stone-200">
                  {resetRequestedMessage}
                </p>
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="w-full min-h-[48px] px-4 py-2.5 rounded-lg bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 text-sm font-medium"
                >
                  Back to sign in
                </button>
              </div>
            ) : (
              <form
                method="post"
                action={formAction}
                aria-labelledby="auth-heading"
                noValidate
                onSubmit={handleFormSubmit}
                className="space-y-5"
              >
                {mode !== 'reset-password' && (
                  <div className="auth-field flex flex-col gap-1">
                    <label
                      htmlFor="auth-email"
                      className="text-sm font-medium text-stone-900 dark:text-stone-100"
                    >
                      Email address <span aria-hidden="true">*</span>
                    </label>
                    <span
                      id="auth-email-hint"
                      className="text-xs text-stone-600 dark:text-stone-400"
                    >
                      Format: you@example.com
                    </span>
                    <input
                      ref={emailInputRef}
                      id="auth-email"
                      name="email"
                      type="email"
                      autoComplete="username"
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="none"
                      enterKeyHint={mode === 'forgot-password' ? 'done' : 'next'}
                      required
                      maxLength={255}
                      value={email}
                      onChange={handleEmailChange}
                      onBlur={handleEmailBlur}
                      aria-invalid={emailError ? 'true' : 'false'}
                      aria-describedby={
                        emailError ? 'auth-email-hint auth-email-error' : 'auth-email-hint'
                      }
                      className={`auth-input w-full rounded-lg border border-stone-400 dark:border-stone-600 bg-transparent px-3.5 py-2.5 text-stone-900 dark:text-stone-100 ${emailFallbackClass}`}
                    />
                    {emailError && (
                      <div
                        id="auth-email-error"
                        className="text-xs text-red-700 dark:text-red-400 mt-0.5"
                      >
                        <span role="img" aria-label="Error" className="font-bold mr-1">
                          !
                        </span>
                        {emailError}
                      </div>
                    )}
                  </div>
                )}

                {mode !== 'forgot-password' && (
                  <div className="auth-field flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={isNewPasswordMode ? 'new-password' : 'current-password'}
                        className="text-sm font-medium text-stone-900 dark:text-stone-100"
                      >
                        {isNewPasswordMode ? 'New password' : 'Password'}{' '}
                        <span aria-hidden="true">*</span>
                      </label>
                      <button
                        type="button"
                        aria-pressed={showPassword}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        aria-describedby="password-toggle-warning"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="text-xs font-medium text-stone-700 dark:text-stone-300 underline px-2 py-1 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-stone-900 dark:focus-visible:outline-stone-100"
                      >
                        {showPassword ? 'Hide password' : 'Show password'}
                      </button>
                      <span id="password-toggle-warning" className="visually-hidden">
                        Warning: this will display your password on the screen.
                      </span>
                    </div>

                    {isNewPasswordMode && (
                      <ul
                        id="password-rules"
                        className="auth-rules-list text-xs text-stone-600 dark:text-stone-400 list-disc pl-5 space-y-0.5"
                      >
                        <li>At least 10 characters</li>
                        <li>Avoid common or repeated passwords</li>
                      </ul>
                    )}

                    <input
                      ref={passwordInputRef}
                      id={isNewPasswordMode ? 'new-password' : 'current-password'}
                      name={isNewPasswordMode ? 'new-password' : 'password'}
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={isNewPasswordMode ? 'new-password' : 'current-password'}
                      enterKeyHint="done"
                      required
                      minLength={isNewPasswordMode ? 10 : 1}
                      maxLength={200}
                      value={password}
                      onChange={handlePasswordChange}
                      onBlur={handlePasswordBlur}
                      aria-invalid={passwordError ? 'true' : 'false'}
                      aria-describedby={
                        [
                          isNewPasswordMode ? 'password-rules' : null,
                          passwordError ? 'auth-password-error' : null,
                        ]
                          .filter(Boolean)
                          .join(' ') || undefined
                      }
                      className={`auth-input w-full rounded-lg border border-stone-400 dark:border-stone-600 bg-transparent px-3.5 py-2.5 text-stone-900 dark:text-stone-100 ${passwordFallbackClass}`}
                    />
                    {passwordError && (
                      <div
                        id="auth-password-error"
                        className="text-xs text-red-700 dark:text-red-400 mt-0.5"
                      >
                        <span role="img" aria-label="Error" className="font-bold mr-1">
                          !
                        </span>
                        {passwordError}
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full min-h-[48px] px-4 py-2.5 rounded-lg bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 text-sm font-medium hover:bg-stone-800 dark:hover:bg-stone-200 disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 dark:focus-visible:outline-stone-100"
                >
                  {mode === 'login'
                    ? isSubmitting
                      ? 'Signing in…'
                      : 'Sign in'
                    : mode === 'register'
                      ? isSubmitting
                        ? 'Creating account…'
                        : 'Create account'
                      : mode === 'forgot-password'
                        ? isSubmitting
                          ? 'Sending reset link…'
                          : 'Send reset link'
                        : isSubmitting
                          ? 'Updating password…'
                          : 'Reset password'}
                </button>
              </form>
            )}

            {/* Secondary navigation links placed below primary controls so mobile keyboards don't obstruct submit */}
            <div className="pt-3 border-t border-stone-200 dark:border-stone-800 flex flex-col gap-2 text-sm text-stone-700 dark:text-stone-300">
              {mode === 'login' && (
                <>
                  <button
                    type="button"
                    onClick={() => switchMode('forgot-password')}
                    className="text-left underline hover:text-stone-950 dark:hover:text-stone-100 py-1 w-fit"
                  >
                    Forgot password?
                  </button>
                  <p className="text-xs text-stone-600 dark:text-stone-400">
                    New to Morning Pages?{' '}
                    <button
                      type="button"
                      onClick={() => switchMode('register')}
                      className="underline font-medium text-stone-900 dark:text-stone-100"
                    >
                      Create an account
                    </button>
                  </p>
                </>
              )}

              {mode === 'register' && (
                <>
                  <p className="text-xs text-stone-600 dark:text-stone-400">
                    Dates will use your detected local timezone (
                    <span className="font-mono">{timezone}</span>).
                  </p>
                  <p className="text-xs text-stone-600 dark:text-stone-400">
                    Already have an account?{' '}
                    <button
                      type="button"
                      onClick={() => switchMode('login')}
                      className="underline font-medium text-stone-900 dark:text-stone-100"
                    >
                      Sign in
                    </button>
                  </p>
                </>
              )}

              {(mode === 'forgot-password' || mode === 'reset-password') &&
                !resetRequestedMessage && (
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="text-left underline hover:text-stone-950 dark:hover:text-stone-100 py-1 w-fit text-xs"
                  >
                    Back to sign in
                  </button>
                )}
            </div>
          </div>
        )}

        <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
          Your entries are encrypted before storage. Write one private page each morning.
        </p>
      </main>
    </div>
  );
}
