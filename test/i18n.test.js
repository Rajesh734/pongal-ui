import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { loadEventConfigs } from '../src/core/event-config.js';
import { seedEvents } from '../src/db/seed-events.js';
import { events } from '../src/db/schema/index.js';
import { buildApp } from '../src/server.js';
import { createHouseholdSession, createOrLinkGoogleHousehold } from '../src/modules/auth/service.js';
import { buildRegistrationSchema, validateRegistration } from '../src/shared/registration-schema.js';
import { CATALOGS, LOCALES } from '../src/shared/i18n/index.js';
import { editLinkEmail, registrationAccessEmail, registrationRefundEmail, verificationEmail } from '../src/modules/survey/mailer.js';
import { migratedMemoryDb, testConfig } from './helpers.js';
import { surveyApp } from './survey-app.js';

const APP_BASE_URL = 'https://portal.example.org';
const QR_KEY = Buffer.alloc(32, 31).toString('base64');
const TRANSLATED = ['ta', 'te', 'kn', 'ml'];

// Messages produced by services and routes that reach portal visitors without a literal t() call.
const DYNAMIC_KEYS = [
  'An active registration already exists for this household and event.',
  'This household is unavailable for new registrations. Contact an organizer.',
  'A confirmed registration cannot be changed here. Contact the organizers for help.',
  'Enter the name shown on the Zelle payment.',
  'Enter the Zelle confirmation or payment reference.',
  'Enter a name between 2 and 150 characters.',
  'Enter a country code and a 10-digit mobile number.',
  'Enter a country code and a 10-digit WhatsApp number, and agree to event-related WhatsApp contact.',
  'Too many registration attempts. Try again later.',
  'Too many sign-in attempts. Try again later.',
  'Registration not found',
  'This registration link is no longer valid.',
  'This person needs a verified household account before check-in access can be granted.',
  'This registration is no longer available.',
  'Payment record is missing for this registration.',
  'Confirmed payment has no entry pass. Contact support.',
  'This registration is not awaiting payment.',
  'Payment amount no longer matches the registration total.',
  'Payment status changed. Reload the payment queue.',
  'Enter the Zelle email address or phone number used for the refund.',
  'Enter a Zelle confirmation or payment reference up to 150 characters.',
  'The refund amount no longer matches the amount due. Reload the refund queue.',
  'This event is no longer available.',
  'Registration status changed. Reload the payment queue.',
  "You don't have permission to check in attendees.",
  'Your check-in access has been revoked.',
  'Payment pending',
];

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (name === 'vendor' || name === 'catalogs') return [];
    if (statSync(file).isDirectory()) return sourceFiles(file);
    return /\.(eta|js)$/.test(name) ? [file] : [];
  });
}

function literalKeys() {
  const pattern = /(?:\bit\.|\brequest\.|(?<![\w$.]))t\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g;
  const keys = new Set();
  for (const file of sourceFiles('src')) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(pattern)) keys.add((match[1] ?? match[2]).replaceAll("\\'", "'"));
  }
  return keys;
}

function schemaMessages() {
  const text = readFileSync('src/shared/registration-schema.js', 'utf8');
  return [...text.matchAll(/'((?:[^'\\]|\\.)*[.])'/g)].map((match) => match[1]).filter((message) => /^[A-Z]/.test(message) && !message.includes('${'));
}

const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(',');

