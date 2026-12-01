import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { hashPassword } from '../auth/crypto.js';
import { loadConfig } from '../config.js';
import { createDbPool } from './index.js';
import { users, userSettings } from './schema.js';
import { createLogger } from '../logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

export const DEV_SEED_EMAIL = 'dev@example.com';
export const DEV_SEED_PASSWORD = 'morning-pages-dev';
const LEGACY_PLACEHOLDER_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$c2VlZGVkc2FsdDEyMzQ1Ng$R29vZFBhc3N3b3JkSGFzaFBsYWNlaG9sZGVyMTIzNDU2';

export async function runSeed(connectionString: string) {
  const logger = createLogger();
  const { pool, db } = createDbPool(connectionString);

  try {
    logger.info('Seeding local development database...');

    const existing = await db
      .select({ id: users.id, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, DEV_SEED_EMAIL))
      .limit(1);

    let userId: bigint;

    if (existing.length > 0 && existing[0]) {
      userId = existing[0].id;
      if (existing[0].passwordHash === LEGACY_PLACEHOLDER_HASH) {
        const realHash = await hashPassword(DEV_SEED_PASSWORD);
        await db.update(users).set({ passwordHash: realHash }).where(eq(users.id, userId));
        logger.info(
          { userId: userId.toString() },
          'Upgraded seed user from placeholder hash to a working Argon2id password hash.',
        );
      } else {
        logger.info({ userId: userId.toString() }, 'Seed user already exists, skipping insert.');
      }
    } else {
      const passwordHash = await hashPassword(DEV_SEED_PASSWORD);
      const inserted = await db
        .insert(users)
        .values({
          email: DEV_SEED_EMAIL,
          passwordHash,
          timezone: 'Africa/Johannesburg',
          emailVerifiedAt: new Date(),
        })
        .returning({ id: users.id });

      const row = inserted[0];
      if (!row) {
        throw new Error('Failed to insert seed user');
      }
      userId = row.id;

      await db
        .insert(userSettings)
        .values({
          userId,
          reminderEnabled: true,
          reminderTime: '07:00',
          weeklySummaryEnabled: false,
          summaryDeliveryTime: '18:00',
          dailyWordGoal: 750,
        })
        .onConflictDoNothing();

      logger.info({ userId: userId.toString() }, 'Inserted local development seed user.');
    }
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  runSeed(config.DATABASE_URL).catch((err: unknown) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}
