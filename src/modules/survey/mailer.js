import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import { createMessages } from '../../shared/survey-messages.js';
import { format } from '../../shared/i18n/translate.js';

const SEND_TIMEOUT_MS = 10_000;
const LIMIT_PER_HOUR = 3;
const HOUR_MS = 60 * 60 * 1000;

export function smtpConfigured(config) {
  return Boolean(config.SMTP_HOST && config.SMTP_USER && config.SMTP_PASS);
}

function createTransport(config) {
  const port = config.SMTP_PORT ?? 587;
  return nodemailer.createTransport({
    host: config.SMTP_HOST,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
    connectionTimeout: SEND_TIMEOUT_MS,
    greetingTimeout: SEND_TIMEOUT_MS,
    socketTimeout: SEND_TIMEOUT_MS,
  });
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function editLinkEmail({ eventName, link, closesText, t = format }) {
  const m = createMessages(t);
  const intro = t('Here is your private link to change your {event} survey answers:', { event: eventName });
  const works = (until) => t('It works until {closes}.', { closes: until });
  const lines = [
    intro,
    link,
    works(closesText),
    m.emailNotYou,
  ];
  const html = [
    `<p>${escapeHtml(t('Here is your private link to change your {event} survey answers:', { event: eventName }))}</p>`,
    `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`,
    `<p>${escapeHtml(works(closesText))}</p>`,
    `<p>${escapeHtml(m.emailNotYou)}</p>`,
  ];
  return { subject: m.emailSubject(eventName), text: lines.join('\n\n'), html: html.join('\n') };
}

export function verificationEmail({ link, t = format }) {
  const intro = t('Use this one-time link to verify your household account:');
  const expiry = t('This link expires in 24 hours. If you did not request this, ignore this email.');
  const text = [intro, link, expiry];
  const html = [
    `<p>${escapeHtml(intro)}</p>`,
    `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`,
    `<p>${escapeHtml(expiry)}</p>`,
  ];
  return { subject: t('Verify your Pongal family account'), text: text.join('\n\n'), html: html.join('\n') };
}

export function registrationAccessEmail({ eventName, name, link, t = format }) {
  const message = brandedEmail({
    t,
    greeting: t('Hello, {name},', { name }),
    paragraphs: [
      t('We received your household registration for {event}.', { event: eventName }),
      t('Use the link below to review your registration and payment instructions.'),
    ],
    highlight: t('Your registration is saved. After the organizers confirm your payment, your entry QR code will be available in your household account.'),
    link,
    linkText: t('View registration and payment instructions'),
    note: t('Keep this link private. If you did not submit this registration, contact the organizers.'),
  });
  return { subject: t('{event} registration received', { event: eventName }), ...message };
}

export function registrationConfirmedEmail({ eventName, name, link, qrPng, t = format }) {
  const message = brandedEmail({
    t,
    greeting: t('Hello, {name},', { name }),
    paragraphs: [
      t('Your payment for {event} has been confirmed. Your household registration is complete.', { event: eventName }),
      t('Your entry QR code is shown below. Please present it at the entrance.'),
    ],
    highlight: t('Your entry QR code is ready.'),
    qrPng,
    link,
    linkText: t('View registration and entry QR code'),
    note: t('Contact the organizers if you need help.'),
  });
  return { subject: t('{event} payment confirmed', { event: eventName }), ...message };
}

export function registrationRefundEmail({
  eventName,
  name,
  amountCents,
  zelleDestination,
  zelleReference,
  link,
  t = format,
}) {
  const amount = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amountCents / 100);
  const paragraphs = [t('Thank you for your support.')];
  if (zelleDestination) {
    paragraphs.push(t('Eastcoast Tamil Community has refunded {amount} for {event} via Zelle to {destination}.', {
      amount,
      event: eventName,
      destination: zelleDestination,
    }));
  } else {
    paragraphs.push(t('The organizers have completed the refund for your {event} registration.', { event: eventName }));
    paragraphs.push(t('Refund amount: {amount}', { amount }));
  }
  if (zelleReference) {
    paragraphs.push(t('Zelle confirmation or payment reference: {reference}', { reference: zelleReference }));
  }
  const message = brandedEmail({
    t,
    greeting: t('Hello, {name},', { name }),
    paragraphs,
    highlight: t('Your {amount} refund for {event} has been processed.', { amount, event: eventName }),
    link,
    linkText: t('View your registration'),
    note: t('We appreciate your support and understanding.'),
  });
  return { subject: t('{event} refund processed', { event: eventName }), ...message };
}