describe('message catalogs', () => {
  it('offer the five languages with English first', () => {
    expect(LOCALES.map((locale) => locale.code)).toEqual(['en', 'ta', 'te', 'kn', 'ml']);
  });

  it('contain the same keys, with the same placeholders and no empty text, in every language', () => {
    const keys = Object.keys(CATALOGS.ta).sort();
    for (const code of TRANSLATED) {
      expect(Object.keys(CATALOGS[code]).sort(), code).toEqual(keys);
      for (const key of keys) {
        expect(CATALOGS[code][key].trim(), `${code}: ${key}`).not.toBe('');
        expect(placeholders(CATALOGS[code][key]), `${code}: ${key}`).toBe(placeholders(key));
      }
    }
  });

  it('cover every label, message and validation error the portal shows', () => {
    const required = [...literalKeys(), ...schemaMessages(), ...DYNAMIC_KEYS];
    expect(required.length).toBeGreaterThan(100);
    for (const code of TRANSLATED) {
      const missing = required.filter((key) => !(key in CATALOGS[code]));
      expect(missing, `${code} is missing translations`).toEqual([]);
    }
  });

  it('translate every label and message taken from the event configuration', () => {
    const [event] = loadEventConfigs('config/events');
    const { survey, days } = event.config;
    const labels = [
      ...[survey.food_options, survey.volunteer_roles, survey.cultural_options, survey.headcount_bands].flat().map((option) => option.label),
      ...days.map((day) => day.label),
      survey.closed_message,
    ].filter((label) => !/^\$/.test(label));
    for (const code of TRANSLATED) {
      const missing = labels.filter((label) => !(label in CATALOGS[code]));
      expect(missing, `${code} is missing event labels`).toEqual([]);
    }
  });

  it('translate every volunteer role label from the event configuration', () => {
    const [event] = loadEventConfigs('config/events');
    for (const role of event.config.registration.volunteer_roles) {
      for (const code of TRANSLATED) expect(CATALOGS[code][role.label], `${code}: ${role.label}`).toBeTruthy();
    }
  });
});

let app;
let database;
afterEach(async () => {
  await app?.close();
  await database?.close();
  app = undefined;
  database = undefined;
});

async function setup({ now = () => new Date('2026-12-15T17:00:00.000Z') } = {}) {
  database = await migratedMemoryDb();
  await seedEvents(database.db, loadEventConfigs('config/events'), { info() {} });
  app = await buildApp(testConfig({ APP_BASE_URL, QR_PASS_ENCRYPTION_KEY: QR_KEY }), { database, now });
}

const lang = (code) => ({ cookie: `pongal_lang=${code}` });

