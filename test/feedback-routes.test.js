import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { clientIp } from '../src/core/abuse.js';
import { feedbackSubmissions, householdAuth, households } from '../src/db/schema/index.js';
import { createHouseholdSession } from '../src/modules/auth/service.js';
import { translatorFor } from '../src/shared/i18n/index.js';
import { encodeForm, surveyApp } from './survey-app.js';

let ctx;

afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
});

async function setup(options = {}) {
  ctx = await surveyApp(options);
  return ctx;
}

function csrfDetails(page) {
  const csrfToken = page.body.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const cookies = Array.isArray(page.headers['set-cookie']) ? page.headers['set-cookie'] : [page.headers['set-cookie']].filter(Boolean);
  const csrfCookie = cookies.find((cookie) => cookie.startsWith('pongal_csrf='))?.split(';')[0];
  return { csrfToken, csrfCookie };
}

async function submit(page, fields, { ip = '203.0.113.17', extraCookie = '', ...headers } = {}) {
  const { csrfToken, csrfCookie } = csrfDetails(page);
  return ctx.app.inject({
    method: 'POST',
    url: '/feedback',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'http://localhost:3000',
      cookie: [csrfCookie, extraCookie].filter(Boolean).join('; '),
      ...(ip ? { 'cf-connecting-ip': ip } : {}),
      ...headers,
    },
    payload: encodeForm({ ...fields, _csrf: csrfToken }),
  });
}

const validFeedback = (overrides = {}) => ({
  submissionTiming: 'before_event',
  name: 'Priya Raman',
  email: 'Priya@Example.com',
  registrationStatus: 'already_registered',
  householdPriorities: ['ticket_price_value', 'parking_availability'],
  adultTicketPrice: 'usd_35',
  childTicketPrice: 'flexible',
  suggestedVenueName: 'Community Hall, Exeter',
  estimatedVenueRentalPrice: '500',
  venueNotes: 'Comfortable seating and parking nearby.',
  suggestionsFeedback: 'Please keep the venue comfortable and affordable.',
  ...overrides,
});

