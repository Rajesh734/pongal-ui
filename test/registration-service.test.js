import { afterEach, describe, expect, it } from 'vitest';
import { loadEventConfigs } from '../src/core/event-config.js';
import { seedEvents } from '../src/db/seed-events.js';
import {
  changeHistory,
  households,
  registrationAccessTokens,
  registrationAttendees,
  registrationPasses,
  registrationPayments,
  registrationRefunds,
  registrations,
} from '../src/db/schema/index.js';
import { eq } from 'drizzle-orm';
import { buildRegistrationSchema, validateRegistration } from '../src/shared/registration-schema.js';
import {
  calculateRegistrationBalance,
  cancelEventForRefunds,
  confirmRegistrationPayment,
  completeRegistrationRefund,
  createRegistration,
  declarePaymentSent,
  enableRegistrationEdit,
  findRegistrationByAccessToken,
  RegistrationConflictError,
  RegistrationOwnershipError,
  updateRegistration,
  updateRefundNotificationStatus,
} from '../src/modules/registration/service.js';
import { revealProtectedPass } from '../src/modules/registration/pass-tokens.js';
import { migratedMemoryDb } from './helpers.js';

const databases = [];
const now = new Date('2026-11-23T12:00:00Z');

afterEach(async () => {
  while (databases.length) await databases.pop().close();
});

async function setup() {
  const database = await migratedMemoryDb();
  databases.push(database);
  const eventConfig = loadEventConfigs('config/events')[0];
  await seedEvents(database.db, [eventConfig], { info() {} });
  const [event] = await database.db.select().from((await import('../src/db/schema/index.js')).events).where(eq((await import('../src/db/schema/index.js')).events.slug, 'pongal-2027'));
  return { database, event, schema: buildRegistrationSchema(event.configSnapshot.registration) };
}

function validForm(overrides = {}) {
  return {
    contactName: 'Priya',
    contactEmail: 'Priya@Example.com',
    mobileCountryCode: '+1',
    mobileNumber: '6031234567',
    attendees: [
      { name: 'Priya', ageBand: '11_plus', willingToVolunteer: true, volunteerRoles: ['registration_desk'] },
      { name: 'Arun', ageBand: '5_to_10', willingToVolunteer: false, volunteerRoles: [] },
      { name: 'Nila', ageBand: 'under_5', willingToVolunteer: false, volunteerRoles: [] },
    ],
    performances: [],
    ...overrides,
  };
}

