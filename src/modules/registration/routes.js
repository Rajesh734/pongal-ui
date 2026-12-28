import { and, eq, isNull } from 'drizzle-orm';
import QRCode from 'qrcode';
import { clientIp } from '../../core/abuse.js';
import { hasValidCsrfToken, isSameOrigin, issueCsrfToken } from '../../core/csrf.js';
import { googleMapsSearchUrl } from '../../core/site.js';
import { events, registrationPerformances, registrations } from '../../db/schema/index.js';
import { findHouseholdSession } from '../auth/service.js';
import { PHONE_COUNTRIES, splitPhoneE164 } from '../../shared/phone-countries.js';
import { calculateFamilyTotal, summarizeAgeBands } from '../../shared/registration-pricing.js';
import { formatRegistrationDeadline, registrationDeadlineCloseAt } from '../../shared/registration-deadline.js';
import {
  buildCulturalPerformanceSchema,
  buildRegistrationSchema,
  normalizeCulturalPerformanceInput,
  normalizeRegistrationInput,
  validateRegistration,
} from '../../shared/registration-schema.js';
import {
  CheckInAccessError,
  hasCheckInPermission,
  previewCheckIn,
  recordCheckIn,
  recordCheckInByRegistration,
  searchCheckInCandidates,
} from './checkin-service.js';
import {
  createRegistration,
  declarePaymentSent,
  confirmRegistrationPayment,
  findRegistrationByAccessToken,
  listHouseholdRegistrations,
  PaymentDeclarationError,
  RegistrationEditError,
  RegistrationConflictError,
  RegistrationOwnershipError,
  updateCulturalPerformances,
  updateRegistration,
} from './service.js';

const VIEWS = 'modules/registration/views';
const SESSION_COOKIE = 'pongal_session';

