// @vitest-environment jsdom
import type { AuthUser } from '@firstwrite/shared';
import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { InMemoryOfflineQueueStore } from './offlineQueue.js';

const testUser: AuthUser = {
  id: '1',
  email: 'writer@example.com',
  timezone: 'UTC',
  emailVerified: true,
  emailVerifiedAt: '2026-11-01T08:00:00.000Z',
  aiConsentAt: null,
  deletionScheduledAt: null,
  deletionHardDeleteAt: null,
  requiresVerificationBanner: false,
};

const TODAY = '2026-11-15';
const fixedNow = () => new Date(`${TODAY}T08:00:00.000Z`);

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function savedEntry(date: string, content: string): Response {
  return json(200, {
    entryDate: date,
    content,
    wordCount: content.split(/\s+/).filter(Boolean).length,
    createdAt: `${date}T08:00:00.000Z`,
    updatedAt: `${date}T08:05:00.000Z`,
  });
}

interface PutCall {
  url: string;
  csrf: string | null;
  content: string;
}

/**
 * Mocks fetch: list and settings-style GETs succeed or 404, and every PUT is answered by `onPut`.
 */
function mockApi(onPut: (call: PutCall, attempt: number) => Response | Promise<Response>) {
  const puts: PutCall[] = [];
  const csrfFetches: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method?.toUpperCase() ?? 'GET';

    if (method === 'PUT' && url.startsWith('/api/entries/')) {
      const headers = new Headers(init?.headers);
      const call: PutCall = {
        url,
        csrf: headers.get('X-CSRF-Token'),
        content: (JSON.parse(String(init?.body ?? '{}')) as { content: string }).content,
      };
      puts.push(call);
      return onPut(call, puts.length);
    }
    if (method === 'GET' && url === '/api/auth/csrf') {
      csrfFetches.push(url);
      return json(200, { csrfToken: 'fresh-csrf-token' });
    }
    if (method === 'GET' && url === '/api/entries') {
      return json(200, { entries: [], meta: { totalEntries: 0, totalWords: 0 } });
    }
    return json(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
  return { puts, csrfFetches };
}

function renderApp(offlineStore: InMemoryOfflineQueueStore) {
  render(
    <App
      queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      initialUser={testUser}
      initialCsrfToken="stale-csrf-token"
      timezone="UTC"
      now={fixedNow}
      offlineQueueStore={offlineStore}
      autosaveDebounceMs={20}
      retryBaseDelayMs={60}
    />,
  );
}

function typeInEditor(text: string) {
  const editor = screen.getByRole('textbox', {
    name: new RegExp(`Journal entry for ${TODAY}`, 'i'),
  }) as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: text } });
  return editor;
}

describe('Save errors are reported accurately instead of as "offline"', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('reports a 5xx as a server problem (not offline), keeps the draft, and retries until it saves', async () => {
    const store = new InMemoryOfflineQueueStore();
    const { puts } = mockApi((call, attempt) =>
      attempt === 1
        ? json(500, { error: { code: 'INTERNAL', message: 'boom' } })
        : savedEntry(TODAY, call.content),
    );
    renderApp(store);

    typeInEditor('Words the server failed to save at first.');

    await waitFor(() => expect(screen.getByText('Server problem, will retry')).toBeDefined());
    expect(screen.queryByText('Offline, will retry')).toBeNull();
    expect((await store.get(TODAY))?.content).toBe('Words the server failed to save at first.');

    await waitFor(() => expect(screen.getByText('Saved')).toBeDefined());
    expect(puts.length).toBe(2);
    expect(await store.get(TODAY)).toBeNull();
  });

  it('reports a 413 as too long to save, keeps the draft, and does not retry the same text', async () => {
    const store = new InMemoryOfflineQueueStore();
    const { puts } = mockApi(() =>
      json(413, { error: { code: 'ENTRY_TOO_LARGE', message: 'Too large' } }),
    );
    renderApp(store);

    typeInEditor('Pretend this is more than the size limit.');

    await waitFor(() =>
      expect(screen.getByText('Too long to save, kept on this device')).toBeDefined(),
    );
    expect(screen.queryByText('Offline, will retry')).toBeNull();
    expect((await store.get(TODAY))?.content).toBe('Pretend this is more than the size limit.');

    // Longer than several retry backoffs: no automatic resend of text that can't fit
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(puts.length).toBe(1);
  });

  it('refreshes a rejected CSRF token once and saves with the new token', async () => {
    const store = new InMemoryOfflineQueueStore();
    const { puts, csrfFetches } = mockApi((call) =>
      call.csrf === 'fresh-csrf-token'
        ? savedEntry(TODAY, call.content)
        : json(403, { error: { code: 'CSRF_INVALID', message: 'Missing or invalid CSRF token' } }),
    );
    renderApp(store);

    typeInEditor('Saved after the token was refreshed.');

    await waitFor(() => expect(screen.getByText('Saved')).toBeDefined());
    expect(csrfFetches.length).toBe(1);
    expect(puts.map((p) => p.csrf)).toEqual(['stale-csrf-token', 'fresh-csrf-token']);
  });

  it('syncs drafts queued in an earlier visit when the app opens online, without waiting for typing', async () => {
    const store = new InMemoryOfflineQueueStore();
    await store.put({
      entryDate: TODAY,
      content: 'Draft for today from last visit.',
      expectedUpdatedAt: null,
      queuedAt: '2026-11-15T07:00:00.000Z',
    });
    await store.put({
      entryDate: '2026-11-14',
      content: 'Draft for yesterday from last visit.',
      expectedUpdatedAt: null,
      queuedAt: '2026-11-14T07:00:00.000Z',
    });
    const { puts } = mockApi((call) => savedEntry(call.url.split('/').pop() ?? '', call.content));
    renderApp(store);

    await waitFor(() => expect(screen.getByText('Saved')).toBeDefined());
    await waitFor(async () => expect(await store.listAll()).toEqual([]));
    expect(screen.queryByText('Offline, will retry')).toBeNull();
    // Each day is sent exactly once, so the two sync paths never race into a false conflict
    expect(puts.map((p) => p.url).sort()).toEqual([
      '/api/entries/2026-11-14',
      `/api/entries/${TODAY}`,
    ]);
  });
});
