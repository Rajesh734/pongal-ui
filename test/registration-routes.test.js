import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { loadEventConfigs } from '../src/core/event-config.js';
import { seedEvents } from '../src/db/seed-events.js';
import {
  changeHistory,
  checkInPermissions,
  events,
  households,
  registrationAccessTokens,
  registrationAttendees,
  registrationPayments,
  registrationPerformances,
  registrations,
} from '../src/db/schema/index.js';
import { buildApp } from '../src/server.js';
import { createHouseholdSession, createOrLinkGoogleHousehold } from '../src/modules/auth/service.js';
import { createHousehold } from '../src/db/repos/households.js';
import { confirmRegistrationPayment, createRegistration, enableRegistrationEdit, updateRegistration } from '../src/modules/registration/service.js';
import { buildRegistrationSchema, validateRegistration } from '../src/shared/registration-schema.js';
import { migratedMemoryDb, testConfig } from './helpers.js';

const APP_BASE_URL = 'https://portal.example.org';
const QR_KEY = Buffer.alloc(32, 29).toString('base64');

let app;
let database;
let emails;
let organizerEmails;

afterEach(async () => {
  await app?.close();
  await database?.close();
  app = undefined;
  database = undefined;
  emails = undefined;
  organizerEmails = undefined;
});

it('accepts registrations through the deadline and closes at midnight on the following day', async () => {
  let currentTime = new Date('2026-12-21T04:59:59.999Z');
  await setup({ now: () => currentTime });
  const form = await app.inject('/register');
  expect(form.statusCode).toBe(200);
  expect(form.body).toContain('<form id="registration-form"');
  expect(form.body).toContain('Required fields are marked with an asterisk (*)');
  expect(form.body).toContain('class="required-marker" aria-hidden="true">*</span>');
  expect(form.body).toContain('<label for="contactEmail">Email <span class="required-marker" aria-hidden="true">*</span></label>');
  expect(form.body).toContain('<span class="form-label" aria-hidden="true">Mobile number <span class="required-marker" aria-hidden="true">*</span></span>');
  expect(form.body).toContain('<label for="attendeeName0">Full name <span class="required-marker" aria-hidden="true">*</span></label>');
  expect(form.body).toContain('<label for="attendeeAgeBand__INDEX__">Age group on event date <span class="required-marker" aria-hidden="true">*</span></label>');
  expect(form.body).toMatch(/id="performanceTitle__INDEX__" name="performanceTitle" required/);
  expect(form.body).toMatch(/id="performanceParticipantCount__INDEX__"[^>]+required/);
  expect(form.body).toMatch(/id="performanceDuration__INDEX__"[^>]+required/);
  expect(form.body).toContain('class="registration-deadline__label">Registration closes on</span>');
  expect(form.body).toContain('class="registration-deadline__date">December 20, 2026</strong>');

  const accepted = await app.inject({
    method: 'POST',
    url: '/register',
    ...csrfForm(form, registrationPayload()),
  });
  expect(accepted.statusCode).toBe(303);

  currentTime = new Date('2026-12-21T05:00:00.000Z');
  const closed = await app.inject('/register');
  expect(closed.statusCode).toBe(200);
  expect(closed.body).toContain('class="registration-deadline__label">Registration closed on</span>');
  expect(closed.body).toContain('class="registration-deadline__date">December 20, 2026</strong>');
  expect(closed.body).toContain('Online registration is closed.');
  expect(closed.body).not.toContain('<form id="registration-form"');

  const rejected = await app.inject({
    method: 'POST',
    url: '/register',
    ...csrfForm(form, registrationPayload({
      contactEmail: 'late@example.com',
      attendees: [{ name: 'Late family', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] }],
    })),
  });
  expect(rejected.statusCode).toBe(410);
  expect(rejected.body).toContain('Online registration is closed.');
  expect(await database.db.select().from(registrations)).toHaveLength(1);
});

async function setup({
  now = () => new Date('2026-12-15T17:00:00.000Z'),
  registrationEmailResult = true,
} = {}) {
  database = await migratedMemoryDb();
  await seedEvents(database.db, loadEventConfigs('config/events'), { info() {} });
  emails = [];
  organizerEmails = [];
  app = await buildApp(testConfig({ APP_BASE_URL, QR_PASS_ENCRYPTION_KEY: QR_KEY }), {
    database,
    now,
    mailer: {
      sendRegistrationAccessEmail: async (message) => {
        emails.push(message);
        return registrationEmailResult;
      },
      sendRegistrationReviewNotificationEmail: async (message) => {
        organizerEmails.push(message);
        return true;
      },
    },
  });
  return app;
}

function registrationPayload(overrides = {}) {
  return {
    contactName: 'Priya',
    contactEmail: 'Priya@Example.com',
    mobileCountryCode: '+1',
    mobileNumber: '6031234567',
    whatsappCountryCode: '+91',
    whatsappNumber: '9876543210',
    whatsappConsent: true,
    attendees: [
      { name: 'Priya', ageBand: '11_plus', willingToVolunteer: true, volunteerRoles: ['registration_desk'] },
      { name: 'Arun', ageBand: '5_to_10', willingToVolunteer: false, volunteerRoles: [] },
      { name: 'Nila', ageBand: 'under_5', willingToVolunteer: false, volunteerRoles: [] },
    ],
    performances: [],
    ...overrides,
  };
}

function csrfForm(page, payload, extraCookie = '') {
  const csrfToken = page.body.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const setCookies = Array.isArray(page.headers['set-cookie']) ? page.headers['set-cookie'] : [page.headers['set-cookie']].filter(Boolean);
  const csrfCookie = setCookies.find((cookie) => cookie.startsWith('pongal_csrf='))?.split(';')[0];
  return {
    headers: { origin: APP_BASE_URL, cookie: [csrfCookie, extraCookie].filter(Boolean).join('; ') },
    payload: { ...payload, _csrf: csrfToken },
  };
}