describe('registration service', () => {
  it('calculates remaining due and refund after completed refunds', () => {
    expect(calculateRegistrationBalance(9500, [
      { status: 'confirmed', amountCents: 6000 },
      { status: 'pending', amountCents: 3500 },
    ])).toEqual({
      confirmedPaymentsCents: 6000,
      completedRefundsCents: 0,
      amountDueCents: 3500,
      refundDueCents: 0,
    });

    expect(calculateRegistrationBalance(6000, [
      { status: 'confirmed', amountCents: 9500 },
    ], [{ amountCents: 2000 }])).toEqual({
      confirmedPaymentsCents: 9500,
      completedRefundsCents: 2000,
      amountDueCents: 0,
      refundDueCents: 1500,
    });

    expect(calculateRegistrationBalance(9500, [
      { status: 'confirmed', amountCents: 10000 },
    ], [{ amountCents: 500 }])).toMatchObject({
      amountDueCents: 0,
      refundDueCents: 0,
    });

    expect(calculateRegistrationBalance(6000, [
      { status: 'confirmed', amountCents: 6000 },
    ], [], true)).toEqual({
      confirmedPaymentsCents: 6000,
      completedRefundsCents: 0,
      amountDueCents: 0,
      refundDueCents: 6000,
    });
  });

  it('records one completed refund with organizer history and retryable notification state', async () => {
    const { database, event, schema } = await setup();
    const { data } = validateRegistration(schema, validForm());
    const created = await createRegistration(database.db, { event, data, now });
    const qrEncryptionKey = Buffer.alloc(32, 43).toString('base64');
    await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
      now,
    });
    await database.db.update(registrations)
      .set({ totalCents: 3500 })
      .where(eq(registrations.id, created.registration.id));

    const completedAt = new Date(now.getTime() + 1000);
    const completed = await completeRegistrationRefund(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      zelleDestination: 'priya@example.com',
      zelleReference: 'ZELLE-REFUND-1',
      now: completedAt,
    });
    expect(completed.refund).toMatchObject({
      registrationId: created.registration.id,
      amountCents: 2500,
      completedBy: 'organizer@example.com',
      completedAt,
      zelleDestination: 'priya@example.com',
      zelleReference: 'ZELLE-REFUND-1',
      notificationStatus: 'pending',
    });
    const history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, completed.refund.id));
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      entityType: 'registration_refund',
      action: 'create',
      actor: 'organizer@example.com',
    });

    const failed = await updateRefundNotificationStatus(database.db, {
      eventId: event.id,
      refundId: completed.refund.id,
      adminEmail: 'organizer@example.com',
      status: 'failed',
      now: new Date(now.getTime() + 2000),
    });
    expect(failed.refund.notificationStatus).toBe('failed');
    expect(failed.refund.notificationSentAt).toBeNull();
    const resent = await updateRefundNotificationStatus(database.db, {
      eventId: event.id,
      refundId: completed.refund.id,
      adminEmail: 'organizer@example.com',
      status: 'sent',
      now: new Date(now.getTime() + 3000),
    });
    expect(resent.refund).toMatchObject({
      id: completed.refund.id,
      amountCents: 2500,
      notificationStatus: 'sent',
      notificationSentAt: new Date(now.getTime() + 3000),
    });
    const refunds = await database.db.select().from(registrationRefunds)
      .where(eq(registrationRefunds.registrationId, created.registration.id));
    expect(refunds).toHaveLength(1);
    await expect(completeRegistrationRefund(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      zelleDestination: 'priya@example.com',
      zelleReference: 'ZELLE-DUPLICATE',
      now: new Date(now.getTime() + 4000),
    })).rejects.toThrow('There is no refund currently due for this registration.');
  });

  it('cancels an event and refunds the full confirmed payment with Zelle transfer details', async () => {
    const { database, event, schema } = await setup();
    const { data } = validateRegistration(schema, validForm({
      attendees: [{ name: 'Priya', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] }],
    }));
    const created = await createRegistration(database.db, { event, data, now });
    await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey: Buffer.alloc(32, 43).toString('base64'),
      now,
    });

    const cancelled = await cancelEventForRefunds(database.db, {
      eventId: event.id,
      adminEmail: 'organizer@example.com',
      now,
    });
    expect(cancelled.cancelledBy).toBe('organizer@example.com');
    expect(cancelled.cancelledAt).toEqual(now);

    expect(() => completeRegistrationRefund(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      zelleDestination: 'not-a-zelle-id',
      zelleReference: 'ZELLE-INVALID',
      now,
    })).toThrow('Enter the Zelle email address or phone number used for the refund.');

    const completed = await completeRegistrationRefund(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      zelleDestination: '+16031234567',
      zelleReference: 'ZELLE-CANCEL-1',
      now: new Date(now.getTime() + 1000),
    });
    expect(completed.balance.refundDueCents).toBe(3500);
    expect(completed.refund).toMatchObject({
      amountCents: 3500,
      zelleDestination: '+16031234567',
      zelleReference: 'ZELLE-CANCEL-1',
    });

    const history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, event.id));
    expect(history.at(-1)).toMatchObject({ entityType: 'event', action: 'update', actor: 'organizer@example.com' });
  });

  it('creates a guest registration with pending payment and secure access', async () => {
    const { database, event, schema } = await setup();
    const validation = validateRegistration(schema, validForm({
      whatsappSameAsMobile: 'yes',
      whatsappConsent: false,
      suggestions: 'Please keep the venue affordable.',
    }));
    expect(validation.ok).toBe(true);
    const created = await createRegistration(database.db, { event, data: validation.data, now });

    expect(created.registration.status).toBe('payment_pending');
    expect(created.registration.totalCents).toBe(6000);
    expect(created.registration.suggestions).toBe('Please keep the venue affordable.');
    expect(created.registration.contactWhatsappE164).toBe('+16031234567');
    expect(created.registration.whatsappConsentAt).toBeNull();
    expect(created.household.whatsappE164).toBe('+16031234567');
    expect(created.household.whatsappConsentAt).toBeNull();
    expect(created.payment.status).toBe('pending');
    expect(created.payment.amountCents).toBe(6000);
    expect(created.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [storedToken] = await database.db.select().from(registrationAccessTokens).where(eq(registrationAccessTokens.registrationId, created.registration.id));
    expect(storedToken.tokenHash).not.toContain(created.accessToken);

    const retrieved = await findRegistrationByAccessToken(database.db, created.accessToken, new Date(now.getTime() + 1000));
    expect(retrieved.registration.id).toBe(created.registration.id);
    expect(retrieved.attendees.map((attendee) => attendee.name)).toEqual(['Priya', 'Arun', 'Nila']);
    const registrationHistory = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, created.registration.id));
    expect(registrationHistory).toHaveLength(1);
    expect(registrationHistory[0].snapshot.attendees).toHaveLength(3);
    expect(registrationHistory[0].snapshot.payment.status).toBe('pending');
  });

  it('normalizes and links a signed-in registration to its household', async () => {
    const { database, event, schema } = await setup();
    const form = validateRegistration(schema, validForm());
    const [household] = await database.db.insert(households).values({ email: 'priya@example.com', name: 'Priya' }).returning();
    const created = await createRegistration(database.db, { event, data: form.data, householdId: household.id, now });
    expect(created.household.id).toBe(household.id);
    expect(created.registration.householdId).toBe(household.id);
  });

  it('rejects a signed-in household with a different contact email', async () => {
    const { database, event, schema } = await setup();
    const form = validateRegistration(schema, validForm());
    const [household] = await database.db.insert(households).values({ email: 'other@example.com', name: 'Other' }).returning();
    await expect(createRegistration(database.db, { event, data: form.data, householdId: household.id, now })).rejects.toBeInstanceOf(RegistrationOwnershipError);
  });

  it('rejects duplicate active registrations for one household and event', async () => {
    const { database, event, schema } = await setup();
    const form = validateRegistration(schema, validForm());
    await createRegistration(database.db, { event, data: form.data, now });
    await expect(createRegistration(database.db, { event, data: form.data, now })).rejects.toBeInstanceOf(RegistrationConflictError);
    expect(await database.db.select().from(registrations)).toHaveLength(1);
    expect(await database.db.select().from(registrationPayments)).toHaveLength(1);
  });

  it('audits registration edits and resets previous payment declarations', async () => {
    const { database, event, schema } = await setup();
    const original = validateRegistration(schema, validForm({ suggestions: 'Original suggestion' }));
    const created = await createRegistration(database.db, { event, data: original.data, now });
    const updated = validateRegistration(schema, validForm({
      suggestions: 'Updated suggestion',
      attendees: [{ name: 'Priya', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] }],
    }));
    await database.db.update(registrationPayments).set({ payerName: 'Priya', zelleReference: 'ref', declaredAt: now }).where(eq(registrationPayments.registrationId, created.registration.id));
    await enableRegistrationEdit(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      now,
    });

    const result = await updateRegistration(database.db, { event, registrationId: created.registration.id, data: updated.data, now: new Date(now.getTime() + 1000) });
    expect(result.registration.totalCents).toBe(3500);
    expect(result.registration.suggestions).toBe('Updated suggestion');
    expect(result.payment).toMatchObject({ status: 'pending', amountCents: 3500, payerName: null, zelleReference: null, declaredAt: null });

    const [stored] = await database.db.select().from(registrations).where(eq(registrations.id, created.registration.id));
    expect(stored.suggestions).toBe('Updated suggestion');
    const history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, created.registration.id));
    expect(history.map((entry) => entry.action)).toEqual(['create', 'update', 'update']);
    expect(history[2].snapshot.attendees).toHaveLength(1);
  });

  it('preserves cultural performances when a full edit is saved after the cultural cutoff', async () => {
    const { database, event, schema } = await setup();
    const originalPerformance = {
      title: 'Family Dance',
      participantNames: 'Priya and Arun',
      participantCount: 2,
      durationMinutes: 5,
      compereIntroduction: 'A family dance.',
    };
    const original = validateRegistration(schema, validForm({ performances: [originalPerformance] }));
    const created = await createRegistration(database.db, { event, data: original.data, now });
    await enableRegistrationEdit(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      now,
    });
    const submitted = validateRegistration(schema, validForm({
      suggestions: 'Non-cultural edit is allowed.',
      performances: [{ ...originalPerformance, title: 'Changed after cutoff' }],
    }));
    const closedEvent = { ...event, culturalEditDeadlineDate: '2026-11-23' };

    const result = await updateRegistration(database.db, {
      event: closedEvent,
      registrationId: created.registration.id,
      data: submitted.data,
      now: new Date('2026-11-24T05:00:00.000Z'),
    });

    expect(result.registration.suggestions).toBe('Non-cultural edit is allowed.');
    expect(result.performances).toHaveLength(1);
    expect(result.performances[0].title).toBe('Family Dance');
  });

  it('consumes edit permission while preserving confirmed payments, the QR token, and removed attendee rows', async () => {
    const { database, event, schema } = await setup();
    const original = validateRegistration(schema, validForm());
    const created = await createRegistration(database.db, { event, data: original.data, now });
    const originalAttendees = await database.db.select().from(registrationAttendees)
      .where(eq(registrationAttendees.registrationId, created.registration.id));
    const qrEncryptionKey = Buffer.alloc(32, 37).toString('base64');
    const confirmed = await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
      now,
    });
    await enableRegistrationEdit(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      now,
    });
    const edited = validateRegistration(schema, validForm({
      attendees: [
        {
          attendeeId: originalAttendees[0].id,
          name: 'Priya',
          ageBand: '11_plus',
          willingToVolunteer: false,
          volunteerRoles: [],
        },
        { name: 'New Attendee', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] },
      ],
    }));

    const result = await updateRegistration(database.db, {
      event,
      registrationId: created.registration.id,
      data: edited.data,
      actor: 'priya@example.com',
      now: new Date(now.getTime() + 1000),
    });

    expect(result.registration).toMatchObject({
      totalCents: 7000,
      status: 'confirmed',
      editEnabled: false,
    });
    expect(result.balance).toMatchObject({
      confirmedPaymentsCents: 6000,
      amountDueCents: 1000,
      refundDueCents: 0,
    });
    const paymentRows = await database.db.select().from(registrationPayments)
      .where(eq(registrationPayments.registrationId, created.registration.id));
    expect(paymentRows).toHaveLength(1);
    expect(paymentRows[0]).toMatchObject({
      id: confirmed.payment.id,
      status: 'confirmed',
      amountCents: 6000,
      confirmedBy: 'organizer@example.com',
    });

    const attendeeRows = await database.db.select().from(registrationAttendees)
      .where(eq(registrationAttendees.registrationId, created.registration.id));
    expect(attendeeRows).toHaveLength(4);
    expect(attendeeRows.find((attendee) => attendee.id === originalAttendees[0].id).deletedAt).toBeNull();
    expect(attendeeRows.filter((attendee) => attendee.deletedAt)).toHaveLength(2);
    expect(attendeeRows.filter((attendee) => !attendee.deletedAt).map((attendee) => attendee.name)).toEqual(['Priya', 'New Attendee']);

    const [storedPass] = await database.db.select().from(registrationPasses)
      .where(eq(registrationPasses.registrationId, created.registration.id));
    expect(storedPass.tokenHash).toBe(confirmed.pass.tokenHash);
    const history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, created.registration.id));
    expect(history.at(-1)).toMatchObject({
      actor: 'priya@example.com',
      snapshot: {
        before: { attendees: expect.arrayContaining([expect.objectContaining({ name: 'Arun' })]) },
        after: { attendees: expect.arrayContaining([expect.objectContaining({ name: 'New Attendee' })]) },
      },
    });
    const [consumed] = await database.db.select().from(registrations).where(eq(registrations.id, created.registration.id));
    await expect(updateRegistration(database.db, {
      event,
      registrationId: created.registration.id,
      data: edited.data,
      now: new Date(now.getTime() + 2000),
    })).rejects.toThrow('Registration editing is not enabled for this family.');
    expect(consumed.editEnabled).toBe(false);
  });

  it('allows only one of two concurrent saves to consume an edit permission', async () => {
    const { database, event, schema } = await setup();
    const { data } = validateRegistration(schema, validForm());
    const created = await createRegistration(database.db, { event, data, now });
    const edited = validateRegistration(schema, validForm({
      attendees: [{ name: 'Priya', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] }],
    }));
    await enableRegistrationEdit(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      now,
    });

    const attempts = await Promise.allSettled([1, 2].map(() => updateRegistration(database.db, {
      event,
      registrationId: created.registration.id,
      data: edited.data,
      now: new Date(now.getTime() + 1000),
    })));

    expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter(({ status }) => status === 'rejected')).toHaveLength(1);
    const [registration] = await database.db.select().from(registrations).where(eq(registrations.id, created.registration.id));
    expect(registration.editEnabled).toBe(false);
    const history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, created.registration.id));
    expect(history.filter((entry) => entry.snapshot.before)).toHaveLength(1);
  });

  it('confirms a supplemental payment with the existing pass and rejects stale declarations', async () => {
    const { database, event, schema } = await setup();
    const { data } = validateRegistration(schema, validForm());
    const created = await createRegistration(database.db, { event, data, now });
    const originalAttendees = await database.db.select().from(registrationAttendees)
      .where(eq(registrationAttendees.registrationId, created.registration.id));
    const qrEncryptionKey = Buffer.alloc(32, 41).toString('base64');
    const firstPayment = await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
      now,
    });
    await enableRegistrationEdit(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      now,
    });
    const edited = validateRegistration(schema, validForm({
      attendees: [
        ...originalAttendees.map((attendee) => ({
          attendeeId: attendee.id,
          name: attendee.name,
          ageBand: attendee.ageBand,
          willingToVolunteer: false,
          volunteerRoles: [],
        })),
        { name: 'New attendee', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] },
      ],
    }));
    await updateRegistration(database.db, {
      event,
      registrationId: created.registration.id,
      data: edited.data,
      now: new Date(now.getTime() + 1000),
    });
    const supplemental = await declarePaymentSent(database.db, {
      registrationId: created.registration.id,
      payerName: 'Priya',
      zelleReference: 'ZELLE-SECOND',
      now: new Date(now.getTime() + 2000),
    });
    expect(supplemental).toMatchObject({ status: 'pending', amountCents: 3500, declaredAt: expect.any(Date) });

    const confirmed = await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
      now: new Date(now.getTime() + 3000),
    });
    expect(confirmed.alreadyConfirmed).toBe(false);
    expect(confirmed.token).toBe(firstPayment.token);
    expect(confirmed.pass.id).toBe(firstPayment.pass.id);
    expect(confirmed.payment).toMatchObject({ status: 'confirmed', amountCents: 3500 });
    const repeated = await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
      now: new Date(now.getTime() + 4000),
    });
    expect(repeated.alreadyConfirmed).toBe(true);
    expect(repeated.token).toBe(firstPayment.token);

    const staleData = validateRegistration(schema, validForm({ contactEmail: 'sita@example.com' }));
    const staleCreated = await createRegistration(database.db, { event, data: staleData.data, now });
    const staleOriginalAttendees = await database.db.select().from(registrationAttendees)
      .where(eq(registrationAttendees.registrationId, staleCreated.registration.id));
    await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: staleCreated.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
      now,
    });
    await enableRegistrationEdit(database.db, {
      eventId: event.id,
      registrationId: staleCreated.registration.id,
      adminEmail: 'organizer@example.com',
      now,
    });
    const staleEdit = validateRegistration(schema, validForm({
      attendees: [
        ...staleOriginalAttendees.map((attendee) => ({
          attendeeId: attendee.id,
          name: attendee.name,
          ageBand: attendee.ageBand,
          willingToVolunteer: false,
          volunteerRoles: [],
        })),
        { name: 'New attendee', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] },
      ],
    }));
    await updateRegistration(database.db, {
      event,
      registrationId: staleCreated.registration.id,
      data: staleEdit.data,
      now: new Date(now.getTime() + 1000),
    });
    const pendingSupplemental = await declarePaymentSent(database.db, {
      registrationId: staleCreated.registration.id,
      payerName: 'Priya',
      zelleReference: 'ZELLE-STALE',
      now: new Date(now.getTime() + 2000),
    });
    await database.db.update(registrations)
      .set({ totalCents: 9000 })
      .where(eq(registrations.id, staleCreated.registration.id));
    await expect(confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: staleCreated.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
      now: new Date(now.getTime() + 3000),
    })).rejects.toThrow('The additional payment amount no longer matches the outstanding balance.');
    const [unchangedPending] = await database.db.select().from(registrationPayments)
      .where(eq(registrationPayments.id, pendingSupplemental.id));
    expect(unchangedPending).toMatchObject({ status: 'pending', amountCents: 3500 });
  });

  it('confirms payment once and issues a recoverable encrypted pass', async () => {
    const { database, event, schema } = await setup();
    const { data } = validateRegistration(schema, validForm());
    const created = await createRegistration(database.db, { event, data, now });
    const qrEncryptionKey = Buffer.alloc(32, 17).toString('base64');

    const confirmed = await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
      now,
    });
    expect(confirmed.registration.status).toBe('confirmed');
    expect(confirmed.payment.status).toBe('confirmed');
    expect(confirmed.pass.tokenHash).not.toContain(confirmed.token);
    expect(confirmed.pass.encryptedToken).not.toContain(confirmed.token);
    expect(revealProtectedPass(confirmed.pass, qrEncryptionKey)).toBe(confirmed.token);

    const repeated = await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
      now: new Date(now.getTime() + 1000),
    });
    expect(repeated.alreadyConfirmed).toBe(true);
    expect(repeated.token).toBe(confirmed.token);
  });
});