export function registrationReviewNotificationEmail({
  eventName,
  contactName,
  contactEmail,
  totalCents,
  reviewUrl,
  suggestions,
  payerName,
  paymentReference,
}) {
  const paymentSubmitted = Boolean(payerName || paymentReference);
  const subject = paymentSubmitted
    ? `${eventName} payment submitted for review`
    : `${eventName} registration submitted for review`;
  const introduction = paymentSubmitted
    ? `A household has reported a payment for ${eventName}. Review it before confirming payment.`
    : `A new household registration for ${eventName} is awaiting payment.`;
  const amount = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(totalCents / 100);
  const details = [
    ['Primary contact', contactName],
    ['Contact email', contactEmail],
    ['Amount due', amount],
    ...(suggestions ? [['Suggestions / feedback', suggestions]] : []),
    ...(paymentSubmitted ? [['Name on payment', payerName], ['Payment reference', paymentReference]] : []),
    ['Payment status', paymentSubmitted ? 'Reported sent; awaiting organizer confirmation.' : 'Pending.'],
  ];
  const text = [
    introduction,
    ...details.map(([label, value]) => `${label}: ${value}`),
    `Review pending payments: ${reviewUrl}`,
  ].join('\n\n');
  const html = `<!doctype html>
<html><body style="font-family:Arial,Helvetica,sans-serif;color:#3b2a1a">
<p>${escapeHtml(introduction)}</p>
<ul>${details.map(([label, value]) => `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</li>`).join('\n')}</ul>
<p><a href="${escapeHtml(reviewUrl)}">Review pending payments</a></p>
</body></html>`;
  return { subject, text, html };
}

const SIGNATURE = 'Eastcoast Tamil Community';
const VENUE_FOOTER = ['Pongal 2027'];
const LOGO_CID = 'community-logo';
const QR_CID = 'entry-qr-code';
const LOGO_PATH = fileURLToPath(new URL('../../public/img/logo-email.png', import.meta.url));

