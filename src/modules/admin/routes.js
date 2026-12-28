import { and, desc, eq, inArray } from 'drizzle-orm';
import { ADMIN_ACCESS_DENIED, ADMIN_ACCESS_UNAVAILABLE, ADMIN_DEV_WARNING, ADMIN_DISABLED_WARNING, AdminAccessError, createAdminVerifier } from './auth.js';
import { surveyState } from '../../core/survey-state.js';
import { countActiveResponses, findEventBySlug, listEvents } from '../survey/repo.js';
import { listSurveyExportRows, surveyCsv } from '../survey/export.js';
import { isValidLocalDate, timestampInZone } from '../../core/time.js';
import { formatPhone } from '../../core/csv.js';
import { hasValidCsrfToken, isSameOrigin, issueCsrfToken } from '../../core/csrf.js';
import { inTransaction, writeHistory } from '../../db/history.js';
import { events as eventTable, feedbackSubmissions, registrationRefunds, registrations } from '../../db/schema/index.js';
import { buildCulturalPerformanceSchema } from '../../shared/registration-schema.js';
import {
  CulturalProgramError,
  CheckInPermissionError,
  culturalProgramCsv,
  grantCheckInPermission,
  listActiveCheckInPermissions,
  listPortalRegistrations,
  registrationCsv,
  revokeCheckInPermission,
  updatePortalCulturalPerformance,
  volunteerCsv,
  volunteerRows,
} from './portal-reports.js';
import {
  cancelEventForRefunds,
  completeRegistrationRefund,
  confirmRegistrationPayment,
  enableRegistrationEdit,
  RegistrationEditError,
  RegistrationRefundError,
  updateRefundNotificationStatus,
} from '../registration/service.js';

function registrationEvents(events) {
  return events.filter((event) => event.configSnapshot?.registration);
}

function selectEvent(events, slug) {
  return events.find((event) => event.slug === slug) ?? events[0] ?? null;
}

function selectStatus(value) {
  return ['payment_pending', 'confirmed', 'cancelled'].includes(value) ? value : 'all';
}

