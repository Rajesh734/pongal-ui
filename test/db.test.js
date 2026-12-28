import { sql } from 'drizzle-orm';
import path from 'node:path';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createDatabase, MIGRATIONS_FOLDER } from '../src/db/index.js';
import { createHousehold, findActiveByEmail } from '../src/db/repos/households.js';
import { migratedMemoryDb, migrationsWithExtra, recordingLogger, silentLogger, tempDir, testConfig } from './helpers.js';

const open = [];
afterEach(async () => {
  while (open.length) await open.pop().close();
});

async function tableNames(db) {
  const res = await db.execute(sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`);
  return res.rows.map((r) => r.table_name);
}

describe('driver selection', () => {
  it('Unsupported driver', async () => {
    expect(() => loadConfig({ DB_DRIVER: 'mysql', EDIT_TOKEN_KEY: 'k' })).toThrow(
      "Unsupported DB_DRIVER 'mysql'. Use 'pglite' or 'postgres'.",
    );
    await expect(createDatabase(testConfig({ DB_DRIVER: 'mysql' }), silentLogger)).rejects.toThrow(
      "Unsupported DB_DRIVER 'mysql'. Use 'pglite' or 'postgres'.",
    );
  });

  it('PostgreSQL connection settings', () => {
    expect(() =>
      loadConfig({ DB_DRIVER: 'postgres', EDIT_TOKEN_KEY: 'k', DATABASE_HOST: 'db', DATABASE_NAME: 'site', DATABASE_USER: 'app' }),
    ).toThrow('Missing required setting: DATABASE_PASSWORD (set DATABASE_PASSWORD or DATABASE_PASSWORD_FILE)');
  });

  it('Embedded in-memory database for tests', async () => {
    const logger = recordingLogger();
    const database = await createDatabase(testConfig(), logger);
    open.push(database);
    expect(database.driver).toBe('pglite');
    expect(logger.lines).toContainEqual({ level: 'warn', msg: 'PGlite running in memory - data will not be kept' });
    await expect(database.ping()).resolves.toBeDefined();
  });

  it('Embedded database with persistent folder', async () => {
    const dataDir = path.join(tempDir(), 'pglite');
    const first = await createDatabase(testConfig({ PGLITE_DATA_DIR: dataDir }), silentLogger);
    await first.migrate();
    await createHousehold(first.db, { email: 'priya@example.com', name: 'Priya' }, 'public');
    await first.close();

    const second = await createDatabase(testConfig({ PGLITE_DATA_DIR: dataDir }), silentLogger);
    open.push(second);
    await second.migrate();
    const found = await findActiveByEmail(second.db, 'priya@example.com');
    expect(found.name).toBe('Priya');
  });
});

describe('migrations', () => {
  it('Fresh database', async () => {
    const database = await migratedMemoryDb();
    open.push(database);
    expect(await tableNames(database.db)).toEqual(
      expect.arrayContaining([
        'change_history',
        'check_in_permissions',
        'email_verification_tokens',
        'event_days',
        'events',
        'household_auth',
        'household_sessions',
        'households',
        'registration_access_tokens',
        'registration_attendees',
        'registration_check_ins',
        'registration_passes',
        'registration_payments',
        'registration_performances',
        'registration_refunds',
        'registration_volunteer_roles',
        'registrations',
      ]),
    );
  });

  it('Registration-management migration preserves existing rows and makes WhatsApp consent optional', async () => {
    const migrationDirectory = tempDir('pongal-pre-registration-management-');
    cpSync(MIGRATIONS_FOLDER, migrationDirectory, { recursive: true });
    const journalPath = path.join(migrationDirectory, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
    journal.entries.pop();
    writeFileSync(journalPath, JSON.stringify(journal));

    const database = await createDatabase(testConfig(), silentLogger);
    open.push(database);
    await database.migrate(migrationDirectory);
    const household = await database.db.execute(sql`
      insert into households (email, name, whatsapp_e164, whatsapp_consent_at)
      values ('legacy@example.com', 'Legacy Household', '+16035550123', now())
      returning id
    `);
    const event = await database.db.execute(sql`
      insert into events (slug, name, timezone, survey_opens_at, survey_closes_at, config_snapshot, config_hash)
      values ('pongal-2027', 'Pongal 2027', 'America/New_York', now(), now() + interval '1 day', '{}', 'test')
      returning id
    `);
    const registration = await database.db.execute(sql`
      insert into registrations
        (event_id, household_id, contact_name, contact_email, contact_mobile_e164, contact_whatsapp_e164, whatsapp_consent_at, total_cents)
      values (${event.rows[0].id}, ${household.rows[0].id}, 'Legacy Household', 'legacy@example.com', '+16035550123', '+16035550123', now(), 3500)
      returning id
    `);
    await database.db.execute(sql`
      insert into registration_attendees (registration_id, name, age_band, fee_cents)
      values (${registration.rows[0].id}, 'Legacy Attendee', '11_plus', 3500)
    `);
    await database.db.execute(sql`
      insert into registration_payments
        (registration_id, amount_cents, status, payer_name, zelle_reference, confirmed_by, confirmed_at)
      values (${registration.rows[0].id}, 3500, 'confirmed', 'Legacy Household', 'initial-payment', 'organizer@example.com', now())
    `);
    await database.db.execute(sql`
      insert into registration_refunds
        (registration_id, amount_cents, completed_by, completed_at, notification_status)
      values (${registration.rows[0].id}, 500, 'organizer@example.com', now(), 'failed')
    `);

    await database.migrate();

    const migratedRegistration = await database.db.execute(sql`
      select edit_enabled, edit_enabled_by, edit_enabled_at, contact_whatsapp_e164,
        whatsapp_consent_at is not null as has_whatsapp_consent
      from registrations where id = ${registration.rows[0].id}
    `);
    expect(migratedRegistration.rows[0]).toEqual({
      edit_enabled: false,
      edit_enabled_by: null,
      edit_enabled_at: null,
      contact_whatsapp_e164: '+16035550123',
      has_whatsapp_consent: true,
    });
    const migratedAttendee = await database.db.execute(sql`
      select deleted_at from registration_attendees where registration_id = ${registration.rows[0].id}
    `);
    expect(migratedAttendee.rows[0].deleted_at).toBeNull();
    const legacyPayment = await database.db.execute(sql`
      select amount_cents, status, payer_name, zelle_reference, confirmed_by
      from registration_payments where registration_id = ${registration.rows[0].id}
    `);
    expect(legacyPayment.rows).toEqual([{
      amount_cents: 3500,
      status: 'confirmed',
      payer_name: 'Legacy Household',
      zelle_reference: 'initial-payment',
      confirmed_by: 'organizer@example.com',
    }]);
    const legacyRefund = await database.db.execute(sql`
      select zelle_destination, zelle_reference from registration_refunds
      where registration_id = ${registration.rows[0].id}
    `);
    expect(legacyRefund.rows).toEqual([{ zelle_destination: null, zelle_reference: null }]);
    await database.db.execute(sql`
      update events set cancelled_by = 'organizer@example.com', cancelled_at = now()
      where id = ${event.rows[0].id}
    `);

    await database.db.execute(sql`
      insert into registration_payments
        (registration_id, amount_cents, status, confirmed_by, confirmed_at)
      values (${registration.rows[0].id}, 1000, 'confirmed', 'organizer@example.com', now())
    `);
    await database.db.execute(sql`
      insert into registration_payments (registration_id, amount_cents, status)
      values (${registration.rows[0].id}, 500, 'pending')
    `);
    await expect(database.db.execute(sql`
      insert into registration_payments (registration_id, amount_cents, status)
      values (${registration.rows[0].id}, 500, 'pending')
    `)).rejects.toThrow();
    const paymentCount = await database.db.execute(sql`
      select count(*)::int as count from registration_payments where registration_id = ${registration.rows[0].id}
    `);
    expect(paymentCount.rows[0].count).toBe(3);

    await expect(database.db.execute(sql`
      update households set whatsapp_consent_at = null where id = ${household.rows[0].id}
    `)).resolves.toBeDefined();
    await expect(database.db.execute(sql`
      update registrations set whatsapp_consent_at = null where id = ${registration.rows[0].id}
    `)).resolves.toBeDefined();
  });

  it('Cultural migration preserves existing performance entries and allows optional fields', async () => {
    const migrationDirectory = tempDir('pongal-pre-cultural-migration-');
    cpSync(MIGRATIONS_FOLDER, migrationDirectory, { recursive: true });
    const journalPath = path.join(migrationDirectory, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
    journal.entries.pop();
    writeFileSync(journalPath, JSON.stringify(journal));

    const database = await createDatabase(testConfig(), silentLogger);
    open.push(database);
    await database.migrate(migrationDirectory);
    const household = await database.db.execute(sql`
      insert into households (email, name)
      values ('cultural@example.com', 'Cultural Household')
      returning id
    `);
    const event = await database.db.execute(sql`
      insert into events (slug, name, timezone, survey_opens_at, survey_closes_at, config_snapshot, config_hash)
      values ('pongal-2027', 'Pongal 2027', 'America/New_York', now(), now() + interval '1 day', '{}', 'test')
      returning id
    `);
    const registration = await database.db.execute(sql`
      insert into registrations (event_id, household_id, contact_name, contact_email, contact_mobile_e164, total_cents)
      values (${event.rows[0].id}, ${household.rows[0].id}, 'Cultural Household', 'cultural@example.com', '+16035550123', 3500)
      returning id
    `);
    const performance = await database.db.execute(sql`
      insert into registration_performances
        (registration_id, title, participant_names, participant_count, duration_minutes, compere_introduction)
      values (${registration.rows[0].id}, 'Family Dance', 'Family group', 2, 5, 'A traditional dance.')
      returning id
    `);

    await database.migrate();
    const preserved = await database.db.execute(sql`
      select title, participant_names, compere_introduction
      from registration_performances
      where id = ${performance.rows[0].id}
    `);
    expect(preserved.rows[0]).toEqual({
      title: 'Family Dance',
      participant_names: 'Family group',
      compere_introduction: 'A traditional dance.',
    });
    await expect(database.db.execute(sql`
      update registration_performances
      set participant_names = null, compere_introduction = null
      where id = ${performance.rows[0].id}
    `)).resolves.toBeDefined();
    const eventColumn = await database.db.execute(sql`
      select is_nullable
      from information_schema.columns
      where table_name = 'events' and column_name = 'cultural_edit_deadline_date'
    `);
    expect(eventColumn.rows[0].is_nullable).toBe('YES');
  });

  it('Portal token uniqueness and foreign keys', async () => {
    const database = await migratedMemoryDb();
    open.push(database);
    const household = await database.db.execute(sql`
      insert into households (email, name)
      values ('priya@example.com', 'Priya')
      returning id
    `);
    const householdId = household.rows[0].id;
    const event = await database.db.execute(sql`
      insert into events (slug, name, timezone, survey_opens_at, survey_closes_at, config_snapshot, config_hash)
      values ('pongal-2027', 'Pongal 2027', 'America/New_York', now(), now() + interval '1 day', '{}', 'test')
      returning id
    `);
    const eventId = event.rows[0].id;
    await database.db.execute(sql`
      insert into household_auth (household_id, google_sub, email_verified_at)
      values (${householdId}, 'google-priya', now())
    `);
    const registration = await database.db.execute(sql`
      insert into registrations (event_id, household_id, contact_name, contact_email, contact_mobile_e164, total_cents)
      values (${eventId}, ${householdId}, 'Priya', 'priya@example.com', '+16035550123', 3500)
      returning id
    `);
    const registrationId = registration.rows[0].id;

    await database.db.execute(sql`
      insert into household_sessions (household_id, token_hash, expires_at)
      values (${householdId}, 'session-hash', now() + interval '1 day')
    `);
    await expect(database.db.execute(sql`
      insert into household_sessions (household_id, token_hash, expires_at)
      values (${householdId}, 'session-hash', now() + interval '1 day')
    `)).rejects.toThrow();

    await database.db.execute(sql`
      insert into email_verification_tokens (household_id, token_hash, expires_at)
      values (${householdId}, 'verification-hash', now() + interval '1 day')
    `);
    await database.db.execute(sql`
      insert into registration_access_tokens (registration_id, token_hash, expires_at)
      values (${registrationId}, 'guest-hash', now() + interval '1 day')
    `);
    await database.db.execute(sql`
      insert into registration_passes (registration_id, token_hash, encrypted_token, encryption_iv, auth_tag)
      values (${registrationId}, 'pass-hash', 'encrypted', 'iv', 'tag')
    `);

    await expect(database.db.execute(sql`
      insert into registration_access_tokens (registration_id, token_hash, expires_at)
      values ('00000000-0000-0000-0000-000000000001', 'orphan-hash', now() + interval '1 day')
    `)).rejects.toThrow();
  });

  it('Restart with no new migrations', async () => {
    const database = await migratedMemoryDb();
    open.push(database);
    await createHousehold(database.db, { email: 'a@example.com', name: 'A' }, 'public');
    const before = await database.db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    await database.migrate();
    const after = await database.db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    expect(after.rows[0].n).toBe(before.rows[0].n);
    expect((await findActiveByEmail(database.db, 'a@example.com')).name).toBe('A');
  });

  it('Failed migration', async () => {
    const database = await migratedMemoryDb();
    open.push(database);
    const folder = migrationsWithExtra('9999_broken', 'CREATE TABLE "half_done" ("id" int);\n--> statement-breakpoint\nSELECT * FROM "no_such_table";');
    const before = await database.db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    await expect(database.migrate(folder)).rejects.toThrow();
    expect(await tableNames(database.db)).not.toContain('half_done');
    const applied = await database.db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    expect(applied.rows[0].n).toBe(before.rows[0].n);
  });
});
