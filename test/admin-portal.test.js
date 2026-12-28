import { afterEach, describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp } from '../src/server.js';
import { loadEventConfigs } from '../src/core/event-config.js';
import { seedEvents } from '../src/db/seed-events.js';
import { changeHistory, checkInPermissions, events, feedbackSubmissions, registrationAttendees, registrationPasses, registrationPayments, registrationPerformances, registrationRefunds, registrations } from '../src/db/schema/index.js';
import { eq } from 'drizzle-orm';
import { confirmRegistrationPayment, createRegistration, declarePaymentSent, enableRegistrationEdit, updateRegistration } from '../src/modules/registration/service.js';
import { revealProtectedPass } from '../src/modules/registration/pass-tokens.js';
import { createOrLinkGoogleHousehold } from '../src/modules/auth/service.js';
import { buildRegistrationSchema, validateRegistration } from '../src/shared/registration-schema.js';
import { migratedMemoryDb, testConfig } from './helpers.js';

const TEAM_DOMAIN = 'organizers.example.cloudflareaccess.com';
const AUDIENCE = 'pongal-admin-aud';
const APP_BASE_URL = 'https://portal.example.org';
const QR_KEY = Buffer.alloc(32, 23).toString('base64');

let app;
let database;
let adminToken;
let confirmationEmails;
let refundEmails;
let refundEmailResult;

afterEach(async () => {
  await app?.close();
  await database?.close();
  app = undefined;
  database = undefined;
  adminToken = undefined;
  confirmationEmails = undefined;
  refundEmails = undefined;
  refundEmailResult = undefined;
});