function brandedEmail({ t, greeting, paragraphs, highlight, qrPng, link, linkText, note }) {
  const closing = t('With warm regards,');
  const footer = [SIGNATURE, ...VENUE_FOOTER].join('\n');
  const text = [greeting, ...paragraphs, highlight, `${linkText}: ${link}`, note, closing, footer].join('\n\n');
  const p = (s) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#3b2a1a">${escapeHtml(s)}</p>`;
  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#fdf3e1;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fdf3e1;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td style="background:#6d1b1b;height:8px;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:28px 32px 8px">
<h1 style="margin:0 0 16px;font-size:24px;color:#6d1b1b">${escapeHtml(greeting)}</h1>
${paragraphs.map(p).join('\n')}
<div style="margin:0 0 20px;padding:14px 16px;background:#fff3b0;border-left:5px solid #e0a100;font-size:16px;line-height:1.5;color:#3b2a1a"><strong>${escapeHtml(highlight)}</strong></div>
${qrPng ? `<p style="margin:0 0 20px;text-align:center"><img src="cid:${QR_CID}" alt="Entry QR code" width="220" height="220" style="width:220px;height:220px;border:1px solid #e5d5b8;border-radius:6px"></p>` : ''}
<p style="margin:0 0 20px"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 24px;background:#6d1b1b;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;font-size:16px">${escapeHtml(linkText)}</a></p>
<p style="margin:0 0 24px;font-size:13px;line-height:1.5;color:#6b5a48">${escapeHtml(note)}</p>
<p style="margin:0 0 8px;font-size:16px;color:#3b2a1a">${escapeHtml(closing)}</p>
</td></tr>
<tr><td style="padding:0 32px 28px"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="padding-right:14px"><img src="cid:${LOGO_CID}" alt="Eastcoast Tamil Community" width="26" height="56" style="display:block;width:26px;height:56px"></td>
<td style="font-size:18px;font-weight:bold;color:#6d1b1b">${escapeHtml(SIGNATURE)}</td>
</tr></table>
<p style="margin:12px 0 0;font-size:13px;line-height:1.5;color:#6b5a48">${VENUE_FOOTER.map(escapeHtml).join('<br>')}</p>
</td></tr>
</table></td></tr></table></body></html>`;
  const attachments = [{ filename: 'logo.png', path: LOGO_PATH, cid: LOGO_CID }];
  if (qrPng) attachments.push({ filename: 'entry-qr-code.png', content: qrPng, contentType: 'image/png', cid: QR_CID });
  return { text, html, attachments };
}

/**
 * Returns null when SMTP is not fully configured. Send methods resolve true when sent, false when skipped
 * (per-recipient limit) or failed. Failures are logged without the address.
 */
export function createMailer(config, { transport, now = () => Date.now(), logger }) {
  if (!smtpConfigured(config)) return null;
  const smtp = transport ?? createTransport(config);
  const sent = new Map();

  async function send(to, message, label, { recipientLimit = true } = {}) {
      const at = now();
      const recent = recipientLimit ? (sent.get(to) ?? []).filter((t) => at - t < HOUR_MS) : [];
      if (recipientLimit && recent.length >= LIMIT_PER_HOUR) {
        logger.info(`${label} email skipped: recipient limit reached`);
        return false;
      }
      let timer;
      try {
        await Promise.race([
          smtp.sendMail({
            from: { name: SIGNATURE, address: config.SMTP_USER },
            to,
            ...message,
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), SEND_TIMEOUT_MS);
          }),
        ]);
      } catch (err) {
        // SMTP error texts often quote the recipient, so log only the codes.
        logger.warn({ code: err.code ?? null, responseCode: err.responseCode ?? null }, `${label} email failed`);
        return false;
      } finally {
        clearTimeout(timer);
      }
      if (recipientLimit) sent.set(to, [...recent, at]);
      return true;
  }

  return {
    sendEditLink: ({ to, eventName, link, closesText, t }) => send(to, editLinkEmail({ eventName, link, closesText, t }), 'Edit-link'),
    sendVerificationEmail: ({ to, link, t }) => send(to, verificationEmail({ link, t }), 'Verification'),
    sendRegistrationAccessEmail: ({ to, eventName, name, link, t }) => send(to, registrationAccessEmail({ eventName, name, link, t }), 'Registration-access'),
    sendRegistrationConfirmedEmail: async ({ to, eventName, name, link, passToken, t }) => {
      const qrPng = passToken ? await QRCode.toBuffer(passToken, { errorCorrectionLevel: 'M', margin: 2, scale: 8 }) : undefined;
      return send(to, registrationConfirmedEmail({ eventName, name, link, qrPng, t }), 'Registration-confirmed');
    },
    sendRefundEmail: ({ to, eventName, name, amountCents, zelleDestination, zelleReference, link, t }) =>
      send(to, registrationRefundEmail({
        eventName,
        name,
        amountCents,
        zelleDestination,
        zelleReference,
        link,
        t,
      }), 'Registration-refund'),
    sendRegistrationReviewNotificationEmail: ({ eventName, contactName, contactEmail, totalCents, reviewUrl, suggestions, payerName, paymentReference }) =>
      send(
        config.REGISTRATION_NOTIFICATION_EMAIL ?? config.SMTP_USER,
        registrationReviewNotificationEmail({ eventName, contactName, contactEmail, totalCents, reviewUrl, suggestions, payerName, paymentReference }),
        'Registration-review',
        { recipientLimit: false },
      ),
  };
}