describe('language selection', () => {
  it('uses English with the selector on a first visit', async () => {
    await setup();
    const response = await app.inject('/about');
    expect(response.body).toContain('<html lang="en">');
    expect(response.body).toContain('About Eastcoast Tamil Community');
    expect(response.body).toContain('hreflang="en" aria-current="true">English</a>');
    expect(String(response.headers['set-cookie'] ?? '')).not.toContain('pongal_lang');
  });

  it('switches language, saves it, and keeps it across pages', async () => {
    await setup();
    const selected = await app.inject('/about?lang=ml');
    expect(selected.body).toContain('<html lang="ml">');
    expect(selected.body).toContain('ഈസ്റ്റ്‌കോസ്റ്റ് തമിഴ് കമ്മ്യൂണിറ്റിയെക്കുറിച്ച്');
    expect(selected.body).toContain('hreflang="ml" aria-current="true">മലയാളം</a>');
    const cookie = [].concat(selected.headers['set-cookie']).find((value) => value.startsWith('pongal_lang='));
    expect(cookie).toMatch(/^pongal_lang=ml; Path=\/; Max-Age=31536000/);

    for (const url of ['/register', '/about', '/']) {
      const page = await app.inject({ url, headers: lang('ml') });
      expect(page.body, url).toContain('<html lang="ml">');
    }
    const register = await app.inject({ url: '/register', headers: lang('ml') });
    expect(register.body).toContain('പ്രധാന ബന്ധപ്പെടൽ വ്യക്തിയും പങ്കെടുക്കുന്നയാൾ 1 ഉം');
    expect(register.body).toContain('രജിസ്റ്റർ ചെയ്യുക</title>');
  });

  it.each(['en', 'ta', 'te', 'kn', 'ml'])('localizes the venue update, feedback callout, and form labels in %s', async (code) => {
    await setup();
    const translate = (key) => CATALOGS[code][key] ?? key;
    const home = await app.inject({ url: '/', headers: lang(code) });
    const registration = await app.inject({ url: '/register', headers: lang(code) });
    const homeText = home.body.replaceAll('&#39;', "'");
    const deadline = home.body.match(/class="registration-deadline__date">([^<]+)<\/strong>/)?.[1];
    expect(deadline).toBeTruthy();

    for (const key of [
      'Venue to be decided',
      'Location will be finalized based on registered headcount and attendee feedback for comfort and value.',
      'Venue Update & Community Feedback',
      "Thank you to everyone who shared feedback on the pros and cons of last year's venue! To clarify, our 2027 venue is still to be decided, we have not locked in last year's location.",
      'We will select the 2027 venue based directly on our total number of registrations and your input, ensuring the space is comfortable, convenient, and reasonably priced for all families.',
      'Share Your Suggestions:',
      "You are welcome to share your suggestions and feedback from last year's celebration to help us learn and plan better for Pongal 2027.",
      'Register Early:',
    ]) {
      expect(homeText, `${code}: ${key}`).toContain(translate(key).replaceAll('&', '&amp;'));
    }
    const registerEarly = translate('Please register your household by {date}, so we can finalize the best venue for our community.')
      .replace('{date}', deadline);
    expect(homeText, `${code}: active registration deadline`).toContain(registerEarly);
    expect(home.body).not.toContain('43 High St, Somersworth, NH 03878');
    expect(home.body).not.toContain('Located near Somersworth City Hall on High Street');
    expect(home.body).not.toContain('Open in Google Maps');
    expect(home.body).toContain(translate('Event Agenda'));
    expect(home.body).toContain(translate('Registration closes on'));
    expect(home.body).toContain(translate('Registration remains open through this date and closes at midnight afterward.'));
    expect(registration.body).toContain(translate('Registration closes on'));
    expect(registration.body).toContain(translate('Registration remains open through this date and closes at midnight afterward.'));
    expect(registration.body).toContain(translate('Suggestions / Feedback for Pongal 2027'));
    expect(registration.body).toContain(translate('Recommended: Sign up or sign in first to track your registration status and view event updates.'));
    expect(registration.body).toContain(translate('Sign up'));
    expect(registration.body).toContain(translate('Sign in'));
    expect(registration.body).toContain(translate('Continue as a guest'));
    expect(registration.body).toContain('href="/signup"');
    expect(registration.body).toContain('href="/login"');
  });

  it.each(['en', 'ta', 'te', 'kn', 'ml'])('localizes cultural form labels and edit guidance in %s', async (code) => {
    await setup({ now: () => new Date('2026-12-15T17:00:00.000Z') });
    const [event] = await database.db.select().from(events);
    const translate = (key) => CATALOGS[code][key] ?? key;
    const registration = await app.inject({ url: '/register', headers: lang(code) });
    expect(registration.body).toContain(translate('Performer or group name (optional)'));
    expect(registration.body).toContain(translate('Short introduction for the compere'));
    expect(registration.body).not.toContain(translate('Short introduction for the compere (optional)'));
    expect(registration.body).toContain(translate('Cultural details can be updated online until the organizer disables edits.'));

    await database.db.update(events).set({ culturalEditDeadlineDate: '2099-01-01' }).where(eq(events.id, event.id));
    const open = await app.inject({ url: '/register', headers: lang(code) });
    const [beforeDate, afterDate] = translate('You can update cultural details until {date}. Other registration details cannot be changed online.').split('{date}');
    expect(open.body).toContain(beforeDate);
    expect(open.body).toContain(afterDate);

    await database.db.update(events).set({ culturalEditDeadlineDate: '2026-12-10' }).where(eq(events.id, event.id));
    const expired = await app.inject({ url: '/register', headers: lang(code) });
    expect(expired.body).toContain(translate('The cultural update deadline has passed. Contact the organizers for changes.'));
  });

  it.each(['en', 'ta', 'te', 'kn', 'ml'])('localizes the guest cultural edit view in %s', async (code) => {
    await setup({ now: () => new Date('2026-12-15T17:00:00.000Z') });
    const [event] = await database.db.select().from(events);
    await database.db.update(events).set({ culturalEditDeadlineDate: '2099-01-01' }).where(eq(events.id, event.id));
    const translate = (key) => CATALOGS[code][key] ?? key;
    const form = await app.inject({ url: '/register', headers: lang(code) });
    const csrfToken = form.body.match(/name="_csrf" value="([^"]+)"/)?.[1];
    const csrfCookie = [].concat(form.headers['set-cookie'])
      .find((value) => value.startsWith('pongal_csrf='))?.split(';')[0];
    const created = await app.inject({
      method: 'POST',
      url: '/register',
      headers: {
        origin: APP_BASE_URL,
        cookie: [csrfCookie, `pongal_lang=${code}`].filter(Boolean).join('; '),
      },
      payload: {
        _csrf: csrfToken,
        contactName: 'Priya',
        contactEmail: 'priya@example.com',
        mobileCountryCode: '+1',
        mobileNumber: '6031234567',
        whatsappCountryCode: '+1',
        whatsappNumber: '',
        whatsappConsent: false,
        attendees: [{ name: 'Priya', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] }],
        performances: [],
      },
    });
    expect(created.statusCode).toBe(303);
    const token = created.headers.location.match(/^\/register\/access\/([A-Za-z0-9_-]{43})\?/)?.[1];
    const status = await app.inject({ url: `/register/access/${token}`, headers: lang(code) });
    expect(status.body).toContain(translate('No cultural performances have been submitted.'));
    expect(status.body).toContain(translate('Contact the organizers for changes to non-cultural registration details. Cultural details can only be updated during the open edit window.'));
    const updatedRegistrationStatus = await app.inject({ url: `/register/access/${token}?updated=1`, headers: lang(code) });
    expect(updatedRegistrationStatus.body).toContain(translate('Registration updated. Review the revised payment balance below.'));
    const [statusBeforeDate, statusAfterDate] = translate('You can update cultural details until {date}. Other registration details cannot be changed online.').split('{date}');
    expect(status.body).toContain(statusBeforeDate);
    expect(status.body).toContain(statusAfterDate);

    const { household } = await createOrLinkGoogleHousehold(database.db, {
      email: 'priya@example.com',
      name: 'Priya',
      sub: `google-sub-cultural-i18n-${code}`,
    });
    const { token: sessionToken } = await createHouseholdSession(database.db, household.id, new Date('2026-12-15T17:00:00.000Z'));
    const account = await app.inject({
      url: '/account/registrations',
      headers: { cookie: `pongal_session=${sessionToken}; pongal_lang=${code}` },
    });
    expect(account.body).toContain(translate('Contact the organizers for changes to non-cultural registration details. Cultural details can only be updated during the open edit window.'));
    expect(account.body).toContain(translate('Update cultural details'));
    expect(account.body).toContain(translate('No cultural performances have been submitted.'));

    const edit = await app.inject({ url: `/register/access/${token}/culturals`, headers: lang(code) });
    expect(edit.statusCode).toBe(200);
    expect(edit.body).toContain('<html lang="' + code + '">');
    expect(edit.body).toContain(translate('Only cultural performance details can be changed here. Other registration details remain read-only.'));
    expect(edit.body).toContain(translate('Performer or group name (optional)'));
    expect(edit.body).toContain(translate('Short introduction for the compere'));
    expect(edit.body).toContain(translate('Save cultural details'));
    const [beforeDate, afterDate] = translate('You can update cultural details until {date}. Other registration details cannot be changed online.').split('{date}');
    expect(edit.body).toContain(beforeDate);
    expect(edit.body).toContain(afterDate);
    const culturalCsrfToken = edit.body.match(/name="_csrf" value="([^"]+)"/)?.[1];
    const culturalCsrfCookie = [].concat(edit.headers['set-cookie'])
      .find((value) => value.startsWith('pongal_csrf='))?.split(';')[0];
    const updated = await app.inject({
      method: 'POST',
      url: `/register/access/${token}/culturals`,
      headers: {
        origin: APP_BASE_URL,
        cookie: [culturalCsrfCookie, `pongal_lang=${code}`].filter(Boolean).join('; '),
      },
      payload: {
        _csrf: culturalCsrfToken,
        performanceId: [''],
        performanceTitle: ['Family Dance'],
        performanceParticipants: ['Priya and friends'],
        performanceParticipantCount: ['2'],
        performanceDuration: ['5'],
        performanceIntroduction: ['A traditional dance.'],
      },
    });
    expect(updated.statusCode).toBe(303);
    const updatedStatus = await app.inject({ url: updated.headers.location, headers: lang(code) });
    expect(updatedStatus.body).toContain(translate('Cultural details updated. Other registration details remain unchanged.'));
  });

  it('lets the visitor change the saved language back to English', async () => {
    await setup();
    const back = await app.inject({ url: '/about?lang=en', headers: lang('ta') });
    expect(back.body).toContain('<html lang="en">');
    expect([].concat(back.headers['set-cookie']).join(';')).toContain('pongal_lang=en');
  });

  it.each(['xx', 'EN', '../etc'])('falls back to English with a notice for the unsupported code "%s"', async (code) => {
    await setup();
    const response = await app.inject({ url: `/about?lang=${encodeURIComponent(code)}` });
    expect(response.body).toContain('<html lang="en">');
    expect(response.body).toContain('English is selected because that language is unavailable.');
  });

  it('falls back to English for a saved unsupported language', async () => {
    await setup();
    const response = await app.inject({ url: '/about', headers: lang('zz') });
    expect(response.body).toContain('<html lang="en">');
    expect(response.body).toContain('English is selected because that language is unavailable.');
  });

  it('keeps organizer pages in English', async () => {
    await setup();
    const response = await app.inject({ url: '/admin', headers: lang('ta') });
    expect(response.body).not.toContain('தமிழ்');
  });

  it('serves the selected language catalog to the browser from the site itself', async () => {
    await setup();
    const catalog = await app.inject('/shared/i18n/catalogs/te.js');
    expect(catalog.statusCode).toBe(200);
    expect(catalog.body).toContain('నమోదు చేయండి');
    expect((await app.inject('/shared/i18n/browser.js')).statusCode).toBe(200);
  });
});

