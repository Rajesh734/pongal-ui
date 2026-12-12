import { and, desc, eq } from 'drizzle-orm';
import { ADMIN_ACCESS_DENIED, ADMIN_ACCESS_UNAVAILABLE, ADMIN_DEV_WARNING, ADMIN_DISABLED_WARNING, AdminAccessError, createAdminVerifier } from './auth.js';
import { surveyState } from '../../core/survey-state.js';
import { countActiveResponses, findEventBySlug, listEvents } from '../survey/repo.js';
import { listSurveyExportRows, surveyCsv } from '../survey/export.js';
import { isValidLocalDate, timestampInZone } from '../../core/time.js';
import { hasValidCsrfToken, isSameOrigin, issueCsrfToken } from '../../core/csrf.js';
import { inTransaction, writeHistory } from '../../db/history.js';
import { events as eventTable, feedbackSubmissions } from '../../db/schema/index.js';
import { buildCulturalPerformanceSchema } from '../../shared/registration-schema.js';
import {
  CulturalProgramError,
  CheckInPermissionError,
  grantCheckInPermission,
  listActiveCheckInPermissions,
  listPortalRegistrations,
  registrationCsv,
  revokeCheckInPermission,
  updatePortalCulturalPerformance,
  volunteerRows,
} from './portal-reports.js';
import { confirmRegistrationPayment, RegistrationEditError } from '../registration/service.js';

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
      title: request.t('Registrations'), adminEmail: request.adminEmail, events, event, status, rows,
    });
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
    const rows = event ? await listPortalRegistrations(db, { eventId: event.id, status: 'payment_pending' }) : [];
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
        const rows = await listPortalRegistrations(db, { eventId: event.id, status: 'payment_pending' });
        return reply.code(409).view('modules/admin/views/payments.eta', {
          title: request.t('Payments'), adminEmail: request.adminEmail, events, event, rows,
          message: request.t(error.message), messageIsError: true, csrfToken: issueCsrfToken(request, reply, config),
        });
      }
      throw error;
    }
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