describe('feedback page and submissions', () => {
  it('uses the Cloudflare client IP first and request.ip as fallback', () => {
    expect(clientIp({ headers: { 'cf-connecting-ip': '203.0.113.8' }, ip: '127.0.0.1' })).toBe('203.0.113.8');
    expect(clientIp({ headers: {}, ip: '198.51.100.8', socket: { remoteAddress: '127.0.0.1' } })).toBe('198.51.100.8');
  });

  it('renders every field and localizes the public form across supported languages', async () => {
    await setup();
    for (const locale of ['en', 'ta', 'te', 'kn', 'ml']) {
      const page = await ctx.app.inject({ url: '/feedback', headers: { cookie: `pongal_lang=${locale}` } });
      const t = translatorFor(locale);
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain(t('Feedback & Venue Suggestions').replaceAll('&', '&amp;'));
      expect(page.body).toContain(t('Your Name').replaceAll('&', '&amp;'));
      expect(page.body).toContain(t('Email Address').replaceAll('&', '&amp;'));
      expect(page.body).toContain(t('Your Suggestions & Feedback').replaceAll('&', '&amp;'));
      expect(page.body).toContain(t('Feedback').replaceAll('&', '&amp;'));
      expect(page.body).toContain('name="submissionTiming"');
      expect(page.body).toContain('name="householdPriorities"');
      expect(page.body).toContain('name="estimatedVenueRentalPrice"');
      expect(page.body).not.toContain('name="adultTicketPrice"');
      expect(page.body).not.toContain('name="childTicketPrice"');
      expect(page.body).not.toContain(t('Comfortable Ticket Price per Adult'));
      expect(page.body).not.toContain(t('Comfortable Ticket Price per Child'));
    }

    const home = await ctx.app.inject('/');
    expect(home.body).toContain('<a href="/feedback">Share Your Suggestions:</a>');
  });

  it('persists valid guest feedback and stores only a hashed client IP', async () => {
    await setup();
    const page = await ctx.app.inject('/feedback');
    const form = validFeedback();
    delete form.adultTicketPrice;
    delete form.childTicketPrice;
    const response = await submit(page, form);

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Thank you for sharing your feedback.');
    const [row] = await ctx.db.select().from(feedbackSubmissions);
    expect(row).toMatchObject({
      submissionTiming: 'before_event',
      name: 'Priya Raman',
      email: 'priya@example.com',
      registrationStatus: 'already_registered',
      householdPriorities: ['ticket_price_value', 'parking_availability'],
      adultTicketPrice: null,
      childTicketPrice: null,
      suggestedVenueName: 'Community Hall, Exeter',
      estimatedVenueRentalPrice: 500,
      venueNotes: 'Comfortable seating and parking nearby.',
      suggestionsFeedback: 'Please keep the venue comfortable and affordable.',
      userId: null,
      clientIpHash: createHash('sha256').update('203.0.113.17').digest('hex'),
    });
    expect(row.clientIpHash).not.toContain('203.0.113.17');
  });

  it('autofills signed-in household details and associates the submission with that household', async () => {
    await setup();
    const [household] = await ctx.db.insert(households).values({
      name: 'Signed In Household',
      email: 'signed-in@example.com',
    }).returning();
    await ctx.db.insert(householdAuth).values({
      householdId: household.id,
      passwordHash: 'test-hash',
      emailVerifiedAt: new Date('2026-11-20T00:00:00Z'),
    });
    const { token } = await createHouseholdSession(ctx.db, household.id, new Date('2026-11-21T00:00:00Z'));
    const sessionCookie = `pongal_session=${token}`;
    const page = await ctx.app.inject({ url: '/feedback', headers: { cookie: sessionCookie } });

    expect(page.body).toContain('id="feedbackName" name="name" maxlength="100" value="Signed In Household"');
    expect(page.body).toContain('id="feedbackEmail" name="email" type="email" maxlength="150" value="signed-in@example.com"');

    const response = await submit(page, validFeedback({ name: '', email: '' }), { extraCookie: sessionCookie });
    expect(response.statusCode).toBe(200);
    const [row] = await ctx.db.select().from(feedbackSubmissions);
    expect(row.userId).toBe(household.id);
  });

  it('rejects invalid fields and oversized request bodies', async () => {
    await setup();
    const page = await ctx.app.inject('/feedback');
    const invalid = await submit(page, validFeedback({
      submissionTiming: '',
      email: 'not-an-email',
      suggestionsFeedback: '',
    }));

    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toContain('Select when you are submitting feedback.');
    expect(invalid.body).toContain('Enter a valid email address.');
    expect(invalid.body).toContain('Enter your suggestions and feedback.');
    expect(await ctx.db.select().from(feedbackSubmissions)).toHaveLength(0);

    const tooLarge = await ctx.app.inject({
      method: 'POST',
      url: '/feedback',
      headers: { 'content-type': 'application/json' },
      payload: { comments: 'x'.repeat(17_000) },
    });
    expect(tooLarge.statusCode).toBe(413);
  });

  it('requires a valid same-origin CSRF token before accepting POSTs', async () => {
    await setup();
    const rejected = await ctx.app.inject({
      method: 'POST',
      url: '/feedback',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost:3000' },
      payload: encodeForm(validFeedback()),
    });
    expect(rejected.statusCode).toBe(403);
    expect(rejected.body).toContain('Your form security check expired.');
    expect(await ctx.db.select().from(feedbackSubmissions)).toHaveLength(0);
  });

  it('silently accepts a filled honeypot without saving it', async () => {
    await setup();
    const page = await ctx.app.inject('/feedback');
    const response = await submit(page, { website_url: 'https://spam.example' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Thank you for sharing your feedback.');
    expect(await ctx.db.select().from(feedbackSubmissions)).toHaveLength(0);
  });

  it('limits each Cloudflare client IP to three submissions per fifteen minutes', async () => {
    await setup();
    const page = await ctx.app.inject('/feedback');
    for (let count = 0; count < 3; count += 1) {
      expect((await submit(page, validFeedback(), { ip: '198.51.100.10' })).statusCode).toBe(200);
    }
    const limited = await submit(page, validFeedback(), { ip: '198.51.100.10' });
    expect(limited.statusCode).toBe(429);
    expect(limited.body).toContain('You have reached the feedback submission limit.');
    expect((await submit(page, validFeedback(), { ip: '198.51.100.11' })).statusCode).toBe(200);
  });

  it('skips Turnstile network verification when unconfigured and verifies it when configured', async () => {
    let calls = 0;
    await setup({ fetchImpl: async () => { calls += 1; throw new Error('must not fetch when unset'); } });
    const noWidgetPage = await ctx.app.inject('/feedback');
    expect(noWidgetPage.body).not.toContain('cf-turnstile');
    expect((await submit(noWidgetPage, validFeedback())).statusCode).toBe(200);
    expect(calls).toBe(0);
    await ctx.app.close();

    ctx = await surveyApp({
      config: { TURNSTILE_SITE_KEY: 'site-key', TURNSTILE_SECRET: 'secret-key' },
      fetchImpl: async () => ({
        status: 200,
        json: async () => ({ success: true }),
      }),
    });
    const widgetPage = await ctx.app.inject('/feedback');
    expect(widgetPage.body).toContain('class="cf-turnstile"');
    const verified = await submit(widgetPage, validFeedback({ 'cf-turnstile-response': 'token' }));
    expect(verified.statusCode).toBe(200);
    expect(await ctx.db.select().from(feedbackSubmissions)).toHaveLength(1);
  });
});
