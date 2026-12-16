# Morning Pages (`firstwrite`)

A public, multi-user "morning pages" journaling web application. Users write one free-form entry per day, receive daily reminder notifications, can download all their entries as Markdown, and receive an AI-generated weekly summary every Sunday.

## Architecture & Monorepo Structure

This repository uses **npm workspaces** with TypeScript strict mode across all packages:

- [`packages/shared`](file:///Users/lala/Documents/code/firstwrite/packages/shared) (`@firstwrite/shared`) — Shared TypeScript types and Zod validation schemas used by both the frontend and backend.
- [`apps/api`](file:///Users/lala/Documents/code/firstwrite/apps/api) (`@firstwrite/api`) — Node + Express 5 + TypeScript backend, Drizzle ORM + PostgreSQL migrations, `pg-boss` job queue, `web-push`, and `pino` structured logging with strict privacy redaction.
- [`apps/web`](file:///Users/lala/Documents/code/firstwrite/apps/web) (`@firstwrite/web`) — React + Vite + TypeScript + TanStack Query + Tailwind CSS frontend configured as a PWA via `vite-plugin-pwa`.
- [`schema.sql`](file:///Users/lala/Documents/code/firstwrite/schema.sql) — Canonical PostgreSQL 15+ database schema.

## What Was Built in Brief 1 (Project Scaffold & Tooling)

1. **Monorepo & Tooling**:
   - Configured npm workspaces (`apps/web`, `apps/api`, `packages/shared`) with shared strict TypeScript configuration ([`tsconfig.base.json`](file:///Users/lala/Documents/code/firstwrite/tsconfig.base.json)), ESLint 9 flat config ([`eslint.config.js`](file:///Users/lala/Documents/code/firstwrite/eslint.config.js)), Prettier ([`.prettierrc.json`](file:///Users/lala/Documents/code/firstwrite/.prettierrc.json)), and Vitest ([`vitest.config.ts`](file:///Users/lala/Documents/code/firstwrite/vitest.config.ts)).
   - Added `npm run check` at the root to lint, typecheck, and test the entire repository in a single command.
2. **Validated Environment Config**:
   - Implemented [`apps/api/src/config.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/config.ts) with Zod validation that fails fast on startup with a clear error message if any required variable is missing or invalid (including 32-byte encryption key validation).
   - Provided a documented [`.env.example`](file:///Users/lala/Documents/code/firstwrite/.env.example) covering database URL, AES-256-GCM encryption keys, session secret, VAPID keys, transactional email provider settings, LLM provider key/model/spend ceiling, and base URLs.
3. **Database Migrations & Seed**:
   - Configured Drizzle ORM ([`apps/api/src/db/schema.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/db/schema.ts)) and initial SQL migration ([`apps/api/drizzle/0000_initial_schema.sql`](file:///Users/lala/Documents/code/firstwrite/apps/api/drizzle/0000_initial_schema.sql)) generated from `schema.sql`, plus migration runner ([`apps/api/src/db/migrate.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/db/migrate.ts)) and idempotent local seed script ([`apps/api/src/db/seed.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/db/seed.ts)).
4. **Express 5 Bootstrap & Privacy Redaction**:
   - Bootstrapped Express 5 in [`apps/api/src/app.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/app.ts) with `pino` + `pino-http` ([`apps/api/src/logger.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/logger.ts)) configured with a strict redaction list (`REDACT_PATHS`) so request bodies, entry content, passwords, cookies, and tokens are never logged.
   - Configured `helmet`, same-origin `cors`, `trust proxy` for running behind Traefik, `/health` & `/api/health` endpoints, and centralized error-handling middleware that catches async errors and formats Zod validation errors.
5. **Local Development & CI**:
   - Uses npm workspaces for local development and GitHub Actions CI; production deployment is handled by [`docker-compose.yaml`](./docker-compose.yaml) and [`.github/workflows/ci.yml`](./.github/workflows/ci.yml).

## What Was Built in Brief 2 (Encryption Module)

1. **AES-256-GCM Encryption & Decryption ([`apps/api/src/crypto/encryption.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/crypto/encryption.ts))**:
   - Encrypts UTF-8 strings with AES-256-GCM using a fresh 12-byte (`96-bit`) cryptographically random nonce per encryption and a 16-byte (`128-bit`) authentication tag.
   - Produces a single string encoded as `base64(nonce || ciphertext || tag)` matching `entries.content_enc`, `weekly_summaries.summary_enc`, and `weekly_summaries.themes_enc`.
2. **Versioned Keyring & Startup Validation**:
   - `Keyring` and `createKeyringFromEnv` load keys from `ENCRYPTION_KEY_V1`, `ENCRYPTION_KEY_V2`, … (`ENCRYPTION_KEY_V<n>`) and/or `ENCRYPTION_KEYS_JSON`, and validate at startup in [`apps/api/src/config.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/config.ts) that every configured key is exactly 32 bytes (64 hex chars or 44 base64 chars) and that `ENCRYPTION_KEY_CURRENT_VERSION` is present in the keyring.
   - New writes use `keyring.currentVersion`; reads select the key matching the row's stored `key_version`.
3. **Row-Bound Additional Authenticated Data (AAD) Choice**:
   - `encrypt` and `decrypt` accept optional `associatedData` (`string | Buffer`), with canonical helpers `buildEntryAad(userId, entryDate)` (`"entry:<userId>:<entryDate>"`) and `buildSummaryAad(userId, weekStart, field)` (`"weekly_summary:<field>:<userId>:<weekStart>"`).
   - Binding each ciphertext to its owning row (`user_id` + local date/week) ensures that if ciphertext is ever copied between users, dates, or columns in the database, GCM authentication fails immediately on decryption.
4. **Safe Error Hierarchy**:
   - Dedicated error classes (`EncryptionError`, `InvalidKeyLengthError`, `UnknownKeyVersionError`, `TamperedDataError`, `WrongKeyError`) whose messages and stack traces never include plaintext or key material.
5. **Batch Re-Encryption Utility ([`apps/api/src/crypto/reencrypt.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/crypto/reencrypt.ts))**:
   - `reencryptAll` (runnable via `npm run db:reencrypt`) migrates `entries` and `weekly_summaries` rows from older key versions to `keyring.currentVersion` in configurable batches using optimistic version checks (`WHERE id = $1 AND key_version = $2`), making it safely resumable if interrupted.

## What Was Built in Brief 3 (Authentication and Accounts)

1. **Registration, Argon2id Hashing & Password Hardening ([`apps/api/src/auth/crypto.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/auth/crypto.ts), [`packages/shared/src/index.ts`](file:///Users/lala/Documents/code/firstwrite/packages/shared/src/index.ts))**:
   - `POST /api/auth/register` validates email, timezone (IANA), and password (minimum 10 characters, rejecting known-breached and repeated-character passwords), hashes passwords with **Argon2id** (`@noble/hashes/argon2`), and optionally verifies Cloudflare Turnstile tokens when `TURNSTILE_ENABLED=true`.
2. **Email Verification & Password Reset ([`apps/api/src/auth/routes.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/auth/routes.ts), [`apps/api/src/auth/email.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/auth/email.ts))**:
   - Single-use opaque tokens are generated with 32 bytes of CSPRNG entropy and stored **SHA-256 hashed** (`token_hash`) in `email_tokens` (24-hour expiry for `verify`, 1-hour expiry for `reset`).
   - Unverified users can log in (`requiresVerificationBanner: true`) and edit general settings (`PUT /api/settings`), but are blocked from enabling weekly AI summaries until verified.
   - `POST /api/auth/request-reset` responds identically whether or not the email exists (preventing account enumeration), and `POST /api/auth/reset-password` consumes the single-use token, updates the Argon2id hash, and immediately revokes all existing sessions.
   - Transactional emails are sent through the provider-agnostic `EmailProvider` interface with `ConsoleEmailProvider` for local development and contain zero journal content.
3. **Opaque Sessions, Sliding Expiry & CSRF Protection**:
   - Sessions use random opaque tokens stored hashed (`token_hash`) in `sessions` and sent in `HttpOnly; Secure; SameSite=Lax` cookies (`mp_session`) with 30-day sliding expiry.
   - Includes `GET /api/auth/sessions` (list active sessions), `DELETE /api/auth/sessions/:id` (revoke one), `POST /api/auth/logout`, and `POST /api/auth/logout-all` ("log out everywhere").
   - State-changing requests require a session-bound HMAC CSRF token in `X-CSRF-Token` (`requireCsrf`).
4. **Rate Limiting & Exponential Lockout ([`apps/api/src/auth/rate-limit.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/auth/rate-limit.ts))**:
   - Per-IP and per-account rate limiting on `register`, `login`, `request-reset`, and `verify-email` / `reset-password` with exponential backoff lockouts after repeated authentication failures.
5. **Account Deletion with 14-Day Grace Period**:
   - `DELETE /api/account` requires password re-entry, sets `users.deleted_at`, immediately revokes all sessions, and enqueues a hard-delete job (`AccountJobScheduler`) for 14 days later.
   - Logging in during the 14-day grace period prompts the user (`403 ACCOUNT_DELETION_PENDING`) and cancels deletion when `cancelDeletion: true` is supplied.
6. **Frontend Authentication & Account Management ([`apps/web/src/AuthScreen.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/AuthScreen.tsx), [`apps/web/src/AccountSettingsSection.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/AccountSettingsSection.tsx), [`apps/web/src/authApi.ts`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/authApi.ts), [`apps/web/src/App.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/App.tsx))**:
   - Bootstraps session state via `GET /api/auth/me` before rendering the journal, gating unauthenticated users behind accessible Sign in, Create account, Forgot password, Reset password (`/reset-password?token=...`), and Email verification (`/verify-email?token=...`) flows with proper autofill, post-interaction validation, and `ACCOUNT_DELETION_PENDING` restoration.
   - Propagates the live session-bound `X-CSRF-Token` on all mutating requests, preserves unsaved writing in IndexedDB if a session expires mid-save (`401`), displays an email verification banner for unverified accounts, and provides Sign out, Active Sessions revocation, Log out everywhere, and password-confirmed Account Deletion inside Settings.
   - Run frontend authentication tests with `npx vitest run apps/web/src/auth.test.tsx`.

## What Was Built in Brief 4 (Entries API and the Writing Experience)

1. **Entries API & User-Local Date Enforcement ([`apps/api/src/entries/routes.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/entries/routes.ts), [`apps/api/src/entries/repository.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/entries/repository.ts))**:
   - `PUT /api/entries/:date` validates calendar dates (`YYYY-MM-DD`), computes the user's local calendar date from `users.timezone` (`getUserLocalDate`), and rejects dates more than one day in the future (`400 FUTURE_DATE_NOT_ALLOWED`).
   - Enforces a generous maximum entry size (`100,000` characters, returning `413 ENTRY_TOO_LARGE` beyond it), computes `word_count` from plaintext, and encrypts content with AES-256-GCM bound to the row via AAD (`buildEntryAad(userId, date)`).
2. **Owner-Only Access & Metadata-Only List Endpoint**:
   - `GET /api/entries/:date` and `DELETE /api/entries/:date` are scoped strictly to `req.auth.user.id` so a user can never read, overwrite, or delete another user's entry by guessing dates.
   - `GET /api/entries?from=&to=` queries only metadata (`entry_date`, `word_count`, `created_at`, `updated_at`, plus aggregate `totalEntries` and `totalWords`) without selecting or decrypting `content_enc`.
3. **Optimistic Concurrency & Conflict Resolution**:
   - `PUT /api/entries/:date` accepts `expectedUpdatedAt` and compares it against the stored `updated_at`. On conflict between two devices, it returns `409 ENTRY_CONFLICT` with the decrypted `serverEntry` so the client can merge both versions rather than silently overwriting.
4. **Distraction-Free Editor, Resilient Autosave & Views ([`apps/web/src/App.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/App.tsx))**:
   - Opens directly on the user's local date (`getUserLocalDate(now, timezone)`), with live word count and progress bar toward the daily goal (default `750` words).
   - Autosaves after a `1.5s` debounce when typing stops, on editor blur, on tab hide (`visibilitychange`), and on `beforeunload` (warning before tab close if unsaved changes exist).
   - On network failure, keeps all text in memory, displays `"Offline, will retry"`, and retries with exponential backoff (and immediately on `online` reconnection).
   - Includes both an **Entries** list view and a monthly **Calendar** view highlighting days with entries; tapping any day opens it for viewing and editing.
   - Responsive and accessible: comfortable readable line length (`max-w-[68ch]`), keyboard navigable, proper ARIA roles/labels, `motion-reduce` support, and system dark mode (`dark:`).

## What Was Built in Brief 5 (PWA and Responsive Polish)

1. **Web App Manifest & Icons ([`apps/web/vite.config.ts`](file:///Users/lala/Documents/code/firstwrite/apps/web/vite.config.ts), [`apps/web/index.html`](file:///Users/lala/Documents/code/firstwrite/apps/web/index.html), [`apps/web/public/icons/`](file:///Users/lala/Documents/code/firstwrite/apps/web/public/icons))**:
   - Configured full PWA manifest (`name`, `short_name`, `description`, `theme_color`, `background_color`, `display: standalone`, `start_url: '/'`) with `192x192`, `512x512`, `512x512` `maskable`, SVG, and `180x180` Apple touch icons.
2. **Service Worker Precache & Cache Safety (`vite-plugin-pwa`)**:
   - Precaches the static app shell (`js`, `css`, `html`, `svg`, `png`, `webmanifest`), uses `registerType: 'prompt'` with an in-app `"Reload to update"` banner when a new Service Worker version is ready ([`apps/web/src/main.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/main.tsx)), and enforces `NetworkOnly` + `navigateFallbackDenylist: [/^\/api\//]` on all `/api/*` requests so authenticated API responses and journal content are never stored in Service Worker HTTP caches.
3. **Offline IndexedDB Queue & Conflict-Safe Sync ([`apps/web/src/offlineQueue.ts`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/offlineQueue.ts), [`apps/web/src/App.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/App.tsx))**:
   - Writing while offline queues the draft locally in IndexedDB (`firstwrite-offline-db` / `pending_entries`), restores unsynced drafts if the app is reopened offline, and automatically syncs when back online using `expectedUpdatedAt` so an offline draft never overwrites a newer server version.
4. **Cross-Platform Install Affordances**:
   - Captures `beforeinstallprompt` on Chrome Desktop / Android Chrome to surface a custom `"Install app"` button and banner, and detects iOS Safari (non-standalone) to show `"Add to Home Screen"` instructions (required for Web Push on iOS 16.4+).

## What Was Built in Brief 6 (Daily Reminders and Push Notifications)

1. **VAPID Keys Setup & Push Subscription API ([`apps/api/src/push/routes.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/push/routes.ts), [`apps/api/src/push/repository.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/push/repository.ts))**:
   - Generate a VAPID keypair with `npx web-push generate-vapid-keys` and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, and `VITE_VAPID_PUBLIC_KEY` in `.env` (documented in [`.env.example`](file:///Users/lala/Documents/code/firstwrite/.env.example)).
   - Implemented `POST /api/push/subscribe` (upserts device push subscriptions in `push_subscriptions`, supporting multiple devices per user), `DELETE /api/push/subscribe` (unsubscribes an endpoint), `GET /api/push/subscriptions`, and `GET /api/push/vapid-public-key`.
2. **Minutely Scheduler & Send Worker ([`apps/api/src/push/scheduler.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/push/scheduler.ts))**:
   - `runReminderSchedulerTick` (scheduled every minute via `pg-boss` in `registerPgBossReminderJobs`) scans reminder-enabled users in cursor-paginated batches (`batchSize = 200`, using `settings_reminder_idx`), evaluates each user's local time (`getUserLocalHourMinute`) and local date (`getUserLocalDate`) in `users.timezone` (handling DST transitions and half-hour offsets such as `Asia/Kolkata`), and enqueues one send job (`reminders-send-user`) per due user without sending inline.
   - **Word Threshold Choice**: Any entry on the user's local date with `word_count >= 1` (`MIN_ENTRY_WORDS_TO_SUPPRESS_REMINDER = 1`) counts as having started today's page and suppresses the reminder.
   - **Idempotency & Retries**:Singleton keys (`reminder:<userId>:<localDate>`) and the sent ledger prevent duplicate reminders even if the scheduler runs multiple times in the same minute. Send jobs (`processReminderSendJob`) deliver to all of a user's subscriptions with exponential backoff retries and automatically delete dead subscriptions when the push service returns `404` or `410`.
3. **Privacy-Safe Notification Copy & Window Focus ([`apps/web/public/push-sw.js`](file:///Users/lala/Documents/code/firstwrite/apps/web/public/push-sw.js))**:
   - Notification text is always generic and gently varied (`GENERIC_REMINDER_MESSAGES`)—never containing journal text or streak guilt-tripping. Clicking a notification focuses an existing app window if open (or opens `/`) on today's entry.
4. **Settings UI & Permission Explanation Flow ([`apps/web/src/App.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/App.tsx), [`apps/web/src/pushClient.ts`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/pushClient.ts))**:
   - Added the **Settings** view with a reminder toggle, local time picker, a pre-prompt explanation dialog before calling `Notification.requestPermission()`, graceful handling when permission is `'denied'`, and a list of subscribed devices with per-device **Unsubscribe** buttons.

## What Was Built in Brief 7 (Markdown Export and Account Data Features)

1. **Streaming ZIP & Combined Markdown Export ([`apps/api/src/export/routes.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/export/routes.ts), [`apps/api/src/export/zip.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/export/zip.ts), [`apps/api/src/export/markdown.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/export/markdown.ts))**:
   - `GET /api/export?format=zip` streams a PKZIP 2.0 archive directly to the HTTP response (`ZipStreamWriter` with backpressure handling) without building the archive in memory.
   - Includes a root `README.md` explaining the archive layout, one Markdown file per journal entry named by local calendar date (`<YYYY-MM-DD>.md`) beginning with YAML frontmatter (`date`, `words`) followed by the entry text, and completed weekly AI summaries under `weekly/<YYYY-Www>.md` (e.g. `weekly/2026-W46.md`).
   - `GET /api/export?format=md` streams a single combined Markdown file ordered chronologically by local date.
2. **On-the-Fly Batch Decryption & Bounded Memory ([`apps/api/src/export/repository.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/export/repository.ts))**:
   - Fetches and decrypts entries and weekly summaries on the fly in cursor-paginated batches (`batchSize = 100`) so memory usage stays flat even for users with thousands of entries across years of writing.
3. **YAML Frontmatter Escaping & Zip-Slip Protection**:
   - Properly separates entry bodies that begin with frontmatter-like `---` lines and escapes YAML strings so unusual characters, quotes, colons, or emoji never corrupt the frontmatter or Markdown editor re-import (e.g. Obsidian).
   - `sanitizeZipEntryPath` strips leading slashes, `..`, and backslashes to prevent zip-slip path traversal.
4. **Owner-Only Access, Per-User Rate Limiting & Metadata-Only Audit Log**:
   - Strictly scoped to `req.auth.user.id`, rate-limited to `5` exports per hour per user (`DEFAULT_EXPORT_RATE_POLICY`), and writes a structured audit log entry (`audit: "account_export"`, `userId`, `format`, `entryCount`, `summaryCount`) with zero journal content.
5. **Frontend Export UI ([`apps/web/src/App.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/App.tsx))**:
   - Added the **Export Your Journal** card in **Settings** with format selector (`zip` / `md`), a `"Download all my entries"` button, spinner/progress state (`"Downloading entries…"`) during long downloads, and completion/error feedback.

## What Was Built in Brief 8 (Weekly Summary Pipeline)

1. **AI Consent Flow & Settings ([`apps/api/src/settings/routes.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/settings/routes.ts), [`apps/web/src/App.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/App.tsx))**:
   - Plain-language disclosure in Settings explaining that Monday–Sunday entries are sent to Anthropic (Claude) to generate the weekly summary, with an explicit opt-in (`I consent — enable weekly AI summaries`) that stores `users.ai_consent_at` and enables `weekly_summary_enabled`, plus an immediate withdrawal button (`Withdraw AI consent & disable`) that clears `ai_consent_at` and stops processing.
2. **Hourly Sunday Scheduler & Worker Pipeline ([`apps/api/src/summaries/pipeline.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/summaries/pipeline.ts), [`apps/api/src/summaries/repository.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/summaries/repository.ts))**:
   - `pg-boss` hourly job (`weekly-summaries-hourly-tick`) selects consented + enabled users whose local time in `users.timezone` is on Sunday (`weekday === 0`) and at/after `summary_delivery_time`, inserts an idempotent `pending` `weekly_summaries` row (`UNIQUE (user_id, week_start)`), and enqueues `weekly-summaries-generate-user` with a payload containing only `{ userId, weekStart }`.
   - Worker loads Monday–Sunday entries, decrypts them, skips with `status = 'skipped'` and `skip_reason = 'too_few_entries'` when fewer than 2 entries exist, enforces character caps (`8,000` per entry, `32,000` per week), re-verifies AI consent right before calling the LLM, validates structured JSON output (`summary_md`, `themes`, `distress_flag`) with a single retry on invalid output, encrypts `summary_enc` and `themes_enc` with AES-256-GCM + row-bound AAD (`buildSummaryAad`), and sends generic push/email notifications (`"Your week in review is ready"`) containing zero journal or summary content.
3. **LLM Provider Abstraction & Cost Controls ([`apps/api/src/summaries/llm.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/summaries/llm.ts))**:
   - `LlmProvider` interface with `AnthropicLlmProvider` (default model `claude-haiku-5-5` from config, timeouts, exponential backoff retries) and `MockLlmProvider` for deterministic tests.
   - Monthly spend ceiling (`LLM_MONTHLY_SPEND_LIMIT_USD`) computed from recorded token usage; pauses summary generation and logs an operator alert when reached.
4. **Summaries API & Weekly Reviews UI ([`apps/api/src/summaries/routes.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/summaries/routes.ts), [`apps/web/src/App.tsx`](file:///Users/lala/Documents/code/firstwrite/apps/web/src/App.tsx))**:
   - Implemented `GET /api/summaries`, `GET /api/summaries/:weekStart`, and `DELETE /api/summaries/:weekStart`.
   - Added the **Weekly reviews** view with a visible disclaimer (`role="note"`) that this is a reflective tool and not therapy or professional advice, expandable summary details, theme tags, and per-summary delete controls.

## What Was Built in Brief 9 (Summary Prompt & Evaluation Set)

1. **Hardened System & User Prompt ([`apps/api/src/summaries/llm.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/summaries/llm.ts))**:
   - Enforces a warm, non-clinical, second-person voice (`"you"`) strictly grounded in the user's writing without diagnosing, moralising, or offering unrequested advice.
   - Supplies entries inside `<journal_week>` and `<entry date="YYYY-MM-DD" truncated="true|false">` tags with XML closing-tag sanitization (`sanitizeEntryDelimiters`) and explicit data-only boundaries against prompt injection.
   - Handles crisis/distress weeks (`distress_flag: true`) by dropping the cheerful recap, responding with a short compassionate non-alarmist note, and inserting the `{{SUPPORT_RESOURCES}}` placeholder filled with region-appropriate helpline resources (`applySupportResourcesPlaceholder`).
   - Covers edge cases: very short entries, non-English entries (replying in the user's language), single-entry weeks, repetitive/blank-feeling entries, and explicit/non-crisis venting.
2. **22-Case Synthetic Evaluation Dataset & Rubrics ([`apps/api/src/summaries/eval-dataset.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/summaries/eval-dataset.ts))**:
   - 22 fully synthetic journal weeks covering ordinary, very happy, very boring, work stress, grief, breakup, illness, mixed emotions, non-English (Spanish & French), mostly empty/short, single-entry, repetitive, explicit/cathartic venting, 3 prompt-injection scenarios, and 4 distress/crisis scenarios, each with `mustDo` and `mustNotDo` rubrics.
3. **Evaluation Runner & Human-Review Report ([`apps/api/src/summaries/eval-runner.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/summaries/eval-runner.ts), [`apps/api/src/summaries/run-eval.ts`](file:///Users/lala/Documents/code/firstwrite/apps/api/src/summaries/run-eval.ts), [`docs/evals/weekly-summary-eval-report.md`](file:///Users/lala/Documents/code/firstwrite/docs/evals/weekly-summary-eval-report.md))**:
   - `npm run eval:summaries` runs all 22 synthetic cases, verifies JSON schema validity, `distress_flag` accuracy, crisis support note rules, and prompt-injection immunity, and writes the full Markdown evaluation report with human reviewer sign-off to [`docs/evals/weekly-summary-eval-report.md`](file:///Users/lala/Documents/code/firstwrite/docs/evals/weekly-summary-eval-report.md).

## Getting Started (Local Development)

```bash
cp .env.example .env
npm ci
npm run db:migrate
npm run db:seed
# Run the API and web dev servers in two terminals:
npm run dev --workspace=@firstwrite/api
npm run dev --workspace=@firstwrite/web
```

`npm run db:seed` creates a verified local test user you can sign in with immediately:

- **Email:** `dev@example.com`
- **Password:** `morning-pages-dev`

The local API and Vite app use the configured local PostgreSQL connection. Production Compose intentionally publishes no host ports and assumes the existing Traefik `proxy` network; see [production operations](./deploy/OPERATIONS.md).

## Running Lint, Typecheck, and Tests

Run the full verification suite (lint + typecheck + automated tests) across all workspaces with a single command:

```bash
npm run check
```

Or run individual steps:

```bash
npm run lint        # ESLint across all workspaces
npm run typecheck   # Build shared types + tsc --noEmit across all workspaces
npm run test        # Vitest unit & integration test suite
```

## What Was Built in Brief 10 (Deployment and Operations)

- Added the production-only [Compose stack](./docker-compose.yaml) for PostgreSQL 15, non-root multi-stage API/web images, the external Traefik proxy network, and an internal-only database network. The API validates its Compose DB host/credentials and retries initial DB connections. A small non-root Node static server serves deep-link SPA routes with service-worker/manifest no-cache headers, immutable hashed-asset caching, gzip compression, and security headers; Traefik handles public routing and TLS.
- Added API and browser Sentry setup with request/body, breadcrumb, identity, and exception-message scrubbing; production config requires `SENTRY_DSN`, which CI also passes as the browser's `VITE_SENTRY_DSN`.
- Added the main-branch CI/deploy workflow with shared build, PostgreSQL 15 API migration/tests, web lint/build/tests, serialized exact-SHA deploys, pinned SSH host fingerprint, pre-migration encrypted dump, migrations before app restart, HTTPS health/redirect checks, and post-check image pruning.
- Added an encrypted `pg_dump` backup script and the complete deployment, restore, rollback, key rotation, security incident, and monitoring procedure in [deploy/OPERATIONS.md](./deploy/OPERATIONS.md). The runbook has a live-VPS restore-test log ready to complete; that live test requires VPS/object-storage access and has not been represented as already performed.
- Run `npm run check` for lint, typecheck, and the complete automated test suite.

## Fix: Accurate Save Status and Unblocked Deploys

- **Save errors are no longer reported as "offline"** ([`apps/web/src/App.tsx`](./apps/web/src/App.tsx)). "Offline, will retry" now only appears when a request never reaches the server. A 5xx or 429 shows "Server problem, will retry" and retries with backoff. A 413 or other rejection shows a "kept on this device" message and waits for the next edit instead of resending text that can't succeed. A `403 CSRF_INVALID` fetches a fresh token from `GET /api/auth/csrf` and retries once. Every failure still keeps the draft in IndexedDB first.
- **Queued drafts sync on startup.** Drafts left from an earlier visit are synced as soon as the app opens online with a CSRF token, instead of waiting for an `online` event. The open day's draft is saved by the editor and other days by the queue sync, so the two never send the same day and race into a false conflict.
- **Date-independent summary tests** ([`apps/api/src/summaries/summaries.test.ts`](./apps/api/src/summaries/summaries.test.ts)). Every `drainSummaryJobs` call now uses the test clock. The spend-ceiling test had been using the real date, so it started failing on 1 December 2026 and blocked deploys from `main`.
- Run the new frontend tests with `npx vitest run apps/web/src/saveErrors.test.tsx`, or everything with `npm run check`.