async function setup({ refundEmailSent = true } = {}) {
  database = await migratedMemoryDb();
  await seedEvents(database.db, loadEventConfigs('config/events'), { info() {} });
  const [event] = await database.db.select().from(events).where(eq(events.slug, 'pongal-2027'));
  const schema = buildRegistrationSchema(event.configSnapshot.registration);
  const { data } = validateRegistration(schema, {
    contactName: '=Household',
    contactEmail: 'priya@example.com',
    mobileCountryCode: '+1',
    mobileNumber: '6031234567',
    suggestions: 'Please keep the venue comfortable and affordable.',
    attendees: [
      { name: '=2+2', ageBand: '11_plus', willingToVolunteer: true, volunteerRoles: ['registration_desk', 'photography'] },
      { name: 'Nila', ageBand: 'under_5', willingToVolunteer: false, volunteerRoles: [] },
    ],
    performances: [{ title: 'Family Dance', participantNames: 'Family group', participantCount: 2, durationMinutes: 5, compereIntroduction: 'A traditional dance.' }],
  });
  const created = await createRegistration(database.db, { event, data });
  await declarePaymentSent(database.db, {
    registrationId: created.registration.id,
    payerName: '=SUM(A1:A2)',
    zelleReference: 'ZELLE-12345',
  });

  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'admin-key';
  jwk.alg = 'RS256';
  jwk.use = 'sig';
  const jwks = createLocalJWKSet({ keys: [jwk] });
  adminToken = await new SignJWT({ email: 'organizer@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'admin-key' })
    .setIssuer(`https://${TEAM_DOMAIN}`)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);

  confirmationEmails = [];
  refundEmails = [];
  refundEmailResult = refundEmailSent;
  app = await buildApp(testConfig({
    APP_BASE_URL,
    QR_PASS_ENCRYPTION_KEY: QR_KEY,
    CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    CF_ACCESS_AUD: AUDIENCE,
  }), {
    database,
    jwks,
    mailer: {
      sendRegistrationConfirmedEmail: async (message) => {
        confirmationEmails.push(message);
        return true;
      },
      sendRefundEmail: async (message) => {
        refundEmails.push(message);
        return refundEmailResult;
      },
    },
  });
  return { event, created };
}

const adminHeaders = () => ({ 'cf-access-jwt-assertion': adminToken });

function adminForm(page, payload = {}) {
  const csrfToken = page.body.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const setCookies = Array.isArray(page.headers['set-cookie']) ? page.headers['set-cookie'] : [page.headers['set-cookie']].filter(Boolean);
  const csrfCookie = setCookies.find((cookie) => cookie.startsWith('pongal_csrf='))?.split(';')[0];
  return {
    headers: { ...adminHeaders(), origin: APP_BASE_URL, cookie: csrfCookie },
    payload: { ...payload, _csrf: csrfToken },
  };
}

describe('organizer portal reports', () => {
  it('separates admin pages and filters registrations by payment status', async () => {
    await setup();
    const home = await app.inject({ url: '/admin', headers: adminHeaders() });
    expect(home.statusCode).toBe(200);
    for (const route of ['/admin/registrations', '/admin/registration-deadline', '/admin/cultural-program', '/admin/payments', '/admin/refunds', '/admin/volunteers', '/admin/feedback', '/admin/check-in-access']) {
      expect(home.body).toContain(route);
    }
    expect(home.body).toContain('aria-label="Organizer navigation"');
    expect(home.body).toContain('aria-label="Organizer mobile navigation"');
    expect(home.body).not.toContain('class="admin-nav"');
    expect(home.body).toContain('<a href="/admin" aria-current="page">Dashboard</a>');
    expect(home.body).toContain('<a href="/admin/cultural-program">Cultural program</a>');
    expect(home.body).toContain('<a href="/check-in">Scan Passes</a>');

    const pending = await app.inject({ url: '/admin/registrations?event=pongal-2027&status=payment_pending', headers: adminHeaders() });
    expect(pending.statusCode).toBe(200);
    expect(pending.body).toContain('=Household');
    expect(pending.body).toContain('Family Dance (5 min)');
    expect(pending.body).toContain('Payment pending');
    expect(pending.body).toContain('Please keep the venue comfortable and affordable.');
    expect(pending.body).toContain('<th>Household</th><th>Attendee</th><th>Age group</th>');
    expect(pending.body).toMatch(/<td rowspan="\d+" class="household-cell">\s*<strong>=Household/);
    expect(pending.body).not.toContain('<th>Email</th>');
    const confirmed = await app.inject({ url: '/admin/registrations?event=pongal-2027&status=confirmed', headers: adminHeaders() });
    expect(confirmed.body).toContain('No registrations match these filters.');
  });

  it('enables one registration edit with CSRF, active-registration checks, and organizer history', async () => {
    const { event, created } = await setup();
    const url = `/admin/registrations/${created.registration.id}/enable-edit?event=${event.slug}&status=all`;
    const page = await app.inject({ url: `/admin/registrations?event=${event.slug}`, headers: adminHeaders() });
    expect(page.body).toContain('Enable edit mode');

    const csrfDenied = await app.inject({ method: 'POST', url, headers: adminHeaders(), payload: {} });
    expect(csrfDenied.statusCode).toBe(403);

    const enabled = await app.inject({ method: 'POST', url, ...adminForm(page) });
    expect(enabled.statusCode).toBe(303);
    const enabledPage = await app.inject({ url: enabled.headers.location, headers: adminHeaders() });
    expect(enabledPage.body).toContain('Registration editing enabled.');
    expect(enabledPage.body).toContain('Editing enabled');
    expect(enabledPage.body).not.toContain('Enable edit mode');

    const [updated] = await database.db.select().from(registrations).where(eq(registrations.id, created.registration.id));
    expect(updated).toMatchObject({
      editEnabled: true,
      editEnabledBy: 'organizer@example.com',
    });
    expect(updated.editEnabledAt).toBeTruthy();
    const history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, created.registration.id));
    expect(history.at(-1)).toMatchObject({
      entityType: 'registration',
      action: 'update',
      actor: 'organizer@example.com',
      snapshot: { editPermission: { enabled: true, enabledBy: 'organizer@example.com' } },
    });

    await database.db.update(registrations).set({ status: 'cancelled', editEnabled: false }).where(eq(registrations.id, created.registration.id));
    const cancelled = await app.inject({ method: 'POST', url, ...adminForm(page) });
    expect(cancelled.statusCode).toBe(404);
    const [cancelledRegistration] = await database.db.select().from(registrations).where(eq(registrations.id, created.registration.id));
    expect(cancelledRegistration.editEnabled).toBe(false);

    await database.db.update(registrations)
      .set({ status: 'confirmed', deletedAt: new Date() })
      .where(eq(registrations.id, created.registration.id));
    const deleted = await app.inject({ method: 'POST', url, ...adminForm(page) });
    expect(deleted.statusCode).toBe(404);
    const [deletedRegistration] = await database.db.select().from(registrations).where(eq(registrations.id, created.registration.id));
    expect(deletedRegistration.editEnabled).toBe(false);
  });

  it('confirms a supplemental payment, emails the household, and keeps its existing pass', async () => {
    const { event, created } = await setup();
    const qrEncryptionKey = QR_KEY;
    const firstPayment = await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey,
    });
    await enableRegistrationEdit(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
    });
    const originalAttendees = await database.db.select().from(registrationAttendees)
      .where(eq(registrationAttendees.registrationId, created.registration.id));
    const schema = buildRegistrationSchema(event.configSnapshot.registration);
    const update = validateRegistration(schema, {
      contactName: created.registration.contactName,
      contactEmail: created.registration.contactEmail,
      mobileCountryCode: '+1',
      mobileNumber: '6031234567',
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
      performances: [],
    });
    expect(update.ok).toBe(true);
    await updateRegistration(database.db, {
      event,
      registrationId: created.registration.id,
      data: update.data,
    });
    await declarePaymentSent(database.db, {
      registrationId: created.registration.id,
      payerName: 'Priya Raman',
      zelleReference: 'ZELLE-SECOND',
    });

    const queue = await app.inject({ url: `/admin/payments?event=${event.slug}`, headers: adminHeaders() });
    expect(queue.body).toContain('Priya Raman');
    expect(queue.body).toContain('ZELLE-SECOND');
    expect(queue.body).toContain('$35.00');
    const confirmed = await app.inject({
      method: 'POST',
      url: `/admin/payments/${created.registration.id}/confirm?event=${event.slug}`,
      ...adminForm(queue),
    });
    expect(confirmed.statusCode).toBe(303);
    expect(confirmationEmails).toHaveLength(1);
    expect(confirmationEmails[0].passToken).toBe(firstPayment.token);
    const [pass] = await database.db.select().from(registrationPasses)
      .where(eq(registrationPasses.registrationId, created.registration.id));
    expect(revealProtectedPass(pass, qrEncryptionKey)).toBe(firstPayment.token);
    const payments = await database.db.select().from(registrationPayments)
      .where(eq(registrationPayments.registrationId, created.registration.id));
    expect(payments.filter((payment) => payment.status === 'confirmed')).toHaveLength(2);

    const statusPage = await app.inject(`/register/access/${created.accessToken}`);
    expect(statusPage.body).toContain('Confirmed payments: $70.00');
    expect(statusPage.body).not.toContain('Remaining balance:');
    expect(statusPage.body).toContain('class="entry-pass"');
  });

  it('records a refund once and retries a failed refund email without duplicating it', async () => {
    const { event, created } = await setup({ refundEmailSent: false });
    await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey: QR_KEY,
    });
    await database.db.update(registrations)
      .set({ totalCents: 1000 })
      .where(eq(registrations.id, created.registration.id));

    const queue = await app.inject({ url: `/admin/refunds?event=${event.slug}`, headers: adminHeaders() });
    expect(queue.statusCode).toBe(200);
    expect(queue.body).toContain('$25.00');
    const completed = await app.inject({
      method: 'POST',
      url: `/admin/refunds/${created.registration.id}/complete?event=${event.slug}`,
      ...adminForm(queue, {
        zelleDestination: 'priya@example.com',
        zelleReference: 'ZELLE-REFUND-1',
      }),
    });
    expect(completed.statusCode).toBe(303);
    expect(completed.headers.location).toBe(`/admin/refunds?event=${event.slug}&refund=email-failed`);
    expect(refundEmails).toHaveLength(1);
    expect(refundEmails[0]).toMatchObject({
      to: 'priya@example.com',
      amountCents: 2500,
      eventName: event.name,
      zelleDestination: 'priya@example.com',
      zelleReference: 'ZELLE-REFUND-1',
    });
    let [refund] = await database.db.select().from(registrationRefunds)
      .where(eq(registrationRefunds.registrationId, created.registration.id));
    expect(refund).toMatchObject({
      amountCents: 2500,
      completedBy: 'organizer@example.com',
      zelleDestination: 'priya@example.com',
      zelleReference: 'ZELLE-REFUND-1',
      notificationStatus: 'failed',
      notificationSentAt: null,
    });

    const retryPage = await app.inject({ url: completed.headers.location, headers: adminHeaders() });
    expect(retryPage.body).toContain('Refund recorded, but the email could not be sent. Try sending it again.');
    expect(retryPage.body).toContain('Completed refunds');
    expect(retryPage.body).toContain(`name="refundIds" value="${refund.id}"`);
    expect(retryPage.body).toContain('Failed');
    expect(retryPage.body).toContain('priya@example.com');
    expect(retryPage.body).toContain('ZELLE-REFUND-1');
    expect(retryPage.body).toContain('Resend selected emails');
    refundEmailResult = true;
    const retried = await app.inject({
      method: 'POST',
      url: `/admin/refunds/resend-emails?event=${event.slug}`,
      ...adminForm(retryPage, { refundIds: refund.id }),
    });
    expect(retried.statusCode).toBe(303);
    expect(retried.headers.location).toBe(`/admin/refunds?event=${event.slug}&email=resent`);
    expect(refundEmails).toHaveLength(2);
    [refund] = await database.db.select().from(registrationRefunds)
      .where(eq(registrationRefunds.registrationId, created.registration.id));
    expect(refund).toMatchObject({
      id: refund.id,
      amountCents: 2500,
      notificationStatus: 'sent',
    });
    expect(refund.notificationSentAt).toBeTruthy();
    expect(await database.db.select().from(registrationRefunds)).toHaveLength(1);
    const completedReport = await app.inject({ url: `/admin/refunds?event=${event.slug}`, headers: adminHeaders() });
    expect(completedReport.body).toContain('Completed refunds');
    expect(completedReport.body).toContain('Sent');
    expect(completedReport.body).toContain('ZELLE-REFUND-1');

    const resentCompleted = await app.inject({
      method: 'POST',
      url: `/admin/refunds/resend-emails?event=${event.slug}`,
      ...adminForm(completedReport, { refundIds: refund.id }),
    });
    expect(resentCompleted.statusCode).toBe(303);
    expect(refundEmails).toHaveLength(3);
    expect(await database.db.select().from(registrationRefunds)).toHaveLength(1);

    const duplicate = await app.inject({
      method: 'POST',
      url: `/admin/refunds/${created.registration.id}/complete?event=${event.slug}`,
      ...adminForm(retryPage, {
        zelleDestination: 'priya@example.com',
        zelleReference: 'ZELLE-DUPLICATE',
      }),
    });
    expect(duplicate.statusCode).toBe(409);
    expect(await database.db.select().from(registrationRefunds)).toHaveLength(1);
  });

  it('cancels an event and refunds each fully paid household with Zelle transfer details', async () => {
    const { event, created } = await setup();
    await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey: QR_KEY,
    });

    const beforeCancellation = await app.inject({ url: `/admin/refunds?event=${event.slug}`, headers: adminHeaders() });
    expect(beforeCancellation.body).toContain('Cancel event for refunds');
    expect(beforeCancellation.body).not.toContain('name="zelleDestination"');

    const cancelled = await app.inject({
      method: 'POST',
      url: `/admin/refunds/cancel-event?event=${event.slug}`,
      ...adminForm(beforeCancellation, { confirmCancellation: 'yes' }),
    });
    expect(cancelled.statusCode).toBe(303);
    expect(cancelled.headers.location).toBe(`/admin/refunds?event=${event.slug}&cancelled=1`);

    const queue = await app.inject({ url: cancelled.headers.location, headers: adminHeaders() });
    expect(queue.body).toContain('Pongal 2027 is cancelled.');
    expect(queue.body).toContain('603-123-4567');
    expect(queue.body).toContain('$35.00');
    expect(queue.body).toContain('name="zelleDestination"');
    expect(queue.body).toContain('name="zelleReference"');

    const partial = await app.inject({
      method: 'POST',
      url: `/admin/refunds/${created.registration.id}/complete?event=${event.slug}`,
      ...adminForm(queue, {
        refundAmountCents: '1000',
        zelleDestination: '6031234567',
        zelleReference: 'ZELLE-PARTIAL',
      }),
    });
    expect(partial.statusCode).toBe(409);
    expect(partial.body).toContain('The refund amount no longer matches the amount due. Reload the refund queue.');
    expect(await database.db.select().from(registrationRefunds)).toHaveLength(0);

    const refunded = await app.inject({
      method: 'POST',
      url: `/admin/refunds/${created.registration.id}/complete?event=${event.slug}`,
      ...adminForm(queue, {
        refundAmountCents: '3500',
        zelleDestination: '6031234567',
        zelleReference: 'ZELLE-CANCEL-1',
      }),
    });
    expect(refunded.statusCode).toBe(303);
    expect(refundEmails.at(-1)).toMatchObject({
      amountCents: 3500,
      zelleDestination: '6031234567',
      zelleReference: 'ZELLE-CANCEL-1',
    });

    const [refund] = await database.db.select().from(registrationRefunds)
      .where(eq(registrationRefunds.registrationId, created.registration.id));
    expect(refund).toMatchObject({
      amountCents: 3500,
      zelleDestination: '6031234567',
      zelleReference: 'ZELLE-CANCEL-1',
    });
    const [storedEvent] = await database.db.select().from(events).where(eq(events.id, event.id));
    expect(storedEvent.cancelledBy).toBe('organizer@example.com');
    expect(storedEvent.cancelledAt).toBeInstanceOf(Date);
    expect((await app.inject('/register')).statusCode).toBe(404);
    const home = await app.inject('/');
    expect(home.body).toContain('Pongal 2027 is cancelled.');
    expect(home.body).not.toContain('Register your household</a>');
    expect(home.body).not.toContain('Register Early:');
    const guestStatus = await app.inject(`/register/access/${created.accessToken}`);
    expect(guestStatus.body).not.toContain('class="entry-pass"');
  });

  it('restricts feedback submissions to organizers and displays submitted venue and ticket preferences', async () => {
    await setup();
    await database.db.insert(feedbackSubmissions).values({
      submissionTiming: 'before_event',
      name: 'Priya Raman',
      email: 'priya@example.com',
      registrationStatus: 'planning_to_register',
      householdPriorities: ['parking_availability', 'ticket_price_value'],
      adultTicketPrice: 'usd_35',
      childTicketPrice: 'usd_25',
      suggestedVenueName: 'Community Hall, Exeter',
      estimatedVenueRentalPrice: 725.5,
      venueNotes: 'Parking nearby.',
      suggestionsFeedback: 'Please keep the venue comfortable.',
      clientIpHash: 'a'.repeat(64),
    });

    const denied = await app.inject('/admin/feedback');
    expect(denied.statusCode).toBe(403);
    const page = await app.inject({ url: '/admin/feedback', headers: adminHeaders() });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<a href="/admin/feedback" aria-current="page">Feedback submissions</a>');
    expect(page.body).toContain('Priya Raman');
    expect(page.body).not.toContain('parking_availability');
    expect(page.body).toContain('Parking Availability');
    expect(page.body).toContain('Community Hall, Exeter');
    expect(page.body).toContain('$725.50');
    expect(page.body).toContain('Please keep the venue comfortable.');
    expect(page.body).not.toContain('a'.repeat(64));
  });

  it('lets organizers update the registration deadline and records the change', async () => {
    await setup();
    const page = await app.inject({ url: '/admin/registration-deadline?event=pongal-2027', headers: adminHeaders() });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('value="2026-12-20"');
    expect(page.body).toContain('close at 12:00 AM on the following day');

    const invalid = await app.inject({
      method: 'POST',
      url: '/admin/registration-deadline',
      ...adminForm(page, { event: 'pongal-2027', deadline: '2026-02-30' }),
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toContain('Enter a valid registration deadline date.');

    const updated = await app.inject({
      method: 'POST',
      url: '/admin/registration-deadline',
      ...adminForm(page, { event: 'pongal-2027', deadline: '2027-01-03' }),
    });
    expect(updated.statusCode).toBe(303);
    expect(updated.headers.location).toBe('/admin/registration-deadline?event=pongal-2027&updated=1');

    const [event] = await database.db.select().from(events).where(eq(events.slug, 'pongal-2027'));
    expect(event.registrationDeadlineDate).toBe('2027-01-03');
    const history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, event.id));
    expect(history.at(-1)).toMatchObject({ entityType: 'event', action: 'update', actor: 'organizer@example.com' });

    const publicForm = await app.inject('/register');
    expect(publicForm.body).toContain('class="registration-deadline__date">January 3, 2027</strong>');
    const home = await app.inject('/');
    expect(home.body).toContain('class="registration-deadline__date">January 3, 2027</strong>');
    expect(home.body).toContain('Please register your household by January 3, 2027, so we can finalize the best venue for our community.');
    await seedEvents(database.db, loadEventConfigs('config/events'), { info() {} });
    const [reseeded] = await database.db.select().from(events).where(eq(events.slug, 'pongal-2027'));
    expect(reseeded.registrationDeadlineDate).toBe('2027-01-03');
  });

  it('lets organizers set, clear, and validate the cultural edit deadline with history', async () => {
    const { event } = await setup();
    const page = await app.inject({ url: '/admin/cultural-program?event=pongal-2027', headers: adminHeaders() });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Cultural edit deadline');
    expect(page.body).toContain('name="clearDeadline"');
    expect(page.body).toContain('name="disableCulturalEdits"');

    const invalid = await app.inject({
      method: 'POST',
      url: '/admin/cultural-program/deadline',
      ...adminForm(page, { event: 'pongal-2027', deadline: '2026-02-30' }),
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toContain('Enter a valid cultural edit deadline.');

    const updated = await app.inject({
      method: 'POST',
      url: '/admin/cultural-program/deadline',
      ...adminForm(page, { event: 'pongal-2027', deadline: '2027-01-10' }),
    });
    expect(updated.statusCode).toBe(303);
    expect(updated.headers.location).toBe('/admin/cultural-program?event=pongal-2027&deadline=updated');
    let [storedEvent] = await database.db.select().from(events).where(eq(events.id, event.id));
    expect(storedEvent.culturalEditDeadlineDate).toBe('2027-01-10');
    expect(storedEvent.culturalEditsDisabled).toBe(false);
    let history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, event.id));
    expect(history.at(-1)).toMatchObject({ entityType: 'event', action: 'update', actor: 'organizer@example.com' });

    const clearPage = await app.inject({ url: '/admin/cultural-program?event=pongal-2027', headers: adminHeaders() });
    const disabled = await app.inject({
      method: 'POST',
      url: '/admin/cultural-program/deadline',
      ...adminForm(clearPage, { event: 'pongal-2027', deadline: '2027-01-10', disableCulturalEdits: 'yes' }),
    });
    expect(disabled.statusCode).toBe(303);
    [storedEvent] = await database.db.select().from(events).where(eq(events.id, event.id));
    expect(storedEvent.culturalEditsDisabled).toBe(true);

    const disabledPage = await app.inject({ url: '/admin/cultural-program?event=pongal-2027', headers: adminHeaders() });
    expect(disabledPage.body).toContain('name="disableCulturalEdits" value="yes" checked');
    const cleared = await app.inject({
      method: 'POST',
      url: '/admin/cultural-program/deadline',
      ...adminForm(disabledPage, { event: 'pongal-2027', deadline: '2027-01-10', clearDeadline: 'yes' }),
    });
    expect(cleared.statusCode).toBe(303);
    expect(cleared.headers.location).toBe('/admin/cultural-program?event=pongal-2027&deadline=cleared');
    [storedEvent] = await database.db.select().from(events).where(eq(events.id, event.id));
    expect(storedEvent.culturalEditDeadlineDate).toBeNull();
    expect(storedEvent.culturalEditsDisabled).toBe(false);
    history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, event.id));
    expect(history.at(-1)).toMatchObject({ entityType: 'event', action: 'update', actor: 'organizer@example.com' });
  });

  it('shows selected-event cultural entries, optional values, and an empty event', async () => {
    const { event, created } = await setup();
    await database.db.update(registrationPerformances)
      .set({ participantNames: null, compereIntroduction: null })
      .where(eq(registrationPerformances.registrationId, created.registration.id));
    const [emptyEvent] = await database.db.insert(events).values({
      slug: 'pongal-2027-empty',
      name: 'Empty Pongal event',
      timezone: event.timezone,
      surveyOpensAt: event.surveyOpensAt,
      surveyClosesAt: event.surveyClosesAt,
      configSnapshot: event.configSnapshot,
      configHash: event.configHash,
    }).returning();

    const page = await app.inject({ url: '/admin/cultural-program?event=pongal-2027', headers: adminHeaders() });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<option value="pongal-2027" selected>');
    expect(page.body).toContain('Family Dance');
    expect(page.body).toContain('priya@example.com');
    expect(page.body).toContain('name="participantNames" type="text" maxlength="150" value=""');
    expect(page.body).toContain('name="compereIntroduction" maxlength="500"></textarea>');

    const emptyPage = await app.inject({ url: `/admin/cultural-program?event=${emptyEvent.slug}`, headers: adminHeaders() });
    expect(emptyPage.statusCode).toBe(200);
    expect(emptyPage.body).toContain('<option value="pongal-2027-empty" selected>');
    expect(emptyPage.body).toContain('No cultural performances are registered for this event.');
    expect(emptyPage.body).not.toContain('Family Dance');
  });

  it('allows organizers to update cultural details after cutoff with validation and history', async () => {
    const { event, created } = await setup();
    await database.db.update(events).set({ culturalEditDeadlineDate: '2020-01-01' }).where(eq(events.id, event.id));
    const [performance] = await database.db.select().from(registrationPerformances)
      .where(eq(registrationPerformances.registrationId, created.registration.id));
    const [registrationBefore] = await database.db.select().from(registrations)
      .where(eq(registrations.id, created.registration.id));
    const [paymentBefore] = await database.db.select().from(registrationPayments)
      .where(eq(registrationPayments.registrationId, created.registration.id));
    const page = await app.inject({ url: '/admin/cultural-program?event=pongal-2027', headers: adminHeaders() });

    const csrfDenied = await app.inject({
      method: 'POST',
      url: `/admin/cultural-program/${performance.id}?event=pongal-2027`,
      headers: adminHeaders(),
      payload: { title: 'Updated dance' },
    });
    expect(csrfDenied.statusCode).toBe(403);

    const invalid = await app.inject({
      method: 'POST',
      url: `/admin/cultural-program/${performance.id}?event=pongal-2027`,
      ...adminForm(page, {
        title: 'Updated dance',
        participantNames: '',
        participantCount: '101',
        durationMinutes: '5',
        compereIntroduction: '',
      }),
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toContain('A performance can include up to 100 performers.');

    const updated = await app.inject({
      method: 'POST',
      url: `/admin/cultural-program/${performance.id}?event=pongal-2027`,
      ...adminForm(page, {
        title: 'Updated dance',
        participantNames: '',
        participantCount: '2',
        durationMinutes: '5',
        compereIntroduction: '',
      }),
    });
    expect(updated.statusCode).toBe(303);
    const [storedPerformance] = await database.db.select().from(registrationPerformances)
      .where(eq(registrationPerformances.id, performance.id));
    expect(storedPerformance).toMatchObject({
      title: 'Updated dance',
      participantNames: null,
      participantCount: 2,
      durationMinutes: 5,
      compereIntroduction: null,
    });
    const [registrationAfter] = await database.db.select().from(registrations)
      .where(eq(registrations.id, created.registration.id));
    const [paymentAfter] = await database.db.select().from(registrationPayments)
      .where(eq(registrationPayments.registrationId, created.registration.id));
    expect(registrationAfter).toEqual(registrationBefore);
    expect(paymentAfter).toEqual(paymentBefore);
    const history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, created.registration.id));
    expect(history.at(-1)).toMatchObject({
      entityType: 'registration',
      action: 'update',
      actor: 'organizer@example.com',
    });
    expect(history.at(-1).snapshot.performance).toMatchObject({ id: performance.id, title: 'Updated dance' });
  });

  it('shows pending payment details and associates volunteer roles to the named attendee', async () => {
    await setup();
    const payments = await app.inject({ url: '/admin/payments?event=pongal-2027', headers: adminHeaders() });
    expect(payments.statusCode).toBe(200);
    expect(payments.body).toContain('ZELLE-12345');
    expect(payments.body).toContain('Payments awaiting organizer verification');

    const volunteers = await app.inject({ url: '/admin/volunteers?event=pongal-2027', headers: adminHeaders() });
    expect(volunteers.statusCode).toBe(200);
    expect(volunteers.body).toContain('=2+2');
    expect(volunteers.body).toContain('Registration desk, Photography');
    expect(volunteers.body).not.toContain('Nila');
    expect(volunteers.body).toContain('<th>Age group</th>');
    expect(volunteers.body).toContain('<td>11+</td>');
    expect(volunteers.body).toContain('class="household-cell"');
    expect(volunteers.body).toContain('<th>Household</th><th>Attendee</th><th>Age group</th><th>Roles</th>');
    expect(volunteers.body).toContain('class="table-scroll table-scroll--wide"');
    expect(volunteers.body).not.toContain('table-stack');
    expect(volunteers.body).not.toContain('Age band');

    const photography = await app.inject({ url: '/admin/volunteers?event=pongal-2027&role=photography', headers: adminHeaders() });
    expect(photography.body).toContain('=2+2');
    const noStageVolunteers = await app.inject({ url: '/admin/volunteers?event=pongal-2027&role=stage_setup', headers: adminHeaders() });
    expect(noStageVolunteers.body).toContain('No attendees have volunteered yet.');
  });

  it('excludes soft-deleted attendees from normal views and CSV while retaining their rows', async () => {
    const { created } = await setup();
    const [removed] = await database.db.select().from(registrationAttendees)
      .where(eq(registrationAttendees.registrationId, created.registration.id));
    await database.db.update(registrationAttendees)
      .set({ deletedAt: new Date() })
      .where(eq(registrationAttendees.id, removed.id));

    const guest = await app.inject(`/register/access/${created.accessToken}`);
    const registrationsPage = await app.inject({ url: '/admin/registrations?event=pongal-2027', headers: adminHeaders() });
    const volunteersPage = await app.inject({ url: '/admin/volunteers?event=pongal-2027', headers: adminHeaders() });
    const csv = await app.inject({ url: '/admin/registrations.csv?event=pongal-2027', headers: adminHeaders() });

    for (const response of [guest, registrationsPage, volunteersPage, csv]) {
      expect(response.body).not.toContain('=2+2');
    }
    expect(csv.body).toContain('"Nila"');
    expect(volunteersPage.body).toContain('No attendees have volunteered yet.');
    const retained = await database.db.select().from(registrationAttendees).where(eq(registrationAttendees.id, removed.id));
    expect(retained).toHaveLength(1);
    expect(retained[0].deletedAt).toBeInstanceOf(Date);
  });

  it('exports filtered cultural and volunteer CSV files with spreadsheet-safe output', async () => {
    const { event } = await setup();
    const culturalPage = await app.inject({ url: '/admin/cultural-program?event=pongal-2027', headers: adminHeaders() });
    expect(culturalPage.body).toContain('href="/admin/cultural-program.csv?event=pongal-2027"');
    const volunteerPage = await app.inject({ url: '/admin/volunteers?event=pongal-2027&role=photography', headers: adminHeaders() });
    expect(volunteerPage.body).toContain('href="/admin/volunteers.csv?event=pongal-2027&amp;role=photography"');

    const cultural = await app.inject({
      url: '/admin/cultural-program.csv?event=pongal-2027',
      headers: adminHeaders(),
    });
    expect(cultural.statusCode).toBe(200);
    expect(cultural.headers['content-type']).toContain('text/csv; charset=utf-8');
    expect(cultural.headers['content-disposition']).toContain('pongal-2027-cultural-program.csv');
    expect(cultural.body.startsWith('\uFEFF')).toBe(true);
    expect(cultural.body).toContain('\r\n');
    expect(cultural.body).toContain('"Performance title"');
    expect(cultural.body).toContain('"Compere introduction"');
    expect(cultural.body).toContain("'=Household");
    expect(cultural.body.split('\r\n')).toHaveLength(2);

    const volunteers = await app.inject({
      url: '/admin/volunteers.csv?event=pongal-2027&role=photography',
      headers: adminHeaders(),
    });
    expect(volunteers.statusCode).toBe(200);
    expect(volunteers.headers['content-disposition']).toContain('pongal-2027-volunteers-photography.csv');
    expect(volunteers.body.startsWith('\uFEFF')).toBe(true);
    expect(volunteers.body).toContain("'=2+2");
    expect(volunteers.body).toContain('"Registration desk; Photography"');
    expect(volunteers.body.split('\r\n')).toHaveLength(2);

    const [emptyEvent] = await database.db.insert(events).values({
      slug: 'pongal-2027-empty-exports',
      name: 'Empty Pongal export event',
      timezone: event.timezone,
      surveyOpensAt: event.surveyOpensAt,
      surveyClosesAt: event.surveyClosesAt,
      configSnapshot: event.configSnapshot,
      configHash: event.configHash,
    }).returning();
    const emptyCultural = await app.inject({ url: `/admin/cultural-program.csv?event=${emptyEvent.slug}`, headers: adminHeaders() });
    const emptyVolunteers = await app.inject({ url: `/admin/volunteers.csv?event=${emptyEvent.slug}&role=stage_setup`, headers: adminHeaders() });
    expect(emptyCultural.body.split('\r\n')).toHaveLength(1);
    expect(emptyVolunteers.body.split('\r\n')).toHaveLength(1);

    expect((await app.inject('/admin/cultural-program.csv?event=pongal-2027')).statusCode).toBe(403);
    expect((await app.inject('/admin/volunteers.csv?event=pongal-2027')).statusCode).toBe(403);
  });

  it('exports one UTF-8 CSV row per attendee and neutralizes spreadsheet formulas', async () => {
    const { created } = await setup();
    const response = await app.inject({
      url: '/admin/registrations.csv?event=pongal-2027&status=payment_pending',
      headers: adminHeaders(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/csv; charset=utf-8');
    expect(response.body.startsWith('\uFEFF')).toBe(true);
    expect(response.body).toContain("'=Household");
    expect(response.body).toContain("'=2+2");
    expect(response.body).toContain("'=SUM(A1:A2)");
    expect(response.body).toContain('"603-123-4567"');
    expect(response.body).not.toContain('Registration total');
    expect(response.body).toContain('"Age group"');
    expect(response.body).toContain('"Amount paid (USD)"');
    expect(response.body).toContain('"0.00"');
    expect(response.body).toContain('"Suggestions / Feedback for Pongal 2027"');
    expect(response.body).toContain('Please keep the venue comfortable and affordable.');
    expect(response.body).toContain('"11+"');
    expect(response.body).not.toContain('11_plus');
    expect(response.body.split('\r\n')).toHaveLength(3);

    const confirmed = await app.inject({
      method: 'POST',
      url: `/admin/payments/${created.registration.id}/confirm?event=pongal-2027`,
      ...adminForm(await app.inject({ url: '/admin/payments?event=pongal-2027', headers: adminHeaders() })),
    });
    expect(confirmed.statusCode).toBe(303);
    const registrationsPage = await app.inject({ url: '/admin/registrations?event=pongal-2027', headers: adminHeaders() });
    expect(registrationsPage.body).toContain('603-123-4567');
    expect(registrationsPage.body).toContain('Paid: $35.00');
    const paidCsv = await app.inject({ url: '/admin/registrations.csv?event=pongal-2027', headers: adminHeaders() });
    expect(paidCsv.body).toContain('"35.00"');
  });

  it('confirms Zelle payment and issues one encrypted, reusable QR pass', async () => {
    const { created } = await setup();
    const paymentPage = await app.inject({ url: '/admin/payments?event=pongal-2027', headers: adminHeaders() });
    const confirmation = await app.inject({
      method: 'POST',
      url: `/admin/payments/${created.registration.id}/confirm?event=pongal-2027`,
      ...adminForm(paymentPage),
    });
    expect(confirmation.statusCode).toBe(303);

    const [registration] = await database.db.select().from(registrations).where(eq(registrations.id, created.registration.id));
    const [payment] = await database.db.select().from(registrationPayments).where(eq(registrationPayments.registrationId, registration.id));
    const [pass] = await database.db.select().from(registrationPasses).where(eq(registrationPasses.registrationId, registration.id));
    expect(registration.status).toBe('confirmed');
    expect(payment.status).toBe('confirmed');
    expect(payment.confirmedBy).toBe('organizer@example.com');
    expect(pass.tokenHash).not.toContain(revealProtectedPass(pass, QR_KEY));
    expect(pass.encryptedToken).not.toContain(revealProtectedPass(pass, QR_KEY));

    const guestPage = await app.inject(`/register/access/${created.accessToken}`);
    expect(guestPage.body).toContain('Payment confirmed. Your Pongal entry pass is ready.');
    expect(guestPage.body).toContain('data:image/png;base64,');

    const repeated = await app.inject({
      method: 'POST',
      url: `/admin/payments/${created.registration.id}/confirm?event=pongal-2027`,
      ...adminForm(paymentPage),
    });
    expect(repeated.statusCode).toBe(303);
    expect(await database.db.select().from(registrationPasses)).toHaveLength(1);
  });

  it('denies organizer reports and CSV without Cloudflare Access', async () => {
    await setup();
    for (const route of ['/admin/registrations', '/admin/registration-deadline', '/admin/cultural-program', '/admin/payments', '/admin/volunteers', '/admin/check-in-access']) {
      expect((await app.inject(route)).statusCode).toBe(403);
    }
    expect((await app.inject('/admin/registrations.csv?event=pongal-2027')).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/admin/cultural-program/deadline' })).statusCode).toBe(403);
  });

  it('grants and revokes check-in access only for verified household accounts', async () => {
    await setup();
    const page = await app.inject({ url: '/admin/check-in-access?event=pongal-2027', headers: adminHeaders() });
    const unverified = await app.inject({
      method: 'POST',
      url: '/admin/check-in-access/grant?event=pongal-2027',
      ...adminForm(page, { email: 'not-registered@example.com' }),
    });
    expect(unverified.statusCode).toBe(400);
    expect(unverified.body).toContain('This person needs a verified household account before check-in access can be granted.');

    await createOrLinkGoogleHousehold(database.db, {
      email: 'priya@example.com',
      name: 'Priya',
      sub: 'google-sub-check-in',
    });
    const grantPage = await app.inject({ url: '/admin/check-in-access?event=pongal-2027', headers: adminHeaders() });
    const grant = await app.inject({
      method: 'POST',
      url: '/admin/check-in-access/grant?event=pongal-2027',
      ...adminForm(grantPage, { email: 'Priya@Example.com' }),
    });
    expect(grant.statusCode).toBe(303);
    const [permission] = await database.db.select().from(checkInPermissions);
    expect(permission.grantedBy).toBe('organizer@example.com');

    const revokePage = await app.inject({ url: '/admin/check-in-access?event=pongal-2027', headers: adminHeaders() });
    const revoke = await app.inject({
      method: 'POST',
      url: `/admin/check-in-access/${permission.id}/revoke?event=pongal-2027`,
      ...adminForm(revokePage),
    });
    expect(revoke.statusCode).toBe(303);
    const [revoked] = await database.db.select().from(checkInPermissions);
    expect(revoked.revokedAt).toBeInstanceOf(Date);
  });

  it('groups the registration CSV by registration like the registrations page', async () => {
    const { created } = await setup();
    const response = await app.inject({ url: '/admin/registrations.csv?event=pongal-2027', headers: adminHeaders() });
    const [, first, second] = response.body.split('\r\n');
    const prefix = `"pongal-2027","${created.registration.id}"`;
    expect(first.startsWith(`${prefix},"'=Household","priya@example.com","603-123-4567"`)).toBe(true);
    expect(second.startsWith(`${prefix},"","","","","Nila"`)).toBe(true);
    expect(first).toContain('"payment_pending"');
    expect(second).not.toContain('payment_pending');
    expect(second).not.toContain('Family Dance');
  });

  it('grants check-in access from the volunteers page and shows the failure as an alert', async () => {
    await setup();
    const page = await app.inject({ url: '/admin/volunteers?event=pongal-2027', headers: adminHeaders() });
    expect(page.body).toContain('Grant check-in');

    const unverified = await app.inject({
      method: 'POST',
      url: '/admin/check-in-access/grant?event=pongal-2027&from=volunteers',
      ...adminForm(page, { email: 'priya@example.com' }),
    });
    expect(unverified.statusCode).toBe(400);
    expect(unverified.body).toContain('<h1>Volunteers</h1>');
    expect(unverified.body).toMatch(/class="notice" role="alert">This person needs a verified household account/);

    await createOrLinkGoogleHousehold(database.db, { email: 'priya@example.com', name: 'Priya', sub: 'google-sub-volunteers' });
    const grant = await app.inject({
      method: 'POST',
      url: '/admin/check-in-access/grant?event=pongal-2027&from=volunteers',
      ...adminForm(page, { email: 'priya@example.com' }),
    });
    expect(grant.statusCode).toBe(303);
    expect(grant.headers.location).toBe('/admin/volunteers?event=pongal-2027&granted=1');

    const after = await app.inject({ url: grant.headers.location, headers: adminHeaders() });
    expect(after.body).toMatch(/class="notice" role="status">Check-in access granted\./);
    expect(after.body).toContain('Access granted');
    expect(after.body).not.toContain('Grant check-in</button>');
  });
});