export async function adminRoutes(app, { config, db, jwks, mailer = null, now = () => new Date() } = {}) {
  const verifyAdmin = createAdminVerifier(config, { jwks });
  if (!verifyAdmin) app.log.warn(ADMIN_DISABLED_WARNING);
  else if (config.ADMIN_DEV_EMAIL && !(config.CF_ACCESS_TEAM_DOMAIN && config.CF_ACCESS_AUD)) app.log.warn(ADMIN_DEV_WARNING);

  app.addHook('onRequest', async (request, reply) => {
    try {
      if (!verifyAdmin) throw new AdminAccessError(403, ADMIN_ACCESS_DENIED);
      await verifyAdmin(request);
    } catch (error) {
      const status = error instanceof AdminAccessError ? error.statusCode : 403;
      request.log.warn({ reason: error?.reason ?? (verifyAdmin ? 'unexpected error' : 'admin disabled: CF_ACCESS_TEAM_DOMAIN or CF_ACCESS_AUD not set') }, 'Admin access denied');
      const message = status === 503 ? ADMIN_ACCESS_UNAVAILABLE : ADMIN_ACCESS_DENIED;
      return reply.code(status).type('text/plain; charset=utf-8').send(message);
    }
  });

  app.addHook('preValidation', async (request, reply) => {
    if (request.method !== 'POST') return;
    if (!isSameOrigin(request, config)) return reply.code(403).type('text/plain; charset=utf-8').send('Request origin is not allowed.');
    if (!hasValidCsrfToken(request)) return reply.code(403).type('text/plain; charset=utf-8').send('Form security check failed.');
  });

  app.get('/', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = await listEvents(db);
    const rows = await Promise.all(events.map(async (event) => ({
      event,
      state: surveyState(event, now()),
      ...(await countActiveResponses(db, event.id)),
    })));
    return reply.view('modules/admin/views/home.eta', { title: request.t('Organizer dashboard'), adminEmail: request.adminEmail, rows });
  });

  async function renderDeadlinePage(request, reply, events, event, {
    message = null,
    messageIsError = false,
    statusCode = 200,
    deadlineValue = event?.registrationDeadlineDate ?? '',
  } = {}) {
    return reply.code(statusCode).view('modules/admin/views/registration-deadline.eta', {
      title: 'Registration deadline',
      adminEmail: request.adminEmail,
      events,
      event,
      deadlineValue,
      message: message ?? (request.query.updated === '1' ? 'Registration deadline updated.' : null),
      messageIsError,
      csrfToken: issueCsrfToken(request, reply, config),
    });
  }

  app.get('/registration-deadline', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send('No registration event is available.');
    return renderDeadlinePage(request, reply, events, event);
  });

  app.post('/registration-deadline', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const submittedEvent = events.find((candidate) => candidate.slug === request.body?.event);
    const event = submittedEvent ?? selectEvent(events, request.body?.event);
    if (!event) return reply.code(404).send('No registration event is available.');
    if (!submittedEvent) {
      return renderDeadlinePage(request, reply, events, event, {
        message: 'Choose a valid registration event.',
        messageIsError: true,
        statusCode: 400,
      });
    }

    const deadline = request.body?.deadline;
    if (!isValidLocalDate(deadline)) {
      return renderDeadlinePage(request, reply, events, event, {
        message: 'Enter a valid registration deadline date.',
        messageIsError: true,
        statusCode: 400,
        deadlineValue: event.registrationDeadlineDate,
      });
    }

    await inTransaction(db, async (tx) => {
      const [updated] = await tx
        .update(eventTable)
        .set({ registrationDeadlineDate: deadline, updatedAt: now() })
        .where(eq(eventTable.id, event.id))
        .returning();
      if (!updated) throw new Error(`Registration event '${event.slug}' disappeared while saving its deadline.`);
      await writeHistory(tx, 'event', updated.id, 'update', updated, request.adminEmail);
    });
    return reply.redirect(`/admin/registration-deadline?event=${encodeURIComponent(event.slug)}&updated=1`, 303);
  });

  async function culturalProgramPage(request, reply, events, event, {
    message = null,
    messageIsError = false,
    statusCode = 200,
    deadlineValue = event?.culturalEditDeadlineDate ?? '',
  } = {}) {
    const registrations = event ? await listPortalRegistrations(db, { eventId: event.id, status: 'all' }) : [];
    const rows = registrations.flatMap((row) => row.performances.map((performance) => ({
      performance,
      registration: row.registration,
      household: row.household,
    })));
    const pageMessage = message ?? (request.query.deadline === 'updated'
      ? 'Cultural edit settings updated.'
      : request.query.deadline === 'cleared'
        ? 'Cultural edit deadline cleared.'
        : request.query.updated === '1'
          ? 'Cultural entry updated.'
          : null);
    return reply.code(statusCode).view('modules/admin/views/cultural-program.eta', {
      title: 'Cultural program',
      adminEmail: request.adminEmail,
      events,
      event,
      rows,
      deadlineValue,
      culturalEditsDisabled: event.culturalEditsDisabled,
      message: pageMessage,
      messageIsError,
      csrfToken: issueCsrfToken(request, reply, config),
    });
  }

  app.get('/cultural-program', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send('No registration event is available.');
    return culturalProgramPage(request, reply, events, event);
  });

  app.get('/cultural-program.csv', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send('No registration event is available.');
    const rows = await listPortalRegistrations(db, { eventId: event.id, status: 'all' });
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('content-disposition', `attachment; filename="${event.slug}-cultural-program.csv"`)
      .send(culturalProgramCsv(event, rows));
  });

  app.post('/cultural-program/deadline', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const submittedEvent = events.find((candidate) => candidate.slug === request.body?.event);
    const event = submittedEvent ?? selectEvent(events, request.body?.event);
    if (!event) return reply.code(404).send('No registration event is available.');
    if (!submittedEvent) {
      return culturalProgramPage(request, reply, events, event, {
        message: 'Choose a valid registration event.',
        messageIsError: true,
        statusCode: 400,
      });
    }

    const deadlineValue = request.body?.clearDeadline === 'yes' ? '' : request.body?.deadline ?? '';
    if (deadlineValue !== '' && !isValidLocalDate(deadlineValue)) {
      return culturalProgramPage(request, reply, events, event, {
        message: 'Enter a valid cultural edit deadline.',
        messageIsError: true,
        statusCode: 400,
        deadlineValue,
      });
    }

    const deadline = deadlineValue || null;
    const culturalEditsDisabled = request.body?.disableCulturalEdits === 'yes';
    await inTransaction(db, async (tx) => {
      const [updated] = await tx
        .update(eventTable)
        .set({ culturalEditDeadlineDate: deadline, culturalEditsDisabled, updatedAt: now() })
        .where(eq(eventTable.id, event.id))
        .returning();
      if (!updated) throw new Error(`Registration event '${event.slug}' disappeared while saving its cultural edit deadline.`);
      await writeHistory(tx, 'event', updated.id, 'update', updated, request.adminEmail);
    });
    const change = deadline ? 'updated' : 'cleared';
    return reply.redirect(`/admin/cultural-program?event=${encodeURIComponent(event.slug)}&deadline=${change}`, 303);
  });

  app.post('/cultural-program/:performanceId', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = events.find((candidate) => candidate.slug === request.query.event);
    if (!event) return reply.code(404).send('No registration event is available.');

    const performanceSchema = buildCulturalPerformanceSchema(event.configSnapshot.registration);
    const validation = performanceSchema.safeParse({
      performances: [{
        performanceId: request.params.performanceId,
        title: request.body?.title,
        participantNames: request.body?.participantNames,
        participantCount: request.body?.participantCount,
        durationMinutes: request.body?.durationMinutes,
        compereIntroduction: request.body?.compereIntroduction,
      }],
    });
    if (!validation.success) {
      return culturalProgramPage(request, reply, events, event, {
        message: validation.error.issues[0]?.message ?? 'Please fix the cultural entry details.',
        messageIsError: true,
        statusCode: 400,
      });
    }

    const [{ performanceId, ...data }] = validation.data.performances;
    try {
      await updatePortalCulturalPerformance(db, {
        eventId: event.id,
        performanceId,
        data,
        adminEmail: request.adminEmail,
      });
    } catch (error) {
      if (error instanceof CulturalProgramError) {
        return culturalProgramPage(request, reply, events, event, {
          message: error.message,
          messageIsError: true,
          statusCode: 404,
        });
      }
      throw error;
    }
    return reply.redirect(`/admin/cultural-program?event=${encodeURIComponent(event.slug)}&updated=1`, 303);
  });

  app.get('/registrations', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    const status = selectStatus(request.query.status);
    const rows = event ? await listPortalRegistrations(db, { eventId: event.id, status }) : [];
    return reply.view('modules/admin/views/registrations.eta', {
      title: request.t('Registrations'),
      adminEmail: request.adminEmail,
      events,
      event,
      status,
      rows,
      formatPhone,
      message: request.query.edit === 'enabled' ? request.t('Registration editing enabled.') : null,
      csrfToken: issueCsrfToken(request, reply, config),
    });
  });

  app.post('/registrations/:registrationId/enable-edit', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send();
    const status = selectStatus(request.query.status);
    try {
      await enableRegistrationEdit(db, {
        eventId: event.id,
        registrationId: request.params.registrationId,
        adminEmail: request.adminEmail,
        now: now(),
      });
      return reply.redirect(`/admin/registrations?event=${encodeURIComponent(event.slug)}&status=${encodeURIComponent(status)}&edit=enabled`, 303);
    } catch (error) {
      if (!(error instanceof RegistrationEditError)) throw error;
      const rows = await listPortalRegistrations(db, { eventId: event.id, status });
      return reply.code(404).view('modules/admin/views/registrations.eta', {
        title: request.t('Registrations'),
        adminEmail: request.adminEmail,
        events,
        event,
        status,
        rows,
        formatPhone,
        message: request.t(error.message),
        messageIsError: true,
        csrfToken: issueCsrfToken(request, reply, config),
      });
    }
  });

  app.get('/registrations.csv', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send('No registration event is available.');
    const status = selectStatus(request.query.status);
    const rows = await listPortalRegistrations(db, { eventId: event.id, status });
    const filename = `${event.slug}-registrations.csv`;
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('content-disposition', `attachment; filename="${filename}"`)
      .send(registrationCsv(event, rows));
  });

  app.get('/feedback', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const rows = await db.select().from(feedbackSubmissions).orderBy(desc(feedbackSubmissions.createdAt));
    return reply.view('modules/admin/views/feedback.eta', {
      title: request.t('Feedback submissions'),
      adminEmail: request.adminEmail,
      rows,
    });
  });

  app.get('/events/:event/responses.csv', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const event = await findEventBySlug(db, request.params.event);
    if (!event?.configSnapshot?.survey) {
      return reply.code(404).view('core/views/error.eta', { title: 'Page not found', message: "Sorry, we couldn't find that page.", requestId: request.id });
    }
    const rows = await listSurveyExportRows(db, event.id);
    const stamp = timestampInZone(now(), event.timezone).replace(' ', '-').replace(':', '');
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('content-disposition', `attachment; filename="${event.slug}-responses-${stamp}.csv"`)
      .send(surveyCsv(event, event.days, rows));
  });

  app.get('/payments', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    const rows = event
      ? (await listPortalRegistrations(db, { eventId: event.id, status: 'all' }))
          .filter((row) => row.payment?.status === 'pending')
      : [];
    const message = request.query.confirmed === '1' ? request.t('Payment confirmed and entry pass issued.') : null;
    return reply.view('modules/admin/views/payments.eta', {
      title: request.t('Payments'), adminEmail: request.adminEmail, events, event, rows, message,
      csrfToken: issueCsrfToken(request, reply, config),
    });
  });

  app.post('/payments/:registrationId/confirm', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send();
    try {
      const confirmed = await confirmRegistrationPayment(db, {
        eventId: event.id,
        registrationId: request.params.registrationId,
        adminEmail: request.adminEmail,
        qrEncryptionKey: config.QR_PASS_ENCRYPTION_KEY,
        now: now(),
      });
      if (!confirmed.alreadyConfirmed && mailer?.sendRegistrationConfirmedEmail && config.APP_BASE_URL) {
        await mailer.sendRegistrationConfirmedEmail({
          to: confirmed.registration.contactEmail,
          eventName: event.name,
          name: confirmed.registration.contactName,
          passToken: confirmed.token,
          link: new URL('/account/registrations', config.APP_BASE_URL).toString(),
          t: (key, vars) => request.t(key, vars),
        });
      }
      return reply.redirect(`/admin/payments?event=${encodeURIComponent(event.slug)}&confirmed=1`, 303);
    } catch (error) {
      if (error instanceof RegistrationEditError) {
        const rows = (await listPortalRegistrations(db, { eventId: event.id, status: 'all' }))
          .filter((row) => row.payment?.status === 'pending');
        return reply.code(409).view('modules/admin/views/payments.eta', {
          title: request.t('Payments'), adminEmail: request.adminEmail, events, event, rows,
          message: request.t(error.message), messageIsError: true, csrfToken: issueCsrfToken(request, reply, config),
        });
      }
      throw error;
    }
  });

  async function renderRefundPage(request, reply, events, event, {
    message = null,
    messageIsError = false,
    statusCode = 200,
    refundValues = {},
  } = {}) {
    const rows = event ? await listPortalRegistrations(db, { eventId: event.id, status: 'all' }) : [];
    const refundsDue = rows.filter((row) => row.balance.refundDueCents > 0);
    const completedRefunds = rows.flatMap((row) => row.refunds
      .map((refund) => ({ ...row, refund })))
      .sort((left, right) => right.refund.completedAt.getTime() - left.refund.completedAt.getTime());
    const queryMessage = request.query.cancelled === '1'
      ? request.t('{event} is cancelled. Fully paid registrations are now listed for refund.', { event: event?.name ?? 'Event' })
      : request.query.refund === 'completed'
        ? request.t('Refund recorded and email sent.')
        : request.query.refund === 'email-failed'
          ? request.t('Refund recorded, but the email could not be sent. Try sending it again.')
          : request.query.email === 'resent'
            ? request.t('Selected refund emails were resent.')
            : request.query.email === 'resent-failed'
              ? request.t('Some selected refund emails could not be sent. Check the statuses below and try again.')
              : request.query.email === 'sent'
                ? request.t('Refund email sent.')
                : request.query.email === 'failed'
                  ? request.t('Refund email could not be sent. Try again.')
                  : null;
    return reply.code(statusCode).view('modules/admin/views/refunds.eta', {
      title: request.t('Refunds'),
      adminEmail: request.adminEmail,
      events,
      event,
      refundsDue,
      completedRefunds,
      refundValues,
      formatPhone,
      message: message ?? queryMessage,
      messageIsError: messageIsError || request.query.refund === 'email-failed'
        || ['failed', 'resent-failed'].includes(request.query.email),
      csrfToken: issueCsrfToken(request, reply, config),
    });
  }

  async function sendRefundNotification(request, event, registration, refund, { resend = false } = {}) {
    let sent = false;
    if (mailer?.sendRefundEmail && config.APP_BASE_URL) {
      try {
        sent = Boolean(await mailer.sendRefundEmail({
          to: registration.contactEmail,
          eventName: event.name,
          name: registration.contactName,
          amountCents: refund.amountCents,
          zelleDestination: refund.zelleDestination,
          zelleReference: refund.zelleReference,
          link: new URL('/account/registrations', config.APP_BASE_URL).toString(),
          t: (key, vars) => request.t(key, vars),
        }));
      } catch (error) {
        request.log.error({ errorName: error?.name ?? 'Error' }, 'Refund email delivery failed');
      }
    }
    await updateRefundNotificationStatus(db, {
      eventId: event.id,
      refundId: refund.id,
      adminEmail: request.adminEmail,
      status: sent ? 'sent' : 'failed',
      resend,
      now: now(),
    });
    return sent;
  }

  app.get('/refunds', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    return renderRefundPage(request, reply, events, event);
  });

  app.post('/refunds/cancel-event', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send();
    if (request.body?.confirmCancellation !== 'yes') {
      return renderRefundPage(request, reply, events, event, {
        message: request.t('Confirm that the event is cancelled before enabling full-payment refunds.'),
        messageIsError: true,
        statusCode: 400,
      });
    }
    await cancelEventForRefunds(db, {
      eventId: event.id,
      adminEmail: request.adminEmail,
      now: now(),
    });
    return reply.redirect(`/admin/refunds?event=${encodeURIComponent(event.slug)}&cancelled=1`, 303);
  });

  app.post('/refunds/:registrationId/complete', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send();
    try {
      const { registration, refund } = await completeRegistrationRefund(db, {
        eventId: event.id,
        registrationId: request.params.registrationId,
        adminEmail: request.adminEmail,
        zelleDestination: request.body?.zelleDestination,
        zelleReference: request.body?.zelleReference,
        expectedAmountCents: request.body?.refundAmountCents,
        now: now(),
      });
      const sent = await sendRefundNotification(request, event, registration, refund);
      return reply.redirect(`/admin/refunds?event=${encodeURIComponent(event.slug)}&refund=${sent ? 'completed' : 'email-failed'}`, 303);
    } catch (error) {
      if (!(error instanceof RegistrationRefundError)) throw error;
      return renderRefundPage(request, reply, events, event, {
        message: request.t(error.message),
        messageIsError: true,
        statusCode: 409,
        refundValues: {
          [request.params.registrationId]: {
            zelleDestination: request.body?.zelleDestination ?? '',
            zelleReference: request.body?.zelleReference ?? '',
          },
        },
      });
    }
  });

  app.post('/refunds/resend-emails', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send();
    const refundIds = [...new Set([request.body?.refundIds].flat().filter(Boolean))];
    const validRefundIds = refundIds.every((refundId) => typeof refundId === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(refundId));
    if (!refundIds.length || !validRefundIds) {
      return renderRefundPage(request, reply, events, event, {
        message: request.t('Select at least one completed refund to resend its email.'),
        messageIsError: true,
        statusCode: 400,
      });
    }
    const selectedRows = await db.select({ refund: registrationRefunds, registration: registrations })
      .from(registrationRefunds)
      .innerJoin(registrations, eq(registrations.id, registrationRefunds.registrationId))
      .where(and(
        eq(registrations.eventId, event.id),
        inArray(registrationRefunds.id, refundIds),
      ));
    if (selectedRows.length !== refundIds.length) {
      return renderRefundPage(request, reply, events, event, {
        message: request.t('One or more selected refunds are no longer available. Reload the refund report.'),
        messageIsError: true,
        statusCode: 409,
      });
    }
    let allSent = true;
    for (const row of selectedRows) {
      const sent = await sendRefundNotification(request, event, row.registration, row.refund, { resend: true });
      allSent = sent && allSent;
    }
    return reply.redirect(`/admin/refunds?event=${encodeURIComponent(event.slug)}&email=${allSent ? 'resent' : 'resent-failed'}`, 303);
  });

  app.post('/refunds/:refundId/retry-email', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send();
    const [row] = await db.select({ refund: registrationRefunds, registration: registrations })
      .from(registrationRefunds)
      .innerJoin(registrations, eq(registrations.id, registrationRefunds.registrationId))
      .where(and(
        eq(registrationRefunds.id, request.params.refundId),
        eq(registrations.eventId, event.id),
      ));
    if (!row) return reply.callNotFound();
    if (row.refund.notificationStatus === 'sent') {
      return reply.redirect(`/admin/refunds?event=${encodeURIComponent(event.slug)}&email=sent`, 303);
    }
    const sent = await sendRefundNotification(request, event, row.registration, row.refund);
    return reply.redirect(`/admin/refunds?event=${encodeURIComponent(event.slug)}&email=${sent ? 'sent' : 'failed'}`, 303);
  });

  async function volunteersPage(request, reply, { eventSlug, role }, message = null, statusCode = 200) {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, eventSlug);
    const roleOptions = event?.configSnapshot.registration.volunteer_roles ?? [];
    const roleFilter = roleOptions.some((option) => option.code === role) ? role : 'all';
    const registrations = event ? await listPortalRegistrations(db, { eventId: event.id, status: 'all' }) : [];
    const granted = event ? await listActiveCheckInPermissions(db, event.id) : [];
    const roleLabels = Object.fromEntries(roleOptions.map((option) => [option.code, request.t(option.label)]));
    return reply.code(statusCode).view('modules/admin/views/volunteers.eta', {
      title: request.t('Volunteers'), adminEmail: request.adminEmail, events, event, roleOptions, roleFilter,
      rows: volunteerRows(registrations, roleLabels, roleFilter),
      grantedEmails: new Set(granted.map((row) => row.household.email)),
      message, messageIsError: statusCode >= 400,
      csrfToken: issueCsrfToken(request, reply, config),
    });
  }

  app.get('/volunteers', async (request, reply) => {
    const message = request.query.granted === '1' ? request.t('Check-in access granted.') : null;
    return volunteersPage(request, reply, { eventSlug: request.query.event, role: request.query.role }, message);
  });

  app.get('/volunteers.csv', async (request, reply) => {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send('No registration event is available.');
    const roleOptions = event.configSnapshot.registration.volunteer_roles;
    const roleFilter = roleOptions.some((option) => option.code === request.query.role)
      ? request.query.role
      : 'all';
    const registrations = await listPortalRegistrations(db, { eventId: event.id, status: 'all' });
    const roleLabels = Object.fromEntries(roleOptions.map((option) => [option.code, option.label]));
    const rows = volunteerRows(registrations, roleLabels, roleFilter);
    const rolePart = roleFilter === 'all' ? 'all' : roleFilter;
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('content-disposition', `attachment; filename="${event.slug}-volunteers-${rolePart}.csv"`)
      .send(volunteerCsv(event, rows));
  });

  async function checkInAccessPage(request, reply, eventSlug, message = null, statusCode = 200) {
    if (!db) return reply.code(404).send();
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, eventSlug);
    const rows = event ? await listActiveCheckInPermissions(db, event.id) : [];
    return reply.code(statusCode).view('modules/admin/views/check-in-access.eta', {
      title: request.t('Check-in Access'), adminEmail: request.adminEmail, events, event, rows, message,
      messageIsError: statusCode >= 400,
      csrfToken: issueCsrfToken(request, reply, config),
    });
  }

  app.get('/check-in-access', async (request, reply) => {
    const message = request.query.granted === '1'
      ? request.t('Check-in access granted.')
      : request.query.revoked === '1'
        ? request.t('Check-in access revoked.')
        : null;
    return checkInAccessPage(request, reply, request.query.event, message);
  });

  app.post('/check-in-access/grant', async (request, reply) => {
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send();
    const fromVolunteers = request.query.from === 'volunteers';
    const volunteerTarget = { eventSlug: event.slug, role: request.query.role };
    try {
      await grantCheckInPermission(db, { eventId: event.id, email: request.body?.email, adminEmail: request.adminEmail, now: now() });
      if (fromVolunteers) {
        const role = request.query.role && request.query.role !== 'all' ? `&role=${encodeURIComponent(request.query.role)}` : '';
        return reply.redirect(`/admin/volunteers?event=${encodeURIComponent(event.slug)}${role}&granted=1`, 303);
      }
      return reply.redirect(`/admin/check-in-access?event=${encodeURIComponent(event.slug)}&granted=1`, 303);
    } catch (error) {
      if (error instanceof CheckInPermissionError) {
        return fromVolunteers
          ? volunteersPage(request, reply, volunteerTarget, request.t(error.message), 400)
          : checkInAccessPage(request, reply, event.slug, request.t(error.message), 400);
      }
      throw error;
    }
  });

  app.post('/check-in-access/:permissionId/revoke', async (request, reply) => {
    const events = registrationEvents(await listEvents(db));
    const event = selectEvent(events, request.query.event);
    if (!event) return reply.code(404).send();
    await revokeCheckInPermission(db, {
      eventId: event.id,
      permissionId: request.params.permissionId,
      adminEmail: request.adminEmail,
      now: now(),
    });
    return reply.redirect(`/admin/check-in-access?event=${encodeURIComponent(event.slug)}&revoked=1`, 303);
  });

  app.all('/*', async (_request, reply) => reply.code(404).send());
}