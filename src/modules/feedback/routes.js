import { createHash } from 'node:crypto';
import { clientIp, turnstileEnabled, verifyTurnstile } from '../../core/abuse.js';
import { hasValidCsrfToken, isSameOrigin, issueCsrfToken } from '../../core/csrf.js';
import { feedbackSubmissions } from '../../db/schema/index.js';
import { findEventBySlug } from '../survey/repo.js';
import { buildFeedbackSchema, normalizeFeedbackInput, validateFeedback } from '../../shared/feedback-schema.js';

const VIEW = 'modules/feedback/views/form.eta';
const BODY_LIMIT = 16 * 1024;
const SUCCESS_MESSAGE = 'Thank you for sharing your feedback. Your input will help us plan Pongal 2027.';

export async function feedbackRoutes(app, { db, config, fetchImpl = fetch } = {}) {
  const hasTurnstile = turnstileEnabled(config);

  app.addHook('preValidation', async (request, reply) => {
    if (request.method !== 'POST') return;
    if (!isSameOrigin(request, config)) {
      return reply.code(403).type('text/plain; charset=utf-8').send(request.t('We could not verify where this request came from. Please reload the page and try again.'));
    }
    if (!hasValidCsrfToken(request)) {
      return reply.code(403).type('text/plain; charset=utf-8').send(request.t('Your form security check expired. Reload the page and try again.'));
    }
  });

  const submissionLimit = app.rateLimit({
    max: 3,
    timeWindow: 15 * 60 * 1000,
    keyGenerator: clientIp,
    errorResponseBuilder: (request) => ({
      statusCode: 429,
      message: request.t('You have reached the feedback submission limit. Please wait 15 minutes before trying again.'),
    }),
  });

  async function loadEvent(reply) {
    const event = await findEventBySlug(db, 'pongal-2027');
    if (!event?.configSnapshot?.feedback?.enabled) {
      reply.callNotFound();
      return null;
    }
    return event;
  }

  function render(request, reply, event, {
    values = {},
    errors = {},
    message = null,
    success = false,
    statusCode = 200,
  } = {}) {
    const feedback = event.configSnapshot.feedback;
    const formValues = normalizeFeedbackInput(values);
    return reply.code(statusCode).view(VIEW, {
      title: request.t('Feedback & Venue Suggestions'),
      event,
      feedback,
      values: {
        ...formValues,
        name: values.name ?? request.siteAccount?.household?.name ?? '',
        email: values.email ?? request.siteAccount?.household?.email ?? '',
      },
      errors,
      message: message ? request.t(message) : null,
      success,
      csrfToken: issueCsrfToken(request, reply, config),
      turnstileSiteKey: hasTurnstile ? config.TURNSTILE_SITE_KEY : null,
    });
  }

  app.get('/feedback', async (request, reply) => {
    const event = await loadEvent(reply);
    if (!event) return reply;
    return render(request, reply, event);
  });

  app.post('/feedback', { bodyLimit: BODY_LIMIT, onRequest: submissionLimit }, async (request, reply) => {
    const event = await loadEvent(reply);
    if (!event) return reply;
    const feedback = event.configSnapshot.feedback;
    const values = normalizeFeedbackInput(request.body);

    if (request.body?.website_url) {
      request.log.info('feedback honeypot triggered');
      return render(request, reply, event, { success: true, message: SUCCESS_MESSAGE });
    }

    if (hasTurnstile) {
      const result = await verifyTurnstile({
        secret: config.TURNSTILE_SECRET,
        token: request.body?.['cf-turnstile-response'],
        ip: clientIp(request),
        fetchImpl,
      });
      if (result.outcome !== 'ok') {
        let message = 'Please complete the security check and try again.';
        if (result.outcome === 'misconfigured') {
          const reason = result.codes.length ? result.codes.join(', ') : `HTTP ${result.status}`;
          request.log.error(`Turnstile rejected the secret key (${reason}) - check TURNSTILE_SECRET and TURNSTILE_SITE_KEY`);
          message = 'The spam check is not configured correctly. Please contact the organizers.';
        } else if (result.outcome === 'unreachable') {
          request.log.warn({ status: result.status ?? null, error: result.error ?? null }, 'Turnstile verification unreachable');
          message = 'Our spam check is temporarily unavailable. Please try again in a minute.';
        }
        return render(request, reply, event, { values, message, statusCode: 400 });
      }
    }

    const validation = validateFeedback(buildFeedbackSchema(feedback, (key, vars) => request.t(key, vars)), request.body);
    if (!validation.ok) {
      return render(request, reply, event, {
        values,
        errors: validation.errors,
        message: 'Please correct the highlighted fields and try again.',
        statusCode: 400,
      });
    }

    const ip = clientIp(request) ?? 'unknown';
    await db.insert(feedbackSubmissions).values({
      ...validation.data,
      userId: request.siteAccount?.household?.id ?? null,
      clientIpHash: createHash('sha256').update(ip).digest('hex'),
    });
    return render(request, reply, event, { success: true, message: SUCCESS_MESSAGE });
  });

}