describe('localized validation', () => {
  const event = () => loadEventConfigs('config/events')[0].config.registration;

  it('translates server validation messages and leaves English as the default', () => {
    const schema = buildRegistrationSchema(event());
    const raw = { contactEmail: 'priya@example.com', mobileNumber: '6031234567', attendees: [{ name: '', ageBand: '11_plus' }] };
    const english = validateRegistration(schema, raw);
    expect(english.errors.attendees).toBe('Enter a name for each attendee.');

    const telugu = validateRegistration(schema, raw, (key, vars) => (CATALOGS.te[key] ?? key).replace(/\{(\w+)\}/g, (m, name) => vars?.[name] ?? m));
    expect(telugu.errors.attendees).toBe(CATALOGS.te['Enter a name for each attendee.']);
  });

  it('translates the performance time limit message with its numbers', () => {
    const schema = buildRegistrationSchema(event());
    const raw = {
      contactName: 'Priya', contactEmail: 'priya@example.com', mobileNumber: '6031234567',
      attendees: [{ name: 'Priya', ageBand: '11_plus' }],
      performances: [{ title: 'Dance', participantNames: 'Priya', participantCount: 1, durationMinutes: 6, compereIntroduction: 'Hi' }],
    };
    const translate = (key, vars) => (CATALOGS.ta[key] ?? key).replace(/\{(\w+)\}/g, (m, name) => vars?.[name] ?? m);
    const { errors } = validateRegistration(schema, raw, translate);
    expect(errors.performances).toContain('4');
    expect(errors.performances).toContain('தனி நிகழ்ச்சிக்கு');
  });

  it('shows the form error in the selected language and keeps what the visitor typed', async () => {
    await setup();
    const form = await app.inject({ url: '/register', headers: lang('te') });
    const token = form.body.match(/name="_csrf" value="([^"]+)"/)[1];
    const response = await app.inject({
      method: 'POST',
      url: '/register',
      headers: { origin: APP_BASE_URL, cookie: `pongal_csrf=${token}; pongal_lang=te`, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        _csrf: token, contactEmail: 'priya@example.com', mobileCountryCode: '+1', mobileNumber: '6031234567',
        attendeeName: '', attendeeAgeBand: '11_plus',
      }).toString(),
    });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain(CATALOGS.te['Add at least one attendee to continue.']);
    expect(response.body).toContain(CATALOGS.te['Please fix the highlighted details below.']);
    expect(response.body).toContain('value="priya@example.com"');
  });
});