function cookieValue(header, name) {
  for (const part of (header ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return null;
}

function formatAmount(cents) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

export async function registrationRoutes(app, { db, config, mailer = null, now = () => new Date() } = {}) {
  const submissionLimit = app.rateLimit({
    max: 10,
    timeWindow: 60 * 60 * 1000,
    keyGenerator: clientIp,
    errorResponseBuilder: () => ({ statusCode: 429, message: 'Too many registration attempts. Try again later.' }),
  });

  app.decorateRequest('registrationAccount', null);
  app.addHook('onRequest', async (request) => {
    const token = cookieValue(request.headers.cookie, SESSION_COOKIE);
    request.registrationAccount = request.siteAccount ?? (token ? await findHouseholdSession(db, token, now()) : null);
  });
  app.addHook('preValidation', async (request, reply) => {
    if (request.method !== 'POST') return;
    if (!isSameOrigin(request, config)) {
      request.log.warn({ origin: request.headers.origin ?? null, expected: config.APP_BASE_URL ?? null }, 'Blocked form post: origin does not match APP_BASE_URL');
      return reply.code(403).send('Request origin is not allowed.');
    }
    if (!hasValidCsrfToken(request)) return reply.code(403).send('Form security check failed. Reload the page and try again.');
  });

  async function currentEvent() {
    const [event] = await db.select().from(events).where(eq(events.slug, 'pongal-2027'));
    return event?.configSnapshot?.registration && event.registrationDeadlineDate && !event.cancelledAt ? event : null;
  }

  async function notifyOrganizer(event, registration, paymentDetails = {}) {
    if (!mailer?.sendRegistrationReviewNotificationEmail || !config.APP_BASE_URL) return;
    const reviewUrl = new URL('/admin/payments', config.APP_BASE_URL);
    reviewUrl.searchParams.set('event', event.slug);
    await mailer.sendRegistrationReviewNotificationEmail({
      eventName: event.name,
      contactName: registration.contactName,
      contactEmail: registration.contactEmail,
      totalCents: registration.totalCents,
      suggestions: registration.suggestions,
      reviewUrl: reviewUrl.toString(),
      ...paymentDetails,
    });
  }

  function renderRegistrationForm(request, reply, event, values, {
    errors = {},
    message = null,
    title = request.t('Register for {event}', { event: event.name }),
    statusCode = 200,
    currentTime = now(),
    editMode = false,
    formAction = '/register',
  } = {}) {
    const prices = event.configSnapshot.registration.prices_cents;
    const closed = !editMode && currentTime >= registrationDeadlineCloseAt(event.registrationDeadlineDate, event.timezone);
    const culturalEditDeadlineLabel = event.culturalEditDeadlineDate
      ? formatRegistrationDeadline(event.culturalEditDeadlineDate, request.locale)
      : null;
    return reply.code(statusCode).view(`${VIEWS}/form.eta`, {
      title,
      event,
      showAccountRecommendation: !editMode && !closed && !request.registrationAccount,
      registrationClosed: closed,
      registrationDeadlineLabel: formatRegistrationDeadline(event.registrationDeadlineDate, request.locale),
      culturalEditDeadlineLabel,
      culturalEditWindowOpen: !event.culturalEditsDisabled
        && (!event.culturalEditDeadlineDate || currentTime < registrationDeadlineCloseAt(event.culturalEditDeadlineDate, event.timezone)),
      culturalEditDisabled: event.culturalEditsDisabled,
      values,
      prices,
      initialTotalCents: calculateFamilyTotal(values.attendees, prices),
      ageBandSummary: summarizeAgeBands(values.attendees, prices),
      errors,
      csrfToken: request.method === 'GET' ? issueCsrfToken(request, reply, config) : request.body?._csrf ?? '',
      message,
      roles: event.configSnapshot.registration.volunteer_roles,
      phoneCountries: PHONE_COUNTRIES,
      formAction,
      editMode,
    });
  }

  function culturalEditState(request, event, currentTime, registration) {
    const deadlineLabel = event.culturalEditDeadlineDate
      ? formatRegistrationDeadline(event.culturalEditDeadlineDate, request.locale)
      : null;
    const editOpen = registration.status !== 'cancelled'
      && !event.culturalEditsDisabled
      && (!event.culturalEditDeadlineDate || currentTime < registrationDeadlineCloseAt(event.culturalEditDeadlineDate, event.timezone));
    const guidance = registration.status === 'cancelled'
      ? request.t('This registration is no longer available.')
      : editOpen
        ? event.culturalEditDeadlineDate
          ? request.t('You can update cultural details until {date}. Other registration details cannot be changed online.', { date: deadlineLabel })
          : request.t('Cultural details can be updated online until the organizer disables edits.')
        : !event.culturalEditsDisabled && event.culturalEditDeadlineDate
          ? request.t('The cultural update deadline has passed. Contact the organizers for changes.')
          : request.t('Cultural updates are currently closed. Contact the organizers if you need to change them.');
    return { culturalEditOpen: editOpen, culturalEditDeadlineLabel: deadlineLabel, culturalEditGuidance: guidance };
  }

  app.get('/register', async (request, reply) => {
    const event = await currentEvent();
    if (!event) return reply.callNotFound();
    const household = request.registrationAccount?.household;
    const mobile = splitPhoneE164(household?.mobileE164);
    const whatsapp = splitPhoneE164(household?.whatsappE164);
    return renderRegistrationForm(request, reply, event, {
      contactName: household?.name ?? '',
      contactEmail: household?.email ?? '',
      mobileCountryCode: mobile.countryCode,
      mobileNumber: mobile.number,
      mobileOtherCountryCode: mobile.otherCountryCode,
      whatsappCountryCode: whatsapp.countryCode,
      whatsappNumber: whatsapp.number,
      whatsappOtherCountryCode: whatsapp.otherCountryCode,
      whatsappSameAsMobile: Boolean(household?.whatsappE164) && household.whatsappE164 === household.mobileE164,
      whatsappConsent: Boolean(household?.whatsappConsentAt),
      attendees: [{ name: household?.name ?? '', ageBand: '11_plus', willingToVolunteer: false, volunteerRoles: [] }],
      performances: [],
    });
  });

  app.post('/register', { onRequest: submissionLimit, bodyLimit: 16 * 1024 }, async (request, reply) => {
    const event = await currentEvent();
    if (!event) return reply.callNotFound();
    const currentTime = now();
    const values = normalizeRegistrationInput(request.body);
    if (currentTime >= registrationDeadlineCloseAt(event.registrationDeadlineDate, event.timezone)) {
      return renderRegistrationForm(request, reply, event, values, { statusCode: 410, currentTime });
    }
    const schema = buildRegistrationSchema(event.configSnapshot.registration);
    const result = validateRegistration(schema, request.body, (key, vars) => request.t(key, vars));
    if (!result.ok) {
      return renderRegistrationForm(request, reply, event, values, {
        errors: result.errors,
        message: request.t('Please fix the highlighted details below.'),
        statusCode: 400,
        currentTime,
      });
    }

    try {
      const created = await createRegistration(db, {
        event,
        data: result.data,
        householdId: request.registrationAccount?.household.id ?? null,
        now: now(),
      });
      let registrationEmailStatus = 'not-sent';
      if (mailer?.sendRegistrationAccessEmail && config.APP_BASE_URL) {
        const link = new URL(`/register/access/${created.accessToken}`, config.APP_BASE_URL).toString();
        const sent = await mailer.sendRegistrationAccessEmail({
          to: created.household.email,
          eventName: event.name,
          name: created.household.name,
          link,
          t: (key, vars) => request.t(key, vars),
        });
        registrationEmailStatus = sent ? 'sent' : 'not-sent';
      }
      await notifyOrganizer(event, created.registration);
      return reply.redirect(`/register/access/${created.accessToken}?email=${registrationEmailStatus}`, 303);
    } catch (error) {
      if (error instanceof RegistrationConflictError || error instanceof RegistrationOwnershipError) {
        return renderRegistrationForm(request, reply, event, values, {
          errors: {},
          title: request.t('Registration needs attention'),
          message: error instanceof RegistrationOwnershipError
            ? request.t('Use the email address linked to your household account.')
            : request.t(error.message),
          statusCode: 409,
          currentTime,
        });
      }
      throw error;
    }
  });

  app.get('/account/registrations', async (request, reply) => {
    if (!request.registrationAccount) {
      return reply.redirect(`/login?message=${encodeURIComponent('Sign in to view your registrations.')}`, 303);
    }
    const registrations = await listHouseholdRegistrations(
      db,
      request.registrationAccount.household.id,
      config.QR_PASS_ENCRYPTION_KEY,
    );
    const currentTime = now();
    const rows = await Promise.all(registrations.map(async (row) => ({
      ...row,
      venue: row.event.configSnapshot.venue ?? null,
      zellePhone: row.event.configSnapshot.registration.zelle_phone,
      googleMapsUrl: row.event.configSnapshot.venue?.address
        ? googleMapsSearchUrl(row.event.configSnapshot.venue.address)
        : null,
      qrCodeDataUrl: row.entryPass ? await QRCode.toDataURL(row.entryPass, { errorCorrectionLevel: 'M', margin: 2, scale: 6 }) : null,
      ...culturalEditState(request, row.event, currentTime, row.registration),
    })));
    const message = request.query.cultural === 'updated'
      ? request.t('Cultural details updated. Other registration details remain unchanged.')
      : request.query.payment === 'sent'
        ? request.t('Additional payment submitted for organizer review.')
        : request.query.updated === '1'
          ? request.t('Registration updated. Review the revised payment balance below.')
          : null;
    return reply.view(`${VIEWS}/account-registrations.eta`, {
      title: request.t('My Registrations'),
      rows,
      message,
      csrfToken: issueCsrfToken(request, reply, config),
    });
  });

  app.post('/account/registrations/:registrationId/payment', { onRequest: submissionLimit, bodyLimit: 16 * 1024 }, async (request, reply) => {
    if (!request.registrationAccount) {
      return reply.redirect(`/login?message=${encodeURIComponent('Sign in to update your payment status.')}`, 303);
    }
    const registrations = await listHouseholdRegistrations(
      db,
      request.registrationAccount.household.id,
      config.QR_PASS_ENCRYPTION_KEY,
    );
    const row = registrations.find(({ registration }) => registration.id === request.params.registrationId);
    if (!row) return reply.callNotFound();
    if (row.balance.amountDueCents <= 0) {
      return reply.code(409).view('core/views/error.eta', {
        title: request.t('No payment is currently due'),
        message: request.t('There is no outstanding balance to report.'),
        requestId: request.id,
      });
    }
    if (request.body?.paymentSent !== 'yes') {
      return reply.code(400).view('core/views/error.eta', {
        title: request.t('Payment not submitted'),
        message: request.t('Please confirm you sent the payment before submitting.'),
        requestId: request.id,
      });
    }
    try {
      const payment = await declarePaymentSent(db, {
        registrationId: row.registration.id,
        payerName: request.body?.payerName,
        zelleReference: request.body?.zelleReference,
        now: now(),
      });
      if (!payment) throw new PaymentDeclarationError('There is no outstanding balance to report.');
      await notifyOrganizer(row.event, row.registration, {
        payerName: payment.payerName,
        paymentReference: payment.zelleReference,
      });
      return reply.redirect('/account/registrations?payment=sent', 303);
    } catch (error) {
      if (!(error instanceof PaymentDeclarationError)) throw error;
      return reply.code(400).view('core/views/error.eta', {
        title: request.t('Payment not submitted'),
        message: request.t(error.message),
        requestId: request.id,
      });
    }
  });

  async function renderAccessStatus(request, reply, token, result, message = null, status = 200, registrationEmailStatus = null) {
    const [event] = await db.select().from(events).where(eq(events.id, result.registration.eventId));
    const qrCodeDataUrl = result.entryPass
      ? await QRCode.toDataURL(result.entryPass, { errorCorrectionLevel: 'M', margin: 2, scale: 6 })
      : null;
    const culturalState = culturalEditState(request, event, now(), result.registration);
    return reply.code(status).view(`${VIEWS}/status.eta`, {
      title: request.t('{event} registration', { event: event.name }),
      requestToken: token,
      event,
      venue: event.configSnapshot.venue ?? null,
      googleMapsUrl: event.configSnapshot.venue?.address
        ? googleMapsSearchUrl(event.configSnapshot.venue.address)
        : null,
      registration: result.registration,
      household: result.household,
      attendees: result.attendees,
      performances: result.performances,
      culturalEditUrl: `/register/access/${token}/culturals`,
      ...culturalState,
      payment: result.payment,
      balance: result.balance,
      qrCodeDataUrl,
      amount: formatAmount(result.registration.totalCents),
      paidAmount: formatAmount(result.balance.confirmedPaymentsCents),
      amountDue: formatAmount(result.balance.amountDueCents),
      refundDue: formatAmount(result.balance.refundDueCents),
      reference: result.registration.id.slice(0, 8).toUpperCase(),
      zellePhone: event.configSnapshot.registration.zelle_phone,
      csrfToken: issueCsrfToken(request, reply, config),
      message: message ? request.t(message) : message,
      messageIsError: status >= 400,
      registrationEmailStatus,
    });
  }

  function registrationEditValues(result) {
    const { registration } = result;
    const mobile = splitPhoneE164(registration.contactMobileE164);
    const whatsapp = splitPhoneE164(registration.contactWhatsappE164);
    return {
      contactName: registration.contactName,
      contactEmail: registration.contactEmail,
      mobileCountryCode: mobile.countryCode,
      mobileNumber: mobile.number,
      mobileOtherCountryCode: mobile.otherCountryCode,
      whatsappCountryCode: whatsapp.countryCode,
      whatsappNumber: whatsapp.number,
      whatsappOtherCountryCode: whatsapp.otherCountryCode,
      whatsappSameAsMobile: Boolean(registration.contactWhatsappE164)
        && registration.contactWhatsappE164 === registration.contactMobileE164,
      whatsappConsent: Boolean(registration.whatsappConsentAt),
      suggestions: registration.suggestions ?? '',
      attendees: result.attendees.map((attendee) => ({
        attendeeId: attendee.id,
        name: attendee.name,
        ageBand: attendee.ageBand,
        willingToVolunteer: attendee.willingToVolunteer,
        volunteerRoles: attendee.volunteerRoles ?? [],
      })),
      performances: result.performances.map((performance) => ({
        title: performance.title,
        participantNames: performance.participantNames,
        participantCount: performance.participantCount,
        durationMinutes: performance.durationMinutes,
        compereIntroduction: performance.compereIntroduction,
      })),
    };
  }

  function renderRegistrationEditForm(request, reply, result, event, {
    formAction,
    statusCode = 200,
    message = null,
    values = registrationEditValues(result),
    errors = {},
  }) {
    return renderRegistrationForm(request, reply, event, values, {
      title: request.t('Edit your registration for {event}', { event: event.name }),
      statusCode,
      currentTime: now(),
      editMode: true,
      formAction,
      message,
      errors,
    });
  }

  app.get('/register/access/:token', async (request, reply) => {
    const result = await findRegistrationByAccessToken(db, request.params.token, now(), config.QR_PASS_ENCRYPTION_KEY);
    if (!result) return reply.code(404).view('core/views/error.eta', { title: 'Registration not found', message: 'This registration link is no longer valid.', requestId: request.id });
    const message = request.query.payment === 'sent'
      ? 'Payment marked as sent. Do not pay again. An organizer will confirm the payment, then your registration status and QR code will be completed.'
      : request.query.later === '1'
        ? 'Your registration is saved and payment is still pending. Pay later using the Zelle instructions below; your QR code will be available after an organizer confirms payment.'
      : request.query.cultural === 'updated'
        ? 'Cultural details updated. Other registration details remain unchanged.'
      : request.query.updated === '1'
        ? 'Registration updated. Review the revised payment balance below.'
        : null;
    const registrationEmailStatus = ['sent', 'not-sent'].includes(request.query.email) ? request.query.email : null;
    return renderAccessStatus(request, reply, request.params.token, result, message, 200, registrationEmailStatus);
  });

  function renderCulturalEdit(request, reply, token, result, event, {
    currentTime = now(),
    message = null,
    statusCode = 200,
    performances = result.performances,
    formAction = `/register/access/${token}/culturals`,
    backUrl = `/register/access/${token}`,
  } = {}) {
    const culturalState = culturalEditState(request, event, currentTime, result.registration);
    return reply.code(statusCode).view(`${VIEWS}/cultural-edit.eta`, {
      title: request.t('Cultural details for {event}', { event: event.name }),
      event,
      performances,
      formAction,
      backUrl,
      ...culturalState,
      message: message ? request.t(message) : null,
      messageIsError: statusCode >= 400,
      csrfToken: issueCsrfToken(request, reply, config),
      maxPerformances: event.configSnapshot.registration.max_performances,
      limits: event.configSnapshot.registration.performance_duration_minutes,
    });
  }

  async function findGuestCulturalEdit(request) {
    const currentTime = now();
    const result = await findRegistrationByAccessToken(db, request.params.token, currentTime, config.QR_PASS_ENCRYPTION_KEY);
    if (!result || result.registration.status === 'cancelled') return null;
    const [event] = await db.select().from(events).where(eq(events.id, result.registration.eventId));
    if (!event?.configSnapshot?.registration) throw new Error(`Event for registration '${result.registration.id}' is missing.`);
    return { result, event, currentTime };
  }

  async function saveCulturalPerformances(request, reply, {
    token,
    result,
    event,
    currentTime,
    formAction = `/register/access/${token}/culturals`,
    backUrl = `/register/access/${token}`,
    successUrl = `/register/access/${token}?cultural=updated`,
  }) {
    if (event.culturalEditsDisabled
      || (event.culturalEditDeadlineDate && currentTime >= registrationDeadlineCloseAt(event.culturalEditDeadlineDate, event.timezone))) {
      return renderCulturalEdit(request, reply, token, result, event, {
        currentTime,
        formAction,
        backUrl,
        statusCode: 410,
      });
    }

    const values = normalizeCulturalPerformanceInput(request.body);
    const validation = buildCulturalPerformanceSchema(event.configSnapshot.registration).safeParse(values);
    if (!validation.success) {
      return renderCulturalEdit(request, reply, token, result, event, {
        currentTime,
        formAction,
        backUrl,
        message: validation.error.issues[0]?.message ?? 'Please fix the highlighted details below.',
        performances: values.performances,
        statusCode: 400,
      });
    }

    try {
      await updateCulturalPerformances(db, {
        registrationId: result.registration.id,
        performances: validation.data.performances,
        now: currentTime,
      });
      return reply.redirect(successUrl, 303);
    } catch (error) {
      if (error instanceof RegistrationEditError) {
        const statusCode = error.message === 'This registration is no longer available.' ? 404 : 409;
        return renderCulturalEdit(request, reply, token, result, event, {
          currentTime,
          formAction,
          backUrl,
          message: error.message,
          performances: values.performances,
          statusCode,
        });
      }
      throw error;
    }
  }

  app.get('/register/access/:token/culturals', async (request, reply) => {
    const context = await findGuestCulturalEdit(request);
    if (!context) {
      return reply.code(404).view('core/views/error.eta', {
        title: request.t('Registration not found'),
        message: request.t('This registration link is no longer valid.'),
        requestId: request.id,
      });
    }
    return renderCulturalEdit(request, reply, request.params.token, context.result, context.event, { currentTime: context.currentTime });
  });

  app.post('/register/access/:token/culturals', { onRequest: submissionLimit, bodyLimit: 16 * 1024 }, async (request, reply) => {
    const context = await findGuestCulturalEdit(request);
    if (!context) {
      return reply.code(404).view('core/views/error.eta', {
        title: request.t('Registration not found'),
        message: request.t('This registration link is no longer valid.'),
        requestId: request.id,
      });
    }
    return saveCulturalPerformances(request, reply, { ...context, token: request.params.token });
  });

  async function findAccountCulturalEdit(request) {
    if (!request.registrationAccount) return null;
    const currentTime = now();
    const [registration] = await db.select().from(registrations).where(and(
      eq(registrations.id, request.params.registrationId),
      eq(registrations.householdId, request.registrationAccount.household.id),
      isNull(registrations.deletedAt),
    ));
    if (!registration || registration.status === 'cancelled') return null;
    const [[event], performances] = await Promise.all([
      db.select().from(events).where(eq(events.id, registration.eventId)),
      db.select().from(registrationPerformances).where(eq(registrationPerformances.registrationId, registration.id)),
    ]);
    if (!event?.configSnapshot?.registration) throw new Error(`Event for registration '${registration.id}' is missing.`);
    return { result: { registration, performances }, event, currentTime };
  }

  app.get('/account/registrations/:registrationId/culturals', async (request, reply) => {
    if (!request.registrationAccount) {
      return reply.redirect(`/login?message=${encodeURIComponent('Sign in to update cultural details.')}`, 303);
    }
    const context = await findAccountCulturalEdit(request);
    if (!context) return reply.callNotFound();
    return renderCulturalEdit(request, reply, '', context.result, context.event, {
      currentTime: context.currentTime,
      formAction: `/account/registrations/${request.params.registrationId}/culturals`,
      backUrl: '/account/registrations',
    });
  });

  app.post('/account/registrations/:registrationId/culturals', { onRequest: submissionLimit, bodyLimit: 16 * 1024 }, async (request, reply) => {
    if (!request.registrationAccount) {
      return reply.redirect(`/login?message=${encodeURIComponent('Sign in to update cultural details.')}`, 303);
    }
    const context = await findAccountCulturalEdit(request);
    if (!context) return reply.callNotFound();
    return saveCulturalPerformances(request, reply, {
      ...context,
      token: '',
      formAction: `/account/registrations/${request.params.registrationId}/culturals`,
      backUrl: '/account/registrations',
      successUrl: '/account/registrations?cultural=updated',
    });
  });

  app.get('/register/edit/:token', async (request, reply) => {
    const result = await findRegistrationByAccessToken(db, request.params.token, now(), config.QR_PASS_ENCRYPTION_KEY);
    if (!result) return reply.code(404).view('core/views/error.eta', { title: 'Registration not found', message: 'This registration link is no longer valid.', requestId: request.id });
    if (result.registration.status === 'cancelled') return reply.callNotFound();
    const [event] = await db.select().from(events).where(eq(events.id, result.registration.eventId));
    if (!event?.configSnapshot?.registration) throw new Error(`Event for registration '${result.registration.id}' is missing.`);
    if (!result.registration.editEnabled) {
      return renderAccessStatus(
        request,
        reply,
        request.params.token,
        result,
        'Registration editing is not enabled for this family. Contact the organizers if you need help.',
      );
    }
    return renderRegistrationEditForm(request, reply, result, event, {
      formAction: `/register/edit/${request.params.token}`,
    });
  });

  app.post('/register/edit/:token', { onRequest: submissionLimit, bodyLimit: 16 * 1024 }, async (request, reply) => {
    const result = await findRegistrationByAccessToken(db, request.params.token, now(), config.QR_PASS_ENCRYPTION_KEY);
    if (!result) return reply.code(404).view('core/views/error.eta', { title: 'Registration not found', message: 'This registration link is no longer valid.', requestId: request.id });
    if (result.registration.status === 'cancelled') return reply.callNotFound();
    const [event] = await db.select().from(events).where(eq(events.id, result.registration.eventId));
    if (!event?.configSnapshot?.registration) throw new Error(`Event for registration '${result.registration.id}' is missing.`);
    if (!result.registration.editEnabled) {
      return renderAccessStatus(
        request,
        reply,
        request.params.token,
        result,
        'Registration editing is not enabled for this family. Contact the organizers if you need help.',
        409,
      );
    }

    const values = normalizeRegistrationInput(request.body);
    const validation = validateRegistration(
      buildRegistrationSchema(event.configSnapshot.registration),
      request.body,
      (key, vars) => request.t(key, vars),
    );
    if (!validation.ok) {
      return renderRegistrationEditForm(request, reply, result, event, {
        formAction: `/register/edit/${request.params.token}`,
        values,
        errors: validation.errors,
        message: request.t('Please fix the highlighted details below.'),
        statusCode: 400,
      });
    }

    try {
      await updateRegistration(db, {
        event,
        registrationId: result.registration.id,
        data: validation.data,
        actor: 'public',
        now: now(),
      });
      return reply.redirect(`/register/access/${request.params.token}?updated=1`, 303);
    } catch (error) {
      if (!(error instanceof RegistrationEditError)) throw error;
      if (error.message === 'This registration link is no longer valid.') {
        return reply.code(404).view('core/views/error.eta', {
          title: request.t('Registration not found'),
          message: request.t('This registration link is no longer valid.'),
          requestId: request.id,
        });
      }
      return renderRegistrationEditForm(request, reply, result, event, {
        formAction: `/register/edit/${request.params.token}`,
        values,
        message: request.t(error.message),
        statusCode: 409,
      });
    }
  });

  async function findAccountRegistrationEdit(request) {
    if (!request.registrationAccount) return null;
    const rows = await listHouseholdRegistrations(
      db,
      request.registrationAccount.household.id,
      config.QR_PASS_ENCRYPTION_KEY,
    );
    const result = rows.find(({ registration }) => registration.id === request.params.registrationId);
    if (!result || result.registration.status === 'cancelled') return null;
    return { result, event: result.event };
  }

  app.get('/account/registrations/:registrationId/edit', async (request, reply) => {
    if (!request.registrationAccount) {
      return reply.redirect(`/login?message=${encodeURIComponent('Sign in to update your registration.')}`, 303);
    }
    const context = await findAccountRegistrationEdit(request);
    if (!context) return reply.callNotFound();
    if (!context.result.registration.editEnabled) {
      return reply.code(409).view('core/views/error.eta', {
        title: request.t('Registration editing is not enabled'),
        message: request.t('Registration editing is not enabled for this family. Contact the organizers if you need help.'),
        requestId: request.id,
      });
    }
    return renderRegistrationEditForm(request, reply, context.result, context.event, {
      formAction: `/account/registrations/${request.params.registrationId}/edit`,
    });
  });

  app.post('/account/registrations/:registrationId/edit', { onRequest: submissionLimit, bodyLimit: 16 * 1024 }, async (request, reply) => {
    if (!request.registrationAccount) {
      return reply.redirect(`/login?message=${encodeURIComponent('Sign in to update your registration.')}`, 303);
    }
    const context = await findAccountRegistrationEdit(request);
    if (!context) return reply.callNotFound();
    const { result, event } = context;
    if (!result.registration.editEnabled) {
      return reply.code(409).view('core/views/error.eta', {
        title: request.t('Registration editing is not enabled'),
        message: request.t('Registration editing is not enabled for this family. Contact the organizers if you need help.'),
        requestId: request.id,
      });
    }
    const values = normalizeRegistrationInput(request.body);
    const validation = validateRegistration(
      buildRegistrationSchema(event.configSnapshot.registration),
      request.body,
      (key, vars) => request.t(key, vars),
    );
    if (!validation.ok) {
      return renderRegistrationEditForm(request, reply, result, event, {
        formAction: `/account/registrations/${request.params.registrationId}/edit`,
        values,
        errors: validation.errors,
        message: request.t('Please fix the highlighted details below.'),
        statusCode: 400,
      });
    }

    try {
      await updateRegistration(db, {
        event,
        registrationId: result.registration.id,
        ownerHouseholdId: request.registrationAccount.household.id,
        actor: request.registrationAccount.household.email,
        data: validation.data,
        now: now(),
      });
      return reply.redirect('/account/registrations?updated=1', 303);
    } catch (error) {
      if (!(error instanceof RegistrationEditError)) throw error;
      if (error.message === 'This registration link is no longer valid.') return reply.callNotFound();
      return renderRegistrationEditForm(request, reply, result, event, {
        formAction: `/account/registrations/${request.params.registrationId}/edit`,
        values,
        message: request.t(error.message),
        statusCode: 409,
      });
    }
  });

  app.post('/register/access/:token/payment', { onRequest: submissionLimit, bodyLimit: 16 * 1024 }, async (request, reply) => {
    const result = await findRegistrationByAccessToken(db, request.params.token, now(), config.QR_PASS_ENCRYPTION_KEY);
    if (!result) return reply.code(404).view('core/views/error.eta', { title: 'Registration not found', message: 'This registration link is no longer valid.', requestId: request.id });
    if (result.balance.amountDueCents === 0) return reply.redirect(`/register/access/${request.params.token}`, 303);
    if (request.body?.paymentSent !== 'yes') {
      return renderAccessStatus(request, reply, request.params.token, result, 'Please confirm you sent the payment before submitting.', 400);
    }
    try {
      const payment = await declarePaymentSent(db, {
        registrationId: result.registration.id,
        payerName: request.body?.payerName,
        zelleReference: request.body?.zelleReference,
        now: now(),
      });
      if (payment?.declaredAt) {
        const [event] = await db.select().from(events).where(eq(events.id, result.registration.eventId));
        if (!event) throw new Error(`Event for registration '${result.registration.id}' is missing.`);
        await notifyOrganizer(event, result.registration, {
          payerName: payment.payerName,
          paymentReference: payment.zelleReference,
        });
      }
      return reply.redirect(`/register/access/${request.params.token}?payment=sent`, 303);
    } catch (error) {
      if (error instanceof PaymentDeclarationError) {
        return renderAccessStatus(request, reply, request.params.token, result, error.message, 400);
      }
      throw error;
    }
  });

  async function renderCheckIn(request, reply, event, {
    result = null,
    message = null,
    statusCode = 200,
    searchQuery = '',
    searchResults = [],
  } = {}) {
    return reply.code(statusCode).view(`${VIEWS}/check-in.eta`, {
      title: request.t('Pongal check-in'),
      event,
      result,
      searchQuery,
      searchResults,
      message: message ? request.t(message) : message,
      messageIsError: statusCode >= 400,
      csrfToken: issueCsrfToken(request, reply, config),
      errorMessages: {
        invalid: request.t('Pass not recognized. Check the QR code or ask an organizer for help.'),
        payment_pending: request.t('Payment is not confirmed. Ask an organizer for help.'),
        wrong_event: request.t('This pass is for a different event.'),
        already_checked_in: request.t('This household was already checked in.'),
        checked_in: request.t('Household checked in. Welcome!'),
      },
    });
  }

  app.get('/check-in', async (request, reply) => {
    if (!request.registrationAccount) return reply.redirect('/login', 303);
    const event = await currentEvent();
    if (!event) return reply.callNotFound();
    const allowed = await hasCheckInPermission(db, event.id, request.registrationAccount.household.id);
    if (!allowed) return renderCheckIn(request, reply, event, { message: "You don't have permission to check in attendees.", statusCode: 403 });
    return renderCheckIn(request, reply, event);
  });

  app.post('/check-in/preview', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    if (!request.registrationAccount) return reply.redirect('/login', 303);
    const event = await currentEvent();
    if (!event) return reply.callNotFound();
    try {
      const result = await previewCheckIn(db, {
        eventId: event.id,
        operatorHouseholdId: request.registrationAccount.household.id,
        token: request.body?.token,
      });
      return renderCheckIn(request, reply, event, { result: { ...result, token: request.body?.token } });
    } catch (error) {
      if (error instanceof CheckInAccessError) return renderCheckIn(request, reply, event, { message: error.message, statusCode: 403 });
      throw error;
    }
  });

  app.post('/check-in/search', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    if (!request.registrationAccount) return reply.redirect('/login', 303);
    const event = await currentEvent();
    if (!event) return reply.callNotFound();
    const searchQuery = String(request.body?.query ?? '').trim();
    try {
      const searchResults = await searchCheckInCandidates(db, {
        eventId: event.id,
        operatorHouseholdId: request.registrationAccount.household.id,
        query: searchQuery,
      });
      return renderCheckIn(request, reply, event, { searchQuery, searchResults });
    } catch (error) {
      if (error instanceof CheckInAccessError) return renderCheckIn(request, reply, event, { message: error.message, statusCode: 403 });
      throw error;
    }
  });

  app.post('/check-in/confirm', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    if (!request.registrationAccount) return reply.redirect('/login', 303);
    const event = await currentEvent();
    if (!event) return reply.callNotFound();
    try {
      const result = await recordCheckIn(db, {
        eventId: event.id,
        operatorHouseholdId: request.registrationAccount.household.id,
        token: request.body?.token,
        now: now(),
      });
      return renderCheckIn(request, reply, event, { result });
    } catch (error) {
      if (error instanceof CheckInAccessError) return renderCheckIn(request, reply, event, { message: error.message, statusCode: 403 });
      throw error;
    }
  });

  app.post('/check-in/confirm-registration', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    if (!request.registrationAccount) return reply.redirect('/login', 303);
    const event = await currentEvent();
    if (!event) return reply.callNotFound();
    const searchQuery = String(request.body?.query ?? '').trim();
    try {
      const result = await recordCheckInByRegistration(db, {
        eventId: event.id,
        operatorHouseholdId: request.registrationAccount.household.id,
        registrationId: request.body?.registrationId,
        now: now(),
      });
      const searchResults = await searchCheckInCandidates(db, {
        eventId: event.id,
        operatorHouseholdId: request.registrationAccount.household.id,
        query: searchQuery,
      });
      return renderCheckIn(request, reply, event, {
        result,
        message: result.status === 'checked_in' ? 'Manual check-in completed.' : null,
        searchQuery,
        searchResults,
      });
    } catch (error) {
      if (error instanceof CheckInAccessError) return renderCheckIn(request, reply, event, { message: error.message, statusCode: 403 });
      throw error;
    }
  });
}