describe('registration routes', () => {
  it('renders linked registration errors immediately above Submit', async () => {
    await setup();
    const form = await app.inject('/register');
    const invalid = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(form, registrationPayload({ contactEmail: 'not-an-email' })),
    });

    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toContain('id="registration-error-summary"');
    expect(invalid.body).toContain('There are errors in your submission. Review the highlighted fields.');
    expect(invalid.body).toContain('href="#contactEmail"');
    expect(invalid.body.indexOf('id="registration-error-summary"'))
      .toBeLessThan(invalid.body.indexOf('Continue to payment instructions</button>'));
  });

  it('accepts a WhatsApp number without inferring contact consent', async () => {
    await setup();
    const form = await app.inject('/register');
    const response = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(form, registrationPayload({ whatsappConsent: false })),
    });

    expect(response.statusCode).toBe(303);
    const [registration] = await database.db.select().from(registrations);
    const [household] = await database.db.select().from(households);
    expect(registration.contactWhatsappE164).toBe('+919876543210');
    expect(registration.whatsappConsentAt).toBeNull();
    expect(household.whatsappE164).toBe('+919876543210');
    expect(household.whatsappConsentAt).toBeNull();
  });

  it('shows the registration page in the selected language without translating what the visitor typed', async () => {
    await setup();
    const form = await app.inject('/register');
    const created = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(form, registrationPayload({
        performances: [{ title: 'Kolattam', participantNames: 'பிரியா and friends', participantCount: 2, durationMinutes: 5, compereIntroduction: 'ஒரு பாரம்பரிய நடனம் - a traditional dance.' }],
      })),
    });
    expect(created.statusCode).toBe(303);

    const ta = await app.inject({ url: created.headers.location, headers: { cookie: 'pongal_lang=ta' } });
    expect(ta.body).toContain('<html lang="ta">');
    expect(ta.body).toContain('உங்கள் பதிவு சேமிக்கப்பட்டது. பணம் நிலுவையில் உள்ளது.');
    expect(ta.body).toContain('ஸ்பாம் அல்லது ஜங்க் கோப்புறையைப் பார்க்கவும்.');
    expect(ta.body).toContain('2 கலைஞர்கள், 5 நிமிடங்கள்');
    expect(ta.body).toContain('Kolattam');
    expect(ta.body).toContain('ஒரு பாரம்பரிய நடனம் - a traditional dance.');
    expect(ta.body).toContain('+16039700000');

    const en = await app.inject(created.headers.location);
    expect(en.body).toContain('Your registration is saved. Payment is pending.');
    expect(en.body).toContain('ஒரு பாரம்பரிய நடனம் - a traditional dance.');
  });

  it('marks cultural details optional and explains the edit window state', async () => {
    let currentTime = new Date('2026-12-15T17:00:00.000Z');
    await setup({ now: () => currentTime });
    const [event] = await database.db.select().from(events);
    const unset = await app.inject('/register');
    expect(unset.body).toContain('Performer or group name (optional)');
    expect(unset.body).toContain('Short introduction for the compere</label>');
    expect(unset.body).not.toContain('Short introduction for the compere (optional)');
    expect(unset.body).toContain('Cultural details can be updated online until the organizer disables edits.');

    await database.db.update(events).set({ culturalEditDeadlineDate: '2027-01-10' }).where(eq(events.id, event.id));
    const open = await app.inject('/register');
    expect(open.body).toContain('You can update cultural details until January 10, 2027. Other registration details cannot be changed online.');

    await database.db.update(events).set({ culturalEditDeadlineDate: '2026-12-10' }).where(eq(events.id, event.id));
    const expired = await app.inject('/register');
    expect(expired.body).toContain('The cultural update deadline has passed. Contact the organizers for changes.');

    const submitted = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(unset, registrationPayload({
        performances: [{ title: 'Family Dance', participantNames: '', participantCount: 2, durationMinutes: 5, compereIntroduction: '' }],
      })),
    });
    expect(submitted.statusCode).toBe(303);
    const [savedPerformance] = await database.db.select().from(registrationPerformances);
    expect(savedPerformance.participantNames).toBeNull();
    expect(savedPerformance.compereIntroduction).toBeNull();
  });

  it('allows guest cultural-only updates through a valid token and records history', async () => {
    let currentTime = new Date('2026-12-15T17:00:00.000Z');
    await setup({ now: () => currentTime });
    const [event] = await database.db.select().from(events);
    await database.db.update(events).set({ culturalEditDeadlineDate: '2027-01-10' }).where(eq(events.id, event.id));
    const form = await app.inject('/register');
    const submitted = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(form, registrationPayload({
        performances: [{
          title: 'Family Dance',
          participantNames: 'Priya and Arun',
          participantCount: 2,
          durationMinutes: 5,
          compereIntroduction: 'A traditional dance.',
        }],
      })),
    });
    expect(submitted.statusCode).toBe(303);
    const token = submitted.headers.location.match(/^\/register\/access\/([A-Za-z0-9_-]{43})\?/)?.[1];
    const [registration] = await database.db.select().from(registrations);
    const [originalPerformance] = await database.db.select().from(registrationPerformances);
    const [originalPayment] = await database.db.select().from(registrationPayments);
    const originalAttendees = await database.db.select().from(registrationAttendees);
    const editPage = await app.inject(`/register/access/${token}/culturals`);
    expect(editPage.statusCode).toBe(200);
    expect(editPage.body).toContain('You can update cultural details until January 10, 2027.');
    expect(editPage.body).toContain('name="performanceId"');
    expect(editPage.body).toContain('value="Priya and Arun"');

    const updatePayload = {
      performanceId: [originalPerformance.id],
      performanceTitle: ['Family Dance Updated'],
      performanceParticipants: ['Priya, Arun, and Nila'],
      performanceParticipantCount: ['3'],
      performanceDuration: ['5'],
      performanceIntroduction: ['An updated introduction.'],
    };
    const updated = await app.inject({
      method: 'POST',
      url: `/register/access/${token}/culturals`,
      ...csrfForm(editPage, updatePayload),
    });
    expect(updated.statusCode).toBe(303);
    expect(updated.headers.location).toBe(`/register/access/${token}?cultural=updated`);
    const successPage = await app.inject(updated.headers.location);
    expect(successPage.body).toContain('Cultural details updated. Other registration details remain unchanged.');
    let [savedPerformance] = await database.db.select().from(registrationPerformances);
    expect(savedPerformance).toMatchObject({
      id: originalPerformance.id,
      registrationId: registration.id,
      title: 'Family Dance Updated',
      participantNames: 'Priya, Arun, and Nila',
      participantCount: 3,
      durationMinutes: 5,
      compereIntroduction: 'An updated introduction.',
    });

    const attemptedRemoval = await app.inject({
      method: 'POST',
      url: `/register/access/${token}/culturals`,
      ...csrfForm(editPage, { ...updatePayload, performanceId: [] }),
    });
    expect(attemptedRemoval.statusCode).toBe(409);
    expect(attemptedRemoval.body).toContain('Submitted cultural entries changed. Reload the page and try again.');
    expect((await database.db.select().from(registrationPerformances))[0].title).toBe('Family Dance Updated');

    await database.db.update(registrations).set({ status: 'confirmed' }).where(eq(registrations.id, registration.id));
    const confirmedEditPage = await app.inject(`/register/access/${token}/culturals`);
    const confirmedUpdate = await app.inject({
      method: 'POST',
      url: `/register/access/${token}/culturals`,
      ...csrfForm(confirmedEditPage, {
        ...updatePayload,
        performanceTitle: ['Confirmed registration update'],
      }),
    });
    expect(confirmedUpdate.statusCode).toBe(303);

    const afterConfirmedUpdate = await database.db.select().from(registrationPerformances);
    const history = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, registration.id));
    const [unchangedRegistration] = await database.db.select().from(registrations).where(eq(registrations.id, registration.id));
    const unchangedAttendees = await database.db.select().from(registrationAttendees).where(eq(registrationAttendees.registrationId, registration.id));
    const [unchangedPayment] = await database.db.select().from(registrationPayments).where(eq(registrationPayments.registrationId, registration.id));
    expect(afterConfirmedUpdate).toHaveLength(1);
    expect(afterConfirmedUpdate[0].title).toBe('Confirmed registration update');
    expect(history.filter((entry) => entry.action === 'update')).toHaveLength(2);
    expect(history.at(-1).snapshot.performances).toMatchObject([{ title: 'Confirmed registration update' }]);
    expect(unchangedRegistration.contactName).toBe(registration.contactName);
    expect(unchangedRegistration.totalCents).toBe(registration.totalCents);
    expect(unchangedAttendees).toEqual(originalAttendees);
    expect(unchangedPayment).toEqual(originalPayment);

    await database.db.update(registrations).set({ status: 'cancelled' }).where(eq(registrations.id, registration.id));
    const cancelledEdit = await app.inject({
      method: 'POST',
      url: `/register/access/${token}/culturals`,
      ...csrfForm(confirmedEditPage, {
        ...updatePayload,
        performanceTitle: ['Must not be saved'],
      }),
    });
    expect(cancelledEdit.statusCode).toBe(404);
    expect((await database.db.select().from(registrationPerformances))[0].title).toBe('Confirmed registration update');

    const expiresAt = new Date(currentTime.getTime() + 1000);
    await database.db.update(registrationAccessTokens)
      .set({ expiresAt })
      .where(eq(registrationAccessTokens.registrationId, registration.id));
    currentTime = new Date(expiresAt.getTime() + 1);
    const expiredLink = await app.inject(`/register/access/${token}/culturals`);
    expect(expiredLink.statusCode).toBe(404);
  });

  it('keeps guest cultural edits open through the event-local deadline and rejects writes at the cutoff', async () => {
    let currentTime = new Date('2026-12-15T17:00:00.000Z');
    await setup({ now: () => currentTime });
    const form = await app.inject('/register');
    const submitted = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(form, registrationPayload()),
    });
    const token = submitted.headers.location.match(/^\/register\/access\/([A-Za-z0-9_-]{43})\?/)?.[1];
    const [registration] = await database.db.select().from(registrations);
    const statusPage = await app.inject(`/register/access/${token}`);
    const newPerformance = {
      performanceId: [''],
      performanceTitle: ['Family Dance'],
      performanceParticipants: ['Priya and Arun'],
      performanceParticipantCount: ['2'],
      performanceDuration: ['5'],
      performanceIntroduction: ['A traditional dance.'],
    };

    const unset = await app.inject(`/register/access/${token}/culturals`);
    expect(unset.statusCode).toBe(200);
    expect(unset.body).toContain('Cultural details can be updated online until the organizer disables edits.');
    expect(unset.body).toContain(`action="/register/access/${token}/culturals"`);
    const acceptedWhileUnset = await app.inject({
      method: 'POST',
      url: `/register/access/${token}/culturals`,
      ...csrfForm(statusPage, { ...newPerformance, performanceIntroduction: [''] }),
    });
    expect(acceptedWhileUnset.statusCode).toBe(303);
    let performancesBeforeCutoff = await database.db.select().from(registrationPerformances);
    expect(performancesBeforeCutoff).toHaveLength(1);
    expect(performancesBeforeCutoff[0].compereIntroduction).toBeNull();

    const [event] = await database.db.select().from(events);
    await database.db.update(events).set({ culturalEditsDisabled: true }).where(eq(events.id, event.id));
    const disabled = await app.inject(`/register/access/${token}/culturals`);
    expect(disabled.body).toContain('Cultural updates are currently closed. Contact the organizers if you need to change them.');
    expect(disabled.body).not.toContain(`action="/register/access/${token}/culturals"`);
    const rejectedWhileDisabled = await app.inject({
      method: 'POST',
      url: `/register/access/${token}/culturals`,
      ...csrfForm(statusPage, {
        ...newPerformance,
        performanceId: [performancesBeforeCutoff[0].id],
        performanceTitle: ['Must not be saved'],
      }),
    });
    expect(rejectedWhileDisabled.statusCode).toBe(410);
    expect(await database.db.select().from(registrationPerformances)).toEqual(performancesBeforeCutoff);

    await database.db.update(events).set({ culturalEditsDisabled: false }).where(eq(events.id, event.id));
    await database.db.update(events).set({ culturalEditDeadlineDate: '2027-01-10' }).where(eq(events.id, event.id));
    currentTime = new Date('2027-01-11T04:59:59.999Z');
    const openThroughDate = await app.inject(`/register/access/${token}/culturals`);
    expect(openThroughDate.statusCode).toBe(200);
    expect(openThroughDate.body).toContain('You can update cultural details until January 10, 2027.');
    expect(openThroughDate.body).toContain(`action="/register/access/${token}/culturals"`);
    const acceptedThroughDate = await app.inject({
      method: 'POST',
      url: `/register/access/${token}/culturals`,
      ...csrfForm(openThroughDate, {
        ...newPerformance,
        performanceId: [performancesBeforeCutoff[0].id],
      }),
    });
    expect(acceptedThroughDate.statusCode).toBe(303);
    performancesBeforeCutoff = await database.db.select().from(registrationPerformances);
    const historyBeforeCutoff = await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, registration.id));
    expect(performancesBeforeCutoff).toHaveLength(1);

    currentTime = new Date('2027-01-11T05:00:00.000Z');
    const atCutoff = await app.inject(`/register/access/${token}/culturals`);
    expect(atCutoff.statusCode).toBe(200);
    expect(atCutoff.body).toContain('The cultural update deadline has passed. Contact the organizers for changes.');
    expect(atCutoff.body).not.toContain(`action="/register/access/${token}/culturals"`);
    const rejectedAtCutoff = await app.inject({
      method: 'POST',
      url: `/register/access/${token}/culturals`,
      ...csrfForm(statusPage, {
        ...newPerformance,
        performanceId: [performancesBeforeCutoff[0].id],
        performanceTitle: ['Must not be saved'],
      }),
    });
    expect(rejectedAtCutoff.statusCode).toBe(410);
    expect(rejectedAtCutoff.body).toContain('The cultural update deadline has passed. Contact the organizers for changes.');
    expect(await database.db.select().from(registrationPerformances)).toEqual(performancesBeforeCutoff);
    expect(await database.db.select().from(changeHistory).where(eq(changeHistory.entityId, registration.id))).toEqual(historyBeforeCutoff);

    const invalidToken = await app.inject('/register/access/not-a-valid-token/culturals');
    expect(invalidToken.statusCode).toBe(404);
    expect(invalidToken.body).toContain('This registration link is no longer valid.');
  });

  it('scopes signed-in cultural edits to the household and enforces the cutoff', async () => {
    let currentTime = new Date('2026-12-15T17:00:00.000Z');
    await setup({ now: () => currentTime });
    const [event] = await database.db.select().from(events);
    await database.db.update(events).set({ culturalEditDeadlineDate: '2026-12-28' }).where(eq(events.id, event.id));
    const form = await app.inject('/register');
    const created = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(form, registrationPayload({
        performances: [{
          title: 'Family Dance',
          participantNames: 'Priya and Arun',
          participantCount: 2,
          durationMinutes: 5,
          compereIntroduction: 'A traditional dance.',
        }],
      })),
    });
    expect(created.statusCode).toBe(303);
    const [registration] = await database.db.select().from(registrations);
    const [originalPerformance] = await database.db.select().from(registrationPerformances);
    const originalAttendees = await database.db.select().from(registrationAttendees);
    const [originalPayment] = await database.db.select().from(registrationPayments);
    const { household } = await createOrLinkGoogleHousehold(database.db, {
      email: 'priya@example.com',
      name: 'Priya',
      sub: 'google-sub-cultural-edit-owner',
    });
    const { token } = await createHouseholdSession(database.db, household.id, currentTime);
    const accountCookie = `pongal_session=${token}`;
    const editUrl = `/account/registrations/${registration.id}/culturals`;
    const editPage = await app.inject({ url: editUrl, headers: { cookie: accountCookie } });
    expect(editPage.statusCode, editPage.body).toBe(200);
    expect(editPage.body).toContain(`action="${editUrl}"`);
    expect(editPage.body).toContain('value="Family Dance"');

    const otherHousehold = await createHousehold(database.db, { email: 'other@example.com', name: 'Other family' }, 'public');
    const { household: otherAccount } = await createOrLinkGoogleHousehold(database.db, {
      email: otherHousehold.email,
      name: otherHousehold.name,
      sub: 'google-sub-cultural-edit-other',
    });
    const { token: otherToken } = await createHouseholdSession(database.db, otherAccount.id);
    const crossHousehold = await app.inject({
      url: editUrl,
      headers: { cookie: `pongal_session=${otherToken}` },
    });
    expect(crossHousehold.statusCode).toBe(404);
    expect(crossHousehold.body).not.toContain('Family Dance');
    const crossHouseholdPost = await app.inject({
      method: 'POST',
      url: editUrl,
      ...csrfForm(editPage, {
        performanceId: [originalPerformance.id],
        performanceTitle: ['Must not be saved'],
        performanceParticipants: ['Other household'],
        performanceParticipantCount: ['2'],
        performanceDuration: ['5'],
        performanceIntroduction: ['Unauthorized update.'],
      }, `pongal_session=${otherToken}`),
    });
    expect(crossHouseholdPost.statusCode).toBe(404);
    expect((await database.db.select().from(registrationPerformances))[0].title).toBe('Family Dance');

    const updatePayload = {
      performanceId: [originalPerformance.id],
      performanceTitle: ['Family Dance Updated'],
      performanceParticipants: ['Priya, Arun, and Nila'],
      performanceParticipantCount: ['3'],
      performanceDuration: ['5'],
      performanceIntroduction: ['An updated introduction.'],
    };
    const updated = await app.inject({
      method: 'POST',
      url: editUrl,
      ...csrfForm(editPage, updatePayload, accountCookie),
    });
    expect(updated.statusCode).toBe(303);
    expect(updated.headers.location).toBe('/account/registrations?cultural=updated');
    const [updatedPerformance] = await database.db.select().from(registrationPerformances);
    expect(updatedPerformance.title).toBe('Family Dance Updated');
    const [unchangedRegistration] = await database.db.select().from(registrations).where(eq(registrations.id, registration.id));
    const unchangedAttendees = await database.db.select().from(registrationAttendees).where(eq(registrationAttendees.registrationId, registration.id));
    const [unchangedPayment] = await database.db.select().from(registrationPayments).where(eq(registrationPayments.registrationId, registration.id));
    expect(unchangedRegistration.contactName).toBe(registration.contactName);
    expect(unchangedRegistration.totalCents).toBe(registration.totalCents);
    expect(unchangedAttendees).toEqual(originalAttendees);
    expect(unchangedPayment).toEqual(originalPayment);

    currentTime = new Date('2026-12-29T05:00:00.000Z');
    const closedPage = await app.inject({ url: editUrl, headers: { cookie: accountCookie } });
    expect(closedPage.statusCode).toBe(200);
    expect(closedPage.body).toContain('The cultural update deadline has passed. Contact the organizers for changes.');
    expect(closedPage.body).not.toContain(`action="${editUrl}"`);
    const rejected = await app.inject({
      method: 'POST',
      url: editUrl,
      ...csrfForm(editPage, { ...updatePayload, performanceTitle: ['Must not be saved'] }, accountCookie),
    });
    expect(rejected.statusCode).toBe(410);
    expect((await database.db.select().from(registrationPerformances))[0].title).toBe('Family Dance Updated');
  });

  it('shows a duplicate registration in the selected language', async () => {
    await setup();
    const submit = async () => {
      const page = await app.inject({ url: '/register', headers: { cookie: 'pongal_lang=kn' } });
      return app.inject({ method: 'POST', url: '/register', ...csrfForm(page, registrationPayload(), 'pongal_lang=kn') });
    };
    expect((await submit()).statusCode).toBe(303);
    const duplicate = await submit();
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.body).toMatch(/role="alert">ಈ ಕುಟುಂಬ ಮತ್ತು ಕಾರ್ಯಕ್ರಮಕ್ಕೆ ಈಗಾಗಲೇ ಸಕ್ರಿಯ ನೋಂದಣಿ ಇದೆ\./);
  });

  it('shows a duplicate registration as a highlighted alert', async () => {
    await setup();
    const submit = async () => {
      const form = await app.inject('/register');
      return app.inject({ method: 'POST', url: '/register', ...csrfForm(form, registrationPayload()) });
    };
    expect((await submit()).statusCode).toBe(303);
    const duplicate = await submit();
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.body).toMatch(/class="notice" role="alert">An active registration already exists for this household and event\./);
  });

  it('recommends account creation while preserving guest registration', async () => {
    await setup();
    const guestPage = await app.inject('/register');
    expect(guestPage.body).toContain('Recommended: Sign up or sign in first to track your registration status and view event updates.');
    expect(guestPage.body).toContain('href="/signup">Sign up</a>');
    expect(guestPage.body).toContain('href="/login">Sign in</a>');
    expect(guestPage.body).toContain('href="#registration-form">Continue as a guest</a>');
    expect(guestPage.body).toContain('<form id="registration-form"');

    const { household } = await createOrLinkGoogleHousehold(database.db, {
      email: 'priya@example.com',
      name: 'Priya',
      sub: 'google-sub-registration-prompt',
    });
    const { token } = await createHouseholdSession(database.db, household.id);
    const signedInPage = await app.inject({ url: '/register', headers: { cookie: `pongal_session=${token}` } });
    expect(signedInPage.body).not.toContain('Recommended: Sign up or sign in first');
    expect(signedInPage.body).toContain('<form id="registration-form"');
  });

  it('Guest registration saves pending payment and sends a secure access link', async () => {
    await setup();
    const form = await app.inject('/register');
    expect(form.statusCode).toBe(200);
    expect(form.body).toContain('Register for Pongal 2027');
    expect(form.body).toContain('class="registration-deadline__date">December 20, 2026</strong>');
    expect(form.body).toContain('Registration remains open through this date and closes at midnight afterward.');
    expect(form.body).toContain('11+ (adult primary contact) - $35');
    expect(form.body).toContain('<input type="hidden" name="attendeeAgeBand" value="11_plus">');
    expect(form.body).toContain('5-10 - $25');
    expect(form.body).toContain('0-4 - Free');
    expect(form.body).toContain('name="whatsappSameAsMobile"');
    expect(form.body).not.toContain('id="performanceTitle0"');
    expect(form.body).toContain('United States (+1)');
    expect(form.body).toContain('India (+91)');
    expect(form.body).toContain('Other country code');
    expect(form.body).toContain('id="attendee-list"');
    expect(form.body).toContain('id="attendee-template"');
    expect(form.body).toContain('/public/js/registration.js');
    expect(form.body).toContain('name="suggestions"');
    expect(form.body).toContain('Suggestions / Feedback for Pongal 2027');

    const response = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(form, registrationPayload({
        suggestions: 'Please choose a comfortable and affordable venue.',
        performances: [{
          title: 'Family Dance',
          participantNames: 'Priya and Arun',
          participantCount: 2,
          durationMinutes: 5,
          compereIntroduction: 'A traditional Tamil folk dance.',
        }],
      })),
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toMatch(/^\/register\/access\/[A-Za-z0-9_-]{43}\?email=sent$/);
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toBe('priya@example.com');
    expect(emails[0].link).toContain(response.headers.location.split('?')[0]);
    expect(organizerEmails).toHaveLength(1);
    expect(organizerEmails[0]).toMatchObject({
      eventName: 'Pongal 2027',
      contactName: 'Priya',
      contactEmail: 'priya@example.com',
      totalCents: 6000,
      suggestions: 'Please choose a comfortable and affordable venue.',
      reviewUrl: 'https://portal.example.org/admin/payments?event=pongal-2027',
    });

    const accessToken = response.headers.location.match(/^\/register\/access\/([A-Za-z0-9_-]{43})\?email=sent$/)?.[1];
    const status = await app.inject(response.headers.location);
    expect(status.statusCode).toBe(200);
    expect(status.body).toContain('Your registration is saved. Payment is pending.');
    expect(status.body).toContain('<a href="/feedback">Share your feedback</a>');
    expect(status.body).toContain('Required fields are marked with an asterisk (*)');
    expect(status.body).toContain('id="payerName" name="payerName" required');
    expect(status.body).toContain('<label for="payerName">Name shown on the Zelle payment <span class="required-marker" aria-hidden="true">*</span></label>');
    expect(status.body).toContain('<label for="zelleReference">Zelle confirmation or payment reference <span class="required-marker" aria-hidden="true">*</span></label>');
    expect(status.body).toContain('We sent your registration details to priya@example.com.');
    expect(status.body).toContain('please check your spam or junk folder.');
    expect(status.body).toContain('Venue to be decided');
    expect(status.body).toContain('Location will be finalized based on registered headcount and attendee feedback for comfort and value.');
    expect(status.body).not.toContain('43 High St, Somersworth, NH 03878');
    expect(status.body).not.toContain('Open in Google Maps');
    expect(status.body).not.toContain('data:image/png;base64,');
    expect(status.body).toContain('$60.00');
    expect(status.body).toContain('+16039700000');
    expect(status.body).toContain('Priya');
    expect(status.body).toContain('Family Dance');
    expect(status.body).toContain('A traditional Tamil folk dance.');
    expect(status.body).toContain('/register/access/');
    expect(status.body).toContain('I sent this payment');
    expect(status.body).toContain('Save registration and pay later');
    const laterPage = await app.inject(`/register/access/${accessToken}?later=1`);
    expect(laterPage.body).toContain('Your registration is saved and payment is still pending. Pay later using the Zelle instructions below; your QR code will be available after an organizer confirms payment.');
    expect(laterPage.body).not.toContain('data:image/png;base64,');
    const [storedRegistration] = await database.db.select().from(registrations);
    expect(storedRegistration.suggestions).toBe('Please choose a comfortable and affordable venue.');
    const [household] = await database.db.select().from(households).where(eq(households.id, storedRegistration.householdId));
    const [tokenRow] = await database.db.select().from(registrationAccessTokens).where(eq(registrationAccessTokens.registrationId, storedRegistration.id));
    expect(household.email).toBe('priya@example.com');
    expect(tokenRow.tokenHash).not.toContain(accessToken);

    const notConfirmed = await app.inject({
      method: 'POST',
      url: `/register/access/${accessToken}/payment`,
      ...csrfForm(status, { payerName: 'Priya Raman', zelleReference: 'ZELLE-12345' }),
    });
    expect(notConfirmed.statusCode).toBe(400);
    expect(notConfirmed.body).toContain('Please confirm you sent the payment before submitting.');

    const declaration = await app.inject({
      method: 'POST',
      url: `/register/access/${accessToken}/payment`,
      ...csrfForm(status, { payerName: 'Priya Raman', zelleReference: 'ZELLE-12345', paymentSent: 'yes' }),
    });
    expect(declaration.statusCode).toBe(303);
    expect(declaration.headers.location).toBe(`/register/access/${accessToken}?payment=sent`);
    expect(organizerEmails).toHaveLength(2);
    expect(organizerEmails[1]).toMatchObject({
      payerName: 'Priya Raman',
      paymentReference: 'ZELLE-12345',
    });
    const declaredPage = await app.inject(declaration.headers.location);
    expect(declaredPage.body).toContain('Payment marked as sent. Do not pay again. An organizer will confirm the payment, then your registration status and QR code will be completed.');
    expect(declaredPage.body).toContain('+16039700000');
    expect(declaredPage.body).toContain(storedRegistration.id.slice(0, 8).toUpperCase());
    expect(declaredPage.body).not.toContain('To pay now, send your Zelle payment');
    const [payment] = await database.db.select().from(registrationPayments).where(eq(registrationPayments.registrationId, storedRegistration.id));
    expect(payment).toMatchObject({ status: 'pending', payerName: 'Priya Raman', zelleReference: 'ZELLE-12345' });
    expect(payment.declaredAt).toBeInstanceOf(Date);

    const editPage = await app.inject(`/register/edit/${accessToken}`);
    expect(editPage.statusCode).toBe(200);
    expect(editPage.body).toContain('Contact the organizers for changes to non-cultural registration details. Cultural details can only be updated during the open edit window.');
    expect(editPage.body).not.toContain('Edit your Pongal registration');
    expect(editPage.body).not.toContain('action="/register/edit/');
    const update = await app.inject({
      method: 'POST',
      url: `/register/edit/${accessToken}`,
      ...csrfForm(status, registrationPayload({
        contactName: 'Changed Contact',
        attendees: [{ name: 'Changed Contact', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] }],
        performances: [],
      })),
    });
    expect(update.statusCode).toBe(409);
    expect(update.body).toContain('Contact the organizers for changes to non-cultural registration details. Cultural details can only be updated during the open edit window.');
    const [unchangedRegistration] = await database.db.select().from(registrations).where(eq(registrations.id, storedRegistration.id));
    const unchangedAttendees = await database.db.select().from(registrationAttendees).where(eq(registrationAttendees.registrationId, storedRegistration.id));
    const unchangedPerformances = await database.db.select().from(registrationPerformances).where(eq(registrationPerformances.registrationId, storedRegistration.id));
    expect(unchangedRegistration.contactName).toBe('Priya');
    expect(unchangedRegistration.totalCents).toBe(6000);
    expect(unchangedAttendees).toHaveLength(3);
    expect(unchangedPerformances).toHaveLength(1);

    const invalid = await app.inject('/register/access/not-a-valid-token');
    expect(invalid.statusCode).toBe(404);
    expect(invalid.body).toContain('This registration link is no longer valid.');
  });

  it('shows revised balances and accepts supplemental payment reports in guest and account views', async () => {
    await setup();
    const form = await app.inject('/register');
    const created = await app.inject({ method: 'POST', url: '/register', ...csrfForm(form, registrationPayload()) });
    const token = created.headers.location.match(/^\/register\/access\/([A-Za-z0-9_-]{43})\?/)?.[1];
    const [registration] = await database.db.select().from(registrations);
    const originalAttendees = await database.db.select().from(registrationAttendees)
      .where(eq(registrationAttendees.registrationId, registration.id));
    await confirmRegistrationPayment(database.db, {
      eventId: registration.eventId,
      registrationId: registration.id,
      adminEmail: 'organizer@example.org',
      qrEncryptionKey: QR_KEY,
    });
    await enableRegistrationEdit(database.db, {
      eventId: registration.eventId,
      registrationId: registration.id,
      adminEmail: 'organizer@example.org',
    });
    const [event] = await database.db.select().from(events).where(eq(events.id, registration.eventId));
    const update = validateRegistration(
      buildRegistrationSchema(event.configSnapshot.registration),
      registrationPayload({
        attendees: [
          ...originalAttendees.map((attendee) => ({
            attendeeId: attendee.id,
            name: attendee.name,
            ageBand: attendee.ageBand,
            willingToVolunteer: false,
            volunteerRoles: [],
          })),
          { name: 'New adult', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] },
        ],
      }),
    );
    expect(update.ok).toBe(true);
    await updateRegistration(database.db, {
      event,
      registrationId: registration.id,
      data: update.data,
    });

    const guestStatus = await app.inject(`/register/access/${token}`);
    expect(guestStatus.body).toContain('Revised registration total: $95.00');
    expect(guestStatus.body).toContain('Confirmed payments: $60.00');
    expect(guestStatus.body).toContain('Remaining balance: $35.00');
    expect(guestStatus.body).toContain(`action="/register/access/${token}/payment"`);
    expect(guestStatus.body).not.toContain('class="entry-pass"');

    const { household } = await createOrLinkGoogleHousehold(database.db, {
      email: 'priya@example.com',
      name: 'Priya',
      sub: 'google-sub-payment-balance',
    });
    const { token: accountToken } = await createHouseholdSession(database.db, household.id);
    const accountCookie = `pongal_session=${accountToken}`;
    const accountPage = await app.inject({ url: '/account/registrations', headers: { cookie: accountCookie } });
    expect(accountPage.body).toContain('Confirmed payments: $60.00');
    expect(accountPage.body).toContain('Remaining balance: $35.00');
    expect(accountPage.body).toContain(`action="/account/registrations/${registration.id}/payment"`);

    const supplemental = await app.inject({
      method: 'POST',
      url: `/account/registrations/${registration.id}/payment`,
      ...csrfForm(accountPage, {
        payerName: 'Priya Raman',
        zelleReference: 'ZELLE-SUPPLEMENTAL',
        paymentSent: 'yes',
      }, accountCookie),
    });
    expect(supplemental.statusCode).toBe(303);
    expect(supplemental.headers.location).toBe('/account/registrations?payment=sent');
    const paymentRows = await database.db.select().from(registrationPayments)
      .where(eq(registrationPayments.registrationId, registration.id));
    const pendingPayment = paymentRows.find((payment) => payment.status === 'pending');
    expect(pendingPayment).toMatchObject({
      status: 'pending',
      amountCents: 3500,
      payerName: 'Priya Raman',
      zelleReference: 'ZELLE-SUPPLEMENTAL',
    });
    const accountAfterSubmit = await app.inject({
      url: supplemental.headers.location,
      headers: { cookie: accountCookie },
    });
    expect(accountAfterSubmit.body).toContain('Additional payment submitted for organizer review.');
    expect(accountAfterSubmit.body).not.toContain(`action="/account/registrations/${registration.id}/payment"`);
    expect((await app.inject(`/register/access/${token}`)).body)
      .toContain('You marked your Zelle payment as sent');
  });

  it('allows guest and household owners to edit registrations only when enabled', async () => {
    let currentTime = new Date('2026-12-15T17:00:00.000Z');
    await setup({ now: () => currentTime });
    const form = await app.inject('/register');
    const created = await app.inject({ method: 'POST', url: '/register', ...csrfForm(form, registrationPayload()) });
    expect(created.statusCode).toBe(303);
    const token = created.headers.location.match(/^\/register\/access\/([A-Za-z0-9_-]{43})\?/)?.[1];
    const [registration] = await database.db.select().from(registrations);
    const originalAttendees = await database.db.select()
      .from(registrationAttendees)
      .where(eq(registrationAttendees.registrationId, registration.id));
    const disabled = await app.inject(`/register/edit/${token}`);
    expect(disabled.body).toContain('Registration editing is not enabled for this family.');
    expect(disabled.body).not.toContain(`action="/register/edit/${token}"`);
    const invalidLink = await app.inject('/register/edit/not-a-valid-token');
    expect(invalidLink.statusCode).toBe(404);

    await enableRegistrationEdit(database.db, {
      eventId: registration.eventId,
      registrationId: registration.id,
      adminEmail: 'organizer@example.org',
      now: new Date('2026-12-16T17:00:00.000Z'),
    });
    const editPage = await app.inject(`/register/edit/${token}`);
    const invalid = await app.inject({
      method: 'POST',
      url: `/register/edit/${token}`,
      ...csrfForm(editPage, {
        contactName: 'Priya',
        contactEmail: 'priya@example.com',
        mobileCountryCode: '+1',
        mobileNumber: '6031234567',
        attendeeId: originalAttendees.map(({ id }) => id),
        attendeeName: ['Priya', '', 'Nila'],
        attendeeAgeBand: ['11_plus', '5_to_10', 'under_5'],
      }),
    });
    expect(invalid.statusCode).toBe(400);
    const [afterInvalid] = await database.db.select().from(registrations).where(eq(registrations.id, registration.id));
    expect(afterInvalid.editEnabled).toBe(true);

    const update = await app.inject({
      method: 'POST',
      url: `/register/edit/${token}`,
      ...csrfForm(editPage, {
        contactName: 'Priya',
        contactEmail: 'priya@example.com',
        mobileCountryCode: '+1',
        mobileNumber: '6031234567',
        attendeeId: [originalAttendees[0].id, originalAttendees[1].id, ''],
        attendeeName: ['Priya', 'Arun', 'Added member'],
        attendeeAgeBand: ['11_plus', '5_to_10', '11_plus'],
      }),
    });
    expect(update.statusCode).toBe(303);
    const [updatedRegistration] = await database.db.select().from(registrations).where(eq(registrations.id, registration.id));
    expect(updatedRegistration.totalCents).toBe(9500);
    expect(updatedRegistration.editEnabled).toBe(false);
    const attendees = await database.db.select()
      .from(registrationAttendees)
      .where(eq(registrationAttendees.registrationId, registration.id));
    expect(attendees.filter(({ deletedAt }) => !deletedAt)).toHaveLength(3);
    expect(attendees.find(({ name }) => name === 'Nila').deletedAt).toBeTruthy();

    await enableRegistrationEdit(database.db, {
      eventId: registration.eventId,
      registrationId: registration.id,
      adminEmail: 'organizer@example.org',
      now: new Date('2026-12-17T17:00:00.000Z'),
    });
    const { household } = await createOrLinkGoogleHousehold(database.db, {
      email: 'priya@example.com',
      name: 'Priya',
      sub: 'google-sub-registration-edit-owner',
    });
    const { token: ownerToken } = await createHouseholdSession(database.db, household.id);
    const accountCookie = `pongal_session=${ownerToken}`;
    const accountUrl = `/account/registrations/${registration.id}/edit`;
    const accountPage = await app.inject({ url: accountUrl, headers: { cookie: accountCookie } });
    expect(accountPage.statusCode).toBe(200);
    expect(accountPage.body).toContain(`action="${accountUrl}"`);

    const otherHousehold = await createHousehold(database.db, { email: 'other@example.com', name: 'Other family' }, 'public');
    const { household: otherAccount } = await createOrLinkGoogleHousehold(database.db, {
      email: otherHousehold.email,
      name: otherHousehold.name,
      sub: 'google-sub-registration-edit-other',
    });
    const { token: otherToken } = await createHouseholdSession(database.db, otherAccount.id);
    const crossHousehold = await app.inject({ url: accountUrl, headers: { cookie: `pongal_session=${otherToken}` } });
    expect(crossHousehold.statusCode).toBe(404);
    expect(crossHousehold.body).not.toContain('Added member');

    const currentAttendees = attendees.filter(({ deletedAt }) => !deletedAt);
    const accountUpdate = await app.inject({
      method: 'POST',
      url: accountUrl,
      ...csrfForm(accountPage, {
        contactName: 'Priya',
        contactEmail: 'priya@example.com',
        mobileCountryCode: '+1',
        mobileNumber: '6031234567',
        attendeeId: currentAttendees.map(({ id }) => id),
        attendeeName: currentAttendees.map(({ name }) => name),
        attendeeAgeBand: currentAttendees.map(({ ageBand }) => ageBand),
      }, accountCookie),
    });
    expect(accountUpdate.statusCode).toBe(303);
    expect(accountUpdate.headers.location).toBe('/account/registrations?updated=1');
    const [consumed] = await database.db.select().from(registrations).where(eq(registrations.id, registration.id));
    expect(consumed.editEnabled).toBe(false);

    await database.db.update(registrationAccessTokens)
      .set({ expiresAt: new Date('2026-12-15T17:30:00.000Z') })
      .where(eq(registrationAccessTokens.registrationId, registration.id));
    currentTime = new Date('2026-12-15T18:00:00.000Z');
    const expiredLink = await app.inject(`/register/edit/${token}`);
    expect(expiredLink.statusCode).toBe(404);
  });

  it('keeps cultural fields read-only during a full edit after the cultural cutoff', async () => {
    const currentTime = new Date('2026-12-15T17:00:00.000Z');
    await setup({ now: () => currentTime });
    const [event] = await database.db.select().from(events).where(eq(events.slug, 'pongal-2027'));
    const schema = buildRegistrationSchema(event.configSnapshot.registration);
    const validation = validateRegistration(schema, registrationPayload({
      performances: [{
        title: 'Family Dance',
        participantNames: 'Priya and Arun',
        participantCount: 2,
        durationMinutes: 5,
        compereIntroduction: 'A family dance.',
      }],
    }));
    const created = await createRegistration(database.db, { event, data: validation.data, now: currentTime });
    await enableRegistrationEdit(database.db, {
      eventId: event.id,
      registrationId: created.registration.id,
      adminEmail: 'organizer@example.com',
      now: currentTime,
    });
    await database.db.update(events)
      .set({ culturalEditsDisabled: true })
      .where(eq(events.id, event.id));

    const editPage = await app.inject(`/register/edit/${created.accessToken}`);
    expect(editPage.statusCode).toBe(200);
    expect(editPage.body).toContain('class="cultural-edit-fields" disabled');
    expect(editPage.body).toContain('value="Family Dance"');

    const saved = await app.inject({
      method: 'POST',
      url: `/register/edit/${created.accessToken}`,
      ...csrfForm(editPage, {
        ...registrationPayload(),
        suggestions: 'Updated while cultural edits are closed.',
        performanceTitle: ['Tampered dance'],
        performanceParticipants: ['Other family'],
        performanceParticipantCount: ['3'],
        performanceDuration: ['6'],
        performanceIntroduction: ['Tampered introduction.'],
      }),
    });
    expect(saved.statusCode).toBe(303);
    const [registration] = await database.db.select().from(registrations)
      .where(eq(registrations.id, created.registration.id));
    const [performance] = await database.db.select().from(registrationPerformances)
      .where(eq(registrationPerformances.registrationId, created.registration.id));
    expect(registration.suggestions).toBe('Updated while cultural edits are closed.');
    expect(performance.title).toBe('Family Dance');
  });

  it('Signed-in registration uses the authenticated household', async () => {
    await setup();
    const { household } = await createOrLinkGoogleHousehold(database.db, {
      email: 'priya@example.com',
      name: 'Priya',
      sub: 'google-sub-registration',
    });

    const { token } = await createHouseholdSession(database.db, household.id);
    const form = await app.inject({ url: '/register', headers: { cookie: `pongal_session=${token}` } });
    const response = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(form, registrationPayload(), `pongal_session=${token}`),
    });
    expect(response.statusCode).toBe(303);
    expect(await database.db.select().from(households)).toHaveLength(1);
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toBe('priya@example.com');
    expect(emails[0].link).toContain(response.headers.location.split('?')[0]);
  });

  it('explains when the registration email could not be sent', async () => {
    await setup({ registrationEmailResult: false });
    const form = await app.inject('/register');
    const response = await app.inject({
      method: 'POST',
      url: '/register',
      ...csrfForm(form, registrationPayload()),
    });

    expect(response.statusCode).toBe(303);
    const status = await app.inject(response.headers.location);
    expect(status.body).toContain('We could not send the registration email.');
    expect(status.body).toContain('Your registration details are available on this page.');
    expect(status.body).not.toContain('please check your spam or junk folder.');
  });

  it('My Registrations is private and shows a QR only for confirmed registrations', async () => {
    await setup();
    const { household } = await createOrLinkGoogleHousehold(database.db, {
      email: 'priya@example.com',
      name: 'Priya',
      sub: 'google-sub-history',
    });
    const otherHousehold = await createHousehold(database.db, { email: 'other@example.com', name: 'Other family' }, 'public');
    const [event] = await database.db.select().from(events).where(eq(events.slug, 'pongal-2027'));
    const schema = buildRegistrationSchema(event.configSnapshot.registration);
    const firstData = validateRegistration(schema, registrationPayload()).data;
    const otherData = validateRegistration(schema, registrationPayload({
      contactName: 'Other family',
      contactEmail: 'other@example.com',
      attendees: [
        { name: 'Other family', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] },
        { name: 'Other attendee', ageBand: 'under_5', willingToVolunteer: false, volunteerRoles: [] },
      ],
    })).data;
    const firstRegistration = await createRegistration(database.db, { event, data: firstData, householdId: household.id });
    const otherRegistration = await createRegistration(database.db, { event, data: otherData, householdId: otherHousehold.id });
    await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: firstRegistration.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey: QR_KEY,
    });
    const { token } = await createHouseholdSession(database.db, household.id);

    const page = await app.inject({ url: '/account/registrations', headers: { cookie: `pongal_session=${token}` } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Pongal 2027');
    expect(page.body).toContain('Payment: Confirmed');
    expect(page.body).toContain('<h2 class="registration-history__title">Pongal 2027</h2>');
    expect(page.body).toContain('<dl class="registration-history__facts">');
    expect(page.body).toContain('class="registration-history__summary"');
    expect(page.body).toContain('<h3 class="registration-history__section-title">Attendees</h3>');
    expect(page.body).toContain('Contact the organizers for changes to non-cultural registration details. Cultural details can only be updated during the open edit window.');
    expect(page.body).toContain('Venue to be decided');
    expect(page.body).not.toContain('43 High St, Somersworth, NH 03878');
    expect(page.body).not.toContain('Open in Google Maps');
    expect(page.body).toContain('data:image/png;base64,');
    expect(page.body).not.toContain('Other attendee');
    expect(page.body).not.toContain(otherRegistration.registration.id);
  });

  it('shows cultural edit links and read-only guidance only while the window is open', async () => {
    let currentTime = new Date('2026-12-15T17:00:00.000Z');
    await setup({ now: () => currentTime });
    const [event] = await database.db.select().from(events);
    const schema = buildRegistrationSchema(event.configSnapshot.registration);
    const data = validateRegistration(schema, registrationPayload({
      performances: [{
        title: 'Family Dance',
        participantNames: '',
        participantCount: 2,
        durationMinutes: 5,
        compereIntroduction: '',
      }],
    })).data;
    const created = await createRegistration(database.db, { event, data, now: currentTime });
    const token = created.accessToken;
    const initiallyOpenStatus = await app.inject(`/register/access/${token}`);
    expect(initiallyOpenStatus.body).toContain('Cultural details can be updated online until the organizer disables edits.');
    expect(initiallyOpenStatus.body).toContain(`href="/register/access/${token}/culturals"`);

    await database.db.update(events).set({ culturalEditsDisabled: true }).where(eq(events.id, event.id));
    const closedStatus = await app.inject(`/register/access/${token}`);
    expect(closedStatus.body).toContain('Cultural updates are currently closed. Contact the organizers if you need to change them.');
    expect(closedStatus.body).not.toContain(`/register/access/${token}/culturals`);
    expect(closedStatus.body).toContain('Not provided');

    await database.db.update(events).set({ culturalEditDeadlineDate: '2026-12-28', culturalEditsDisabled: false }).where(eq(events.id, event.id));
    const openStatus = await app.inject(`/register/access/${token}`);
    expect(openStatus.body).toContain('You can update cultural details until December 28, 2026.');
    expect(openStatus.body).toContain(`href="/register/access/${token}/culturals"`);
    expect(openStatus.body).toContain('Contact the organizers for changes to non-cultural registration details. Cultural details can only be updated during the open edit window.');

    const { household } = await createOrLinkGoogleHousehold(database.db, {
      email: created.household.email,
      name: created.household.name,
      sub: 'google-sub-cultural-views',
    });
    const { token: sessionToken } = await createHouseholdSession(database.db, household.id, currentTime);
    const accountUrl = `/account/registrations/${created.registration.id}/culturals`;
    const openRegistrations = await app.inject({ url: '/account/registrations', headers: { cookie: `pongal_session=${sessionToken}` } });
    expect(openRegistrations.body).toContain(`href="${accountUrl}"`);
    expect(openRegistrations.body).toContain('You can update cultural details until December 28, 2026.');

    currentTime = new Date('2026-12-29T05:00:00.000Z');
    const expiredStatus = await app.inject(`/register/access/${token}`);
    expect(expiredStatus.body).toContain('The cultural update deadline has passed. Contact the organizers for changes.');
    expect(expiredStatus.body).not.toContain(`/register/access/${token}/culturals`);
    const expiredRegistrations = await app.inject({ url: '/account/registrations', headers: { cookie: `pongal_session=${sessionToken}` } });
    expect(expiredRegistrations.body).toContain('The cultural update deadline has passed. Contact the organizers for changes.');
    expect(expiredRegistrations.body).not.toContain(`href="${accountUrl}"`);
  });

  it('My Registrations redirects a signed-out visitor', async () => {
    await setup();
    const response = await app.inject('/account/registrations');
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toContain('/login?message=');
  });

  it('check-in page requires an authorized account and offers manual fallback', async () => {
    await setup();
    const signedOut = await app.inject('/check-in');
    expect(signedOut.statusCode).toBe(303);
    expect(signedOut.headers.location).toBe('/login');

    const { household } = await createOrLinkGoogleHousehold(database.db, {
      email: 'scanner@example.com',
      name: 'Scanner',
      sub: 'google-sub-no-checkin',
    });
    const { token } = await createHouseholdSession(database.db, household.id);
    const noPermission = await app.inject({ url: '/check-in', headers: { cookie: `pongal_session=${token}` } });
    expect(noPermission.statusCode).toBe(403);
    expect(noPermission.body).toContain('You don&#39;t have permission to check in attendees.');
    expect(noPermission.body).toContain('Enter pass code manually');
    expect(noPermission.body).not.toContain('<a href="/check-in">Scan Passes</a>');
  });

  it('authorized scanner previews and records a confirmed family once', async () => {
    await setup();
    const [event] = await database.db.select().from(events).where(eq(events.slug, 'pongal-2027'));
    const { household: scanner } = await createOrLinkGoogleHousehold(database.db, {
      email: 'scanner@example.com',
      name: 'Scanner volunteer',
      sub: 'google-sub-scanner-authorized',
    });
    await database.db.insert(checkInPermissions).values({
      eventId: event.id,
      householdId: scanner.id,
      grantedBy: 'organizer@example.com',
      grantedAt: new Date(),
    });
    const { token: sessionToken } = await createHouseholdSession(database.db, scanner.id);
    const schema = buildRegistrationSchema(event.configSnapshot.registration);
    const { data } = validateRegistration(schema, registrationPayload());
    const registration = await createRegistration(database.db, { event, data });
    const confirmed = await confirmRegistrationPayment(database.db, {
      eventId: event.id,
      registrationId: registration.registration.id,
      adminEmail: 'organizer@example.com',
      qrEncryptionKey: QR_KEY,
    });

    const scannerPage = await app.inject({ url: '/check-in', headers: { cookie: `pongal_session=${sessionToken}` } });
    expect(scannerPage.statusCode).toBe(200);
    expect(scannerPage.body).toContain('Scan QR code with camera');
    expect(scannerPage.body).toContain('<a href="/check-in">Scan Passes</a>');
    expect(scannerPage.body).toContain('Enter pass code manually');
    const setCookies = Array.isArray(scannerPage.headers['set-cookie'])
      ? scannerPage.headers['set-cookie']
      : [scannerPage.headers['set-cookie']].filter(Boolean);
    const csrfCookie = setCookies.find((cookie) => cookie.startsWith('pongal_csrf='))?.split(';')[0];
    const preview = await app.inject({
      method: 'POST',
      url: '/check-in/preview',
      ...csrfForm(scannerPage, { token: confirmed.token }, `pongal_session=${sessionToken}`),
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.body).toContain('Priya');
    expect(preview.body).toContain('check-in-result--ready');
    expect(preview.body).toContain('<li>Priya (11+)</li>');
    expect(preview.body).toContain('Check in household');

    const checkedIn = await app.inject({
      method: 'POST',
      url: '/check-in/confirm',
      ...csrfForm(preview, { token: confirmed.token }, `pongal_session=${sessionToken}; ${csrfCookie}`),
    });
    expect(checkedIn.statusCode).toBe(200);
    expect(checkedIn.body).toContain('Household checked in. Welcome!');
    expect(checkedIn.body).toContain('check-in-result--success');
    const repeated = await app.inject({
      method: 'POST',
      url: '/check-in/preview',
      ...csrfForm(scannerPage, { token: confirmed.token }, `pongal_session=${sessionToken}`),
    });

    expect(repeated.body).toContain('This household was already checked in.');
    expect(repeated.body).toContain('check-in-result--warning');

    const invalid = await app.inject({
      method: 'POST',
      url: '/check-in/preview',
      ...csrfForm(scannerPage, { token: 'not-a-pass' }, `pongal_session=${sessionToken}`),
    });
    expect(invalid.body).toContain('Pass not recognized.');
    expect(invalid.body).toContain('check-in-result--error');

    const [permission] = await database.db.select().from(checkInPermissions).where(eq(checkInPermissions.householdId, scanner.id));
    await database.db.update(checkInPermissions)
      .set({ revokedAt: new Date(), revokedBy: 'organizer@example.com' })
      .where(eq(checkInPermissions.id, permission.id));
    const revokedScan = await app.inject({
      method: 'POST',
      url: '/check-in/preview',
      ...csrfForm(scannerPage, { token: confirmed.token }, `pongal_session=${sessionToken}; ${csrfCookie}`),
    });
    expect(revokedScan.statusCode).toBe(403);
  });
});