describe('localized survey, emails and organizer pages', () => {
  it('shows the interest survey and its validation errors in the selected language', async () => {
    const survey = await surveyApp();
    try {
      const page = await survey.app.inject({ url: '/s/pongal-2027', headers: lang('ta') });
      expect(page.body).toContain('<html lang="ta">');
      expect(page.body).toContain(CATALOGS.ta['Which days could you attend?']);
      expect(page.body).toContain(CATALOGS.ta['Veg']);
      expect(page.body).toContain(CATALOGS.ta['Saturday, Jan 16']);

      const rejected = await survey.submit({ name: '' }, lang('te'));
      expect(rejected.statusCode).toBe(400);
      expect(rejected.body).toContain(CATALOGS.te['Please enter your name (at least 2 letters).']);
    } finally {
      await survey.app.close();
    }
  });

  it('writes emails in the language of the visitor and in English by default', () => {
    const t = (key, vars) => (CATALOGS.ml[key] ?? key).replace(/\{(\w+)\}/g, (match, name) => vars?.[name] ?? match);
    const malayalam = verificationEmail({ link: 'https://example.org/v/1', t });
    expect(malayalam.subject).toBe(CATALOGS.ml['Verify your Pongal family account']);
    expect(malayalam.text).toContain(CATALOGS.ml['Use this one-time link to verify your household account:']);
    expect(editLinkEmail({ eventName: 'Pongal 2027', link: 'https://example.org/e', closesText: 'Tue', t }).subject).toBe(CATALOGS.ml['Your {event} survey link'].replace('{event}', 'Pongal 2027'));
    expect(verificationEmail({ link: 'https://example.org/v/1' }).subject).toBe('Verify your Pongal family account');
    expect(registrationAccessEmail({ eventName: 'Pongal 2027', link: 'https://example.org/r' }).subject).toBe('Pongal 2027 registration received');

    for (const code of ['en', 'ta', 'te', 'kn', 'ml']) {
      const translate = (key, vars) => (CATALOGS[code][key] ?? key)
        .replace(/\{(\w+)\}/g, (match, name) => vars?.[name] ?? match);
      const email = registrationRefundEmail({
        eventName: 'Pongal 2027',
        name: 'Priya',
        amountCents: 3500,
        zelleDestination: 'priya@example.com',
        zelleReference: 'ZELLE-REFUND-1',
        link: 'https://example.org/r',
        t: translate,
      });
      expect(email.subject).toContain(code === 'en' ? 'Pongal 2027 refund processed' : translate('{event} refund processed', { event: 'Pongal 2027' }));
      expect(email.text).toContain(translate('Your {amount} refund for {event} has been processed.', {
        amount: '$35.00',
        event: 'Pongal 2027',
      }));
      expect(email.text).toContain(translate('Eastcoast Tamil Community has refunded {amount} for {event} via Zelle to {destination}.', {
        amount: '$35.00',
        event: 'Pongal 2027',
        destination: 'priya@example.com',
      }));
      expect(email.text).toContain(translate('Zelle confirmation or payment reference: {reference}', {
        reference: 'ZELLE-REFUND-1',
      }));
    }
  });

  it('keeps organizer pages in English and without the language bar', async () => {
    const survey = await surveyApp({ config: { ADMIN_DEV_EMAIL: 'dev@example.com', NODE_ENV: 'development' } });
    try {
      const page = await survey.app.inject({ url: '/admin/payments', headers: lang('kn') });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('<html lang="en">');
      expect(page.body).toContain('Payments awaiting organizer verification');
      expect(page.body).not.toContain('lang-bar');
    } finally {
      await survey.app.close();
    }
  });
});
