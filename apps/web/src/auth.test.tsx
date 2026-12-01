// @vitest-environment jsdom
import type { AuthUser } from '@firstwrite/shared';
import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { clearCachedUserProfile, writeCachedUserProfile } from './authApi.js';
import { InMemoryOfflineQueueStore } from './offlineQueue.js';

const verifiedUser: AuthUser = {
  id: '42',
  email: 'alice@example.com',
  timezone: 'Africa/Johannesburg',
  emailVerified: true,
  emailVerifiedAt: '2026-11-01T08:00:00.000Z',
  aiConsentAt: null,
  deletionScheduledAt: null,
  deletionHardDeleteAt: null,
  requiresVerificationBanner: false,
};

const unverifiedUser: AuthUser = {
  ...verifiedUser,
  emailVerified: false,
  emailVerifiedAt: null,
  requiresVerificationBanner: true,
};

describe('Frontend Authentication, Session Lifecycle & Account Management', () => {
  beforeEach(() => {
    clearCachedUserProfile();
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    cleanup();
    clearCachedUserProfile();
    vi.restoreAllMocks();
  });

  it('checks GET /api/auth/me on startup, blocks unauthenticated access behind Sign in with accessible autofill attributes, validates after interaction, and signs in with CSRF propagation', async () => {
    const apiRequests: Array<{
      method: string;
      url: string;
      headers?: HeadersInit;
      body?: unknown;
    }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method?.toUpperCase() ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
      apiRequests.push({ method, url, headers: init?.headers, body });

      if (method === 'GET' && url === '/api/auth/me') {
        return new Response(
          JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'POST' && url === '/api/auth/login') {
        return new Response(
          JSON.stringify({ user: verifiedUser, csrfToken: 'live-csrf-token-123' }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-CSRF-Token': 'live-csrf-token-123',
            },
          },
        );
      }

      if (method === 'GET' && url === '/api/entries') {
        return new Response(
          JSON.stringify({ entries: [], meta: { totalEntries: 0, totalWords: 0 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'GET' && url.startsWith('/api/entries/')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'None' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'PUT' && url.startsWith('/api/entries/')) {
        return new Response(
          JSON.stringify({
            entryDate: '2026-11-16',
            content: (body as { content: string }).content,
            wordCount: 3,
            createdAt: '2026-11-16T07:00:00.000Z',
            updatedAt: '2026-11-16T07:00:01.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const fixedNow = () => new Date('2026-11-15T23:30:00.000Z');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<App queryClient={queryClient} now={fixedNow} autosaveDebounceMs={25} />);

    // Renders sign-in form and does NOT fetch entries while unauthenticated
    const heading = await screen.findByRole('heading', { name: /Sign in to Morning Pages/i });
    expect(heading).toBeDefined();
    expect(apiRequests.some((r) => r.url.startsWith('/api/entries'))).toBe(false);

    // Autofill & accessibility attributes on email and password inputs
    const emailInput = screen.getByLabelText(/Email address/i) as HTMLInputElement;
    const passwordInput = screen.getByLabelText(/^Password/i) as HTMLInputElement;
    expect(emailInput.type).toBe('email');
    expect(emailInput.getAttribute('autocomplete')).toBe('username');
    expect(emailInput.getAttribute('spellcheck')).toBe('false');
    expect(emailInput.getAttribute('aria-invalid')).toBe('false');
    expect(passwordInput.type).toBe('password');
    expect(passwordInput.getAttribute('autocomplete')).toBe('current-password');
    expect(passwordInput.getAttribute('aria-invalid')).toBe('false');

    // Show password toggle toggles input type and aria-pressed
    const toggleBtn = screen.getByRole('button', { name: /Show password/i });
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggleBtn);
    expect(passwordInput.type).toBe('text');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggleBtn);
    expect(passwordInput.type).toBe('password');

    // Validation after interaction: invalid email on blur shows error and updates aria-invalid + aria-describedby
    fireEvent.change(emailInput, { target: { value: 'not-an-email' } });
    expect(emailInput.getAttribute('aria-invalid')).toBe('false');
    fireEvent.blur(emailInput);
    expect(emailInput.getAttribute('aria-invalid')).toBe('true');
    expect(emailInput.getAttribute('aria-describedby')).toContain('auth-email-error');
    expect(
      screen.getByText(/Enter an email address in the format you@example\.com\./i),
    ).toBeDefined();

    // Fixing email clears error immediately on input
    fireEvent.change(emailInput, { target: { value: 'alice@example.com' } });
    expect(emailInput.getAttribute('aria-invalid')).toBe('false');
    expect(emailInput.getAttribute('aria-describedby')).not.toContain('auth-email-error');

    // Enter password and submit Sign in
    fireEvent.change(passwordInput, { target: { value: 'correct-horse-battery' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in$/i }));

    // Opens editor on the authenticated user's timezone (Africa/Johannesburg -> 2026-11-16)
    const editor = (await screen.findByRole('textbox', {
      name: /Journal entry for 2026-11-16/i,
    })) as HTMLTextAreaElement;
    expect(editor).toBeDefined();

    // Subsequent autosave sends the live CSRF token returned from login
    fireEvent.change(editor, { target: { value: 'Hello morning world' } });
    await waitFor(() => {
      const putCall = apiRequests.find(
        (r) => r.method === 'PUT' && r.url === '/api/entries/2026-11-16',
      );
      expect(putCall).toBeDefined();
      expect((putCall?.headers as Record<string, string>)?.['X-CSRF-Token']).toBe(
        'live-csrf-token-123',
      );
    });
  });

  it('supports registration with password policy checks, timezone detection, and displays the verification banner for unverified users', async () => {
    const registerBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method?.toUpperCase() ?? 'GET';

      if (method === 'GET' && url === '/api/auth/me') {
        return new Response(
          JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'POST' && url === '/api/auth/register') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        registerBodies.push(body);
        return new Response(JSON.stringify({ user: unverifiedUser, csrfToken: 'reg-csrf-token' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'GET' && url === '/api/entries') {
        return new Response(
          JSON.stringify({ entries: [], meta: { totalEntries: 0, totalWords: 0 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'None' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<App queryClient={queryClient} timezone="Europe/Berlin" />);

    fireEvent.click(await screen.findByRole('button', { name: /Create an account/i }));

    const emailInput = screen.getByLabelText(/Email address/i) as HTMLInputElement;
    const passwordInput = screen.getByLabelText(/New password/i) as HTMLInputElement;
    expect(passwordInput.getAttribute('autocomplete')).toBe('new-password');

    // Rejects common breached password client-side before sending request
    fireEvent.change(emailInput, { target: { value: 'alice@example.com' } });
    fireEvent.change(passwordInput, { target: { value: 'password1234' } });
    fireEvent.click(screen.getByRole('button', { name: /Create account/i }));

    expect(
      await screen.findByText(
        /This password is too common or has appeared in known data breaches/i,
      ),
    ).toBeDefined();
    expect(registerBodies).toHaveLength(0);

    // Valid strong password submits with detected timezone
    fireEvent.change(passwordInput, { target: { value: 'quiet-morning-notebook-99' } });
    fireEvent.click(screen.getByRole('button', { name: /Create account/i }));

    await waitFor(() => {
      expect(registerBodies).toHaveLength(1);
      expect(registerBodies[0]).toEqual({
        email: 'alice@example.com',
        password: 'quiet-morning-notebook-99',
        timezone: 'Europe/Berlin',
      });
    });

    // Shows email verification reminder banner in the authenticated shell
    const banner = await screen.findByRole('status', { name: /Email verification reminder/i });
    expect(banner.textContent).toContain('alice@example.com');
  });

  it('handles ACCOUNT_DELETION_PENDING on login and restores the account when the user confirms', async () => {
    const loginBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method?.toUpperCase() ?? 'GET';

      if (method === 'POST' && url === '/api/auth/login') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        loginBodies.push(body);
        if (!body.cancelDeletion) {
          return new Response(
            JSON.stringify({
              error: {
                code: 'ACCOUNT_DELETION_PENDING',
                message: 'Your account is scheduled for deletion.',
                details: {
                  deletionScheduledAt: '2026-11-10T00:00:00.000Z',
                  deletionHardDeleteAt: '2026-11-24T00:00:00.000Z',
                  canCancelDeletion: true,
                },
              },
            }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ user: verifiedUser, csrfToken: 'restored-csrf-token' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'GET' && url === '/api/entries') {
        return new Response(
          JSON.stringify({ entries: [], meta: { totalEntries: 0, totalWords: 0 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'None' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<App queryClient={queryClient} initialUser={null} />);

    fireEvent.change(screen.getByLabelText(/Email address/i), {
      target: { value: 'alice@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/^Password/i), {
      target: { value: 'quiet-morning-notebook-99' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in$/i }));

    const restoreBtn = await screen.findByRole('button', { name: /Restore account & sign in/i });
    fireEvent.click(restoreBtn);

    await waitFor(() => {
      expect(loginBodies).toHaveLength(2);
      expect(loginBodies[1]?.cancelDeletion).toBe(true);
    });
    expect(await screen.findByRole('textbox', { name: /Journal entry/i })).toBeDefined();
  });

  it('supports forgot-password request and /reset-password?token=... completion', async () => {
    const apiCalls: Array<{ method: string; url: string; body?: unknown }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method?.toUpperCase() ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
      apiCalls.push({ method, url, body });

      if (method === 'POST' && url === '/api/auth/request-reset') {
        return new Response(
          JSON.stringify({
            status: 'ok',
            message:
              'If an account exists for that email address, password reset instructions have been sent.',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'POST' && url === '/api/auth/reset-password') {
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    // 1. Forgot password flow
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(<App queryClient={qc1} initialUser={null} />);

    fireEvent.click(screen.getByRole('button', { name: /Forgot password\?/i }));
    fireEvent.change(screen.getByLabelText(/Email address/i), {
      target: { value: 'alice@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send reset link/i }));

    expect(await screen.findByText(/If an account exists for that email address/i)).toBeDefined();
    unmount();

    // 2. Reset password via email link route
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<App queryClient={qc2} initialPath="/reset-password?token=reset-token-abc" />);

    const newPwInput = await screen.findByLabelText(/^New password/i, { selector: 'input' });
    fireEvent.change(newPwInput, { target: { value: 'brand-new-strong-password' } });
    fireEvent.click(screen.getByRole('button', { name: /Reset password/i }));

    expect(await screen.findByRole('heading', { name: /Sign in to Morning Pages/i })).toBeDefined();
    expect(screen.getByText(/Your password has been updated/i)).toBeDefined();
    expect(
      apiCalls.some(
        (c) =>
          c.method === 'POST' &&
          c.url === '/api/auth/reset-password' &&
          (c.body as { token?: string })?.token === 'reset-token-abc',
      ),
    ).toBe(true);
  });

  it('consumes /verify-email?token=... while signed in and clears the verification banner', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method?.toUpperCase() ?? 'GET';

      if (method === 'GET' && url === '/api/auth/me') {
        return new Response(JSON.stringify({ user: unverifiedUser, csrfToken: 'csrf-verify' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'POST' && url === '/api/auth/verify-email') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { token: string };
        expect(body.token).toBe('verify-token-xyz');
        return new Response(JSON.stringify({ status: 'ok', user: verifiedUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'GET' && url === '/api/entries') {
        return new Response(
          JSON.stringify({ entries: [], meta: { totalEntries: 0, totalWords: 0 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'None' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<App queryClient={queryClient} initialPath="/verify-email?token=verify-token-xyz" />);

    expect(await screen.findByText(/Your email address has been verified\./i)).toBeDefined();
    expect(screen.queryByRole('status', { name: /Email verification reminder/i })).toBeNull();
  });

  it('lists and revokes active sessions, supports sign-out, and requires password confirmation to delete an account', async () => {
    const apiCalls: Array<{ method: string; url: string; body?: unknown; csrf?: string }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method?.toUpperCase() ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
      const csrf = (init?.headers as Record<string, string> | undefined)?.['X-CSRF-Token'];
      apiCalls.push({ method, url, body, csrf });

      if (method === 'GET' && url === '/api/entries') {
        return new Response(
          JSON.stringify({ entries: [], meta: { totalEntries: 0, totalWords: 0 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'GET' && url === '/api/settings') {
        return new Response(
          JSON.stringify({
            timezone: 'Africa/Johannesburg',
            reminderEnabled: false,
            reminderTime: '07:00',
            weeklySummaryEnabled: false,
            summaryDeliveryTime: '18:00',
            dailyWordGoal: 750,
            aiConsentAt: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'GET' && url === '/api/push/subscriptions') {
        return new Response(JSON.stringify({ subscriptions: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'GET' && url === '/api/auth/sessions') {
        return new Response(
          JSON.stringify({
            sessions: [
              {
                id: '101',
                userAgent: 'MacBook Safari',
                ip: '127.0.0.1',
                createdAt: '2026-11-15T07:00:00.000Z',
                expiresAt: '2026-12-15T07:00:00.000Z',
                current: true,
              },
              {
                id: '102',
                userAgent: 'iPhone PWA',
                ip: '10.0.0.2',
                createdAt: '2026-11-14T07:00:00.000Z',
                expiresAt: '2026-12-14T07:00:00.000Z',
                current: false,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'DELETE' && url === '/api/auth/sessions/102') {
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'DELETE' && url === '/api/account') {
        return new Response(
          JSON.stringify({
            status: 'ok',
            deletionScheduledAt: '2026-11-16T08:00:00.000Z',
            deletionHardDeleteAt: '2026-11-30T08:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'None' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <App
        queryClient={queryClient}
        initialUser={verifiedUser}
        initialCsrfToken="session-csrf-42"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

    // Active sessions rendered
    expect(await screen.findByText('iPhone PWA')).toBeDefined();
    const revokeButtons = screen.getAllByRole('button', { name: 'Revoke' });
    fireEvent.click(revokeButtons[1]!);

    await waitFor(() => {
      expect(
        apiCalls.some(
          (c) =>
            c.method === 'DELETE' &&
            c.url === '/api/auth/sessions/102' &&
            c.csrf === 'session-csrf-42',
        ),
      ).toBe(true);
      expect(screen.queryByText('iPhone PWA')).toBeNull();
    });

    // Delete account requires password re-entry confirmation
    fireEvent.click(screen.getByRole('button', { name: /Delete account/i }));
    fireEvent.change(screen.getByLabelText(/Confirm your password/i), {
      target: { value: 'my-secret-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirm account deletion/i }));

    // Signed out and redirected to Sign in with deletion notice
    expect(await screen.findByRole('heading', { name: /Sign in to Morning Pages/i })).toBeDefined();
    expect(screen.getByText(/scheduled for permanent deletion/i)).toBeDefined();
    expect(
      apiCalls.some(
        (c) =>
          c.method === 'DELETE' &&
          c.url === '/api/account' &&
          (c.body as { password?: string })?.password === 'my-secret-password' &&
          c.csrf === 'session-csrf-42',
      ),
    ).toBe(true);
  });

  it('preserves unsaved writing in the offline queue when a 401 session expiration occurs mid-save', async () => {
    const offlineStore = new InMemoryOfflineQueueStore();
    const fixedNow = () => new Date('2026-11-16T08:00:00.000Z');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method?.toUpperCase() ?? 'GET';

      if (method === 'GET' && url === '/api/entries') {
        return new Response(
          JSON.stringify({ entries: [], meta: { totalEntries: 0, totalWords: 0 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'GET' && url.startsWith('/api/entries/')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'None' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'PUT' && url === '/api/entries/2026-11-16') {
        return new Response(
          JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Session expired' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <App
        queryClient={queryClient}
        initialUser={verifiedUser}
        initialCsrfToken="expired-csrf"
        timezone="UTC"
        now={fixedNow}
        autosaveDebounceMs={20}
        offlineQueueStore={offlineStore}
      />,
    );

    const editor = screen.getByRole('textbox', {
      name: /Journal entry for 2026-11-16/i,
    }) as HTMLTextAreaElement;
    const preciousDraft = 'Do not lose this morning reflection when my session expires.';
    fireEvent.change(editor, { target: { value: preciousDraft } });

    // Transitions to Sign in with explanation AND keeps the draft safely in the offline queue
    expect(await screen.findByRole('heading', { name: /Sign in to Morning Pages/i })).toBeDefined();
    expect(screen.getByText(/Your draft has been saved on this device/i)).toBeDefined();

    const savedDraft = await offlineStore.get('2026-11-16');
    expect(savedDraft?.content).toBe(preciousDraft);
  });

  it('allows an already-signed-in PWA user to keep writing offline if /api/auth/me fails with a network error', async () => {
    writeCachedUserProfile(verifiedUser);

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch (offline)'));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<App queryClient={queryClient} now={() => new Date('2026-11-16T08:00:00.000Z')} />);

    const editor = await screen.findByRole('textbox', {
      name: /Journal entry for 2026-11-16/i,
    });
    expect(editor).toBeDefined();
  });

  it('signs out via header button with CSRF token and supports /verify-email while signed out', async () => {
    const apiCalls: Array<{ method: string; url: string; csrf?: string }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method?.toUpperCase() ?? 'GET';
      const csrf = (init?.headers as Record<string, string> | undefined)?.['X-CSRF-Token'];
      apiCalls.push({ method, url, csrf });

      if (method === 'GET' && url === '/api/entries') {
        return new Response(
          JSON.stringify({ entries: [], meta: { totalEntries: 0, totalWords: 0 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'POST' && url === '/api/auth/logout') {
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'GET' && url === '/api/auth/me') {
        return new Response(
          JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'POST' && url === '/api/auth/verify-email') {
        return new Response(JSON.stringify({ status: 'ok', user: verifiedUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'None' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 1. Sign out via header button
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <App queryClient={qc1} initialUser={verifiedUser} initialCsrfToken="logout-csrf-token" />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: /Sign in to Morning Pages/i })).toBeDefined();
    expect(screen.getByText(/You have been signed out\./i)).toBeDefined();
    expect(
      apiCalls.some(
        (c) =>
          c.method === 'POST' && c.url === '/api/auth/logout' && c.csrf === 'logout-csrf-token',
      ),
    ).toBe(true);
    unmount();

    // 2. Verify email while signed out
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<App queryClient={qc2} initialPath="/verify-email?token=signed-out-verify-token" />);

    expect(await screen.findByText(/Your email address has been verified\./i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Continue to sign in/i }));
    expect(await screen.findByRole('heading', { name: /Sign in to Morning Pages/i })).toBeDefined();
  });
});
