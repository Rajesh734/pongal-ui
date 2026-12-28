import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import { inTransaction, writeHistory } from '../../db/history.js';
import {
  emailVerificationTokens,
  events,
  households,
  registrationAccessTokens,
  registrationAttendees,
  registrationPayments,
  registrationPasses,
  registrationPerformances,
  registrationRefunds,
  registrationVolunteerRoles,
  registrations,
} from '../../db/schema/index.js';
import { normalizeEmail } from '../../db/repos/households.js';
import { registrationDeadlineCloseAt } from '../../shared/registration-deadline.js';
import { createProtectedPass, revealProtectedPass } from './pass-tokens.js';

const ACCESS_TOKEN_TTL_MS = 365 * 24 * 60 * 60 * 1000;

export class RegistrationConflictError extends Error {
  constructor(message = 'An active registration already exists for this household and event.') {
    super(message);
    this.name = 'RegistrationConflictError';
  }
}

export class RegistrationOwnershipError extends Error {
  constructor() {
    super('The signed-in household does not match the registration contact email.');
    this.name = 'RegistrationOwnershipError';
  }
}

export class PaymentDeclarationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentDeclarationError';
  }
}

export class RegistrationRefundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RegistrationRefundError';
  }
}

export class RegistrationEditError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RegistrationEditError';
  }
}

export function cancelEventForRefunds(db, { eventId, adminEmail, now = new Date() }) {
  return inTransaction(db, async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, eventId)).for('update');
    if (!event) throw new RegistrationRefundError('This event is no longer available.');
    if (event.cancelledAt) return event;
    const [cancelled] = await tx.update(events).set({
      cancelledBy: adminEmail,
      cancelledAt: now,
      culturalEditsDisabled: true,
      updatedAt: now,
    }).where(eq(events.id, eventId)).returning();
    await writeHistory(tx, 'event', cancelled.id, 'update', cancelled, adminEmail);
    return cancelled;
  });
}

export function enableRegistrationEdit(db, { eventId, registrationId, adminEmail, now = new Date() }) {
  return inTransaction(db, async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, eventId));
    if (event?.cancelledAt) throw new RegistrationEditError('This event has been cancelled. Registration editing is unavailable.');
    const [existing] = await tx
      .select()
      .from(registrations)
      .where(and(
        eq(registrations.id, registrationId),
        eq(registrations.eventId, eventId),
        isNull(registrations.deletedAt),
        ne(registrations.status, 'cancelled'),
      ));
    if (!existing) throw new RegistrationEditError('Registration is no longer available.');

    const [updated] = await tx
      .update(registrations)
      .set({ editEnabled: true, editEnabledBy: adminEmail, editEnabledAt: now, updatedAt: now })
      .where(and(
        eq(registrations.id, registrationId),
        eq(registrations.eventId, eventId),
        isNull(registrations.deletedAt),
        ne(registrations.status, 'cancelled'),
      ))
      .returning();
    if (!updated) throw new RegistrationEditError('Registration is no longer available.');
    await writeHistory(tx, 'registration', updated.id, 'update', {
      ...updated,
      editPermission: { enabled: true, enabledBy: adminEmail, enabledAt: now },
    }, adminEmail);
    return updated;
  });
}

function makeAccessToken() {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: createHash('sha256').update(token).digest('hex') };
}

async function findOrUpdateHousehold(tx, data, householdId, now) {
  const email = normalizeEmail(data.contactEmail);
  if (householdId) {
    const [household] = await tx.select().from(households).where(and(eq(households.id, householdId), isNull(households.deletedAt)));
    if (!household || normalizeEmail(household.email) !== email) throw new RegistrationOwnershipError();
    const [updated] = await tx
      .update(households)
      .set({
        name: data.contactName,
        mobileE164: data.mobileE164,
        whatsappE164: data.whatsappE164,
        whatsappConsentAt: data.whatsappE164 && data.whatsappConsent ? now : null,
        updatedAt: now,
      })
      .where(eq(households.id, household.id))
      .returning();
    await writeHistory(tx, 'household', updated.id, 'update', updated, 'public');
    return updated;
  }

  const [existing] = await tx.select().from(households).where(eq(households.email, email));
  if (existing?.deletedAt) throw new RegistrationConflictError('This household is unavailable for new registrations. Contact an organizer.');
  if (existing) {
    const [updated] = await tx
      .update(households)
      .set({
        name: data.contactName,
        mobileE164: data.mobileE164,
        whatsappE164: data.whatsappE164,
        whatsappConsentAt: data.whatsappE164 && data.whatsappConsent ? now : null,
        updatedAt: now,
      })
      .where(eq(households.id, existing.id))
      .returning();
    await writeHistory(tx, 'household', updated.id, 'update', updated, 'public');
    return updated;
  }

  const [created] = await tx
    .insert(households)
    .values({
      email,
      name: data.contactName,
      mobileE164: data.mobileE164,
      whatsappE164: data.whatsappE164,
      whatsappConsentAt: data.whatsappE164 && data.whatsappConsent ? now : null,
    })
    .returning();
  await writeHistory(tx, 'household', created.id, 'create', created, 'public');
  return created;
}

export async function createRegistration(db, { event, data, householdId = null, now = new Date() }) {
  if (!event?.configSnapshot?.registration) throw new Error('Registration is not configured for this event.');
  const access = makeAccessToken();
  const expiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_MS);

  return inTransaction(db, async (tx) => {
    const household = await findOrUpdateHousehold(tx, data, householdId, now);
    const [existing] = await tx
      .select()
      .from(registrations)
      .where(and(eq(registrations.eventId, event.id), eq(registrations.householdId, household.id), isNull(registrations.deletedAt)));
    if (existing) throw new RegistrationConflictError();

    const [registration] = await tx
      .insert(registrations)
      .values({
        eventId: event.id,
        householdId: household.id,
        contactName: data.contactName,
        contactEmail: normalizeEmail(data.contactEmail),
        contactMobileE164: data.mobileE164,
        contactWhatsappE164: data.whatsappE164,
        suggestions: data.suggestions,
        whatsappConsentAt: data.whatsappE164 && data.whatsappConsent ? now : null,
        status: 'payment_pending',
        totalCents: data.totalCents,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const attendees = await tx
      .insert(registrationAttendees)
      .values(data.attendees.map((attendee) => ({
        registrationId: registration.id,
        name: attendee.name,
        ageBand: attendee.ageBand,
        feeCents: attendee.feeCents,
        willingToVolunteer: attendee.willingToVolunteer,
        createdAt: now,
      })))
      .returning();

    const roleRows = data.attendees.flatMap((attendee, index) =>
      attendee.volunteerRoles.map((roleCode) => ({ attendeeId: attendees[index].id, roleCode })),
    );
    if (roleRows.length) await tx.insert(registrationVolunteerRoles).values(roleRows);

    const performances = data.performances.length
      ? await tx
          .insert(registrationPerformances)
          .values(data.performances.map((performance) => ({ registrationId: registration.id, ...performance, createdAt: now })))
          .returning()
      : [];

    const [payment] = await tx
      .insert(registrationPayments)
      .values({ registrationId: registration.id, amountCents: data.totalCents, status: 'pending', createdAt: now, updatedAt: now })
      .returning();
    const [accessToken] = await tx
      .insert(registrationAccessTokens)
      .values({ registrationId: registration.id, tokenHash: access.tokenHash, expiresAt, createdAt: now })
      .returning();

    const snapshot = {
      ...registration,
      attendees: attendees.map((attendee, index) => ({ ...attendee, volunteerRoles: data.attendees[index].volunteerRoles })),
      performances,
      payment,
    };
    await writeHistory(tx, 'registration', registration.id, 'create', snapshot, 'public');
    await writeHistory(tx, 'registration_payment', payment.id, 'create', payment, 'public');
    await writeHistory(tx, 'registration_access_token', accessToken.id, 'create', { registrationId: registration.id, expiresAt }, 'system');

    return { registration, household, attendees, performances, payment, accessToken: access.token, expiresAt };
  });
}

export async function findRegistrationByAccessToken(db, rawToken, now = new Date(), qrEncryptionKey) {
  if (typeof rawToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(rawToken)) return null;
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  const [accessToken] = await db
    .select()
    .from(registrationAccessTokens)
    .where(and(
      eq(registrationAccessTokens.tokenHash, tokenHash),
      isNull(registrationAccessTokens.revokedAt),
      gt(registrationAccessTokens.expiresAt, now),
    ));
  if (!accessToken) return null;

  const [registration] = await db
    .select()
    .from(registrations)
    .where(and(eq(registrations.id, accessToken.registrationId), isNull(registrations.deletedAt)));
  if (!registration) return null;
  const [[event], [household], attendees, performances, payments, refunds, volunteerRoles, [pass]] = await Promise.all([
    db.select().from(events).where(eq(events.id, registration.eventId)),
    db.select().from(households).where(eq(households.id, registration.householdId)),
    db.select().from(registrationAttendees).where(and(
      eq(registrationAttendees.registrationId, registration.id),
      isNull(registrationAttendees.deletedAt),
    )),
    db.select().from(registrationPerformances).where(eq(registrationPerformances.registrationId, registration.id)),
    db.select().from(registrationPayments).where(eq(registrationPayments.registrationId, registration.id)).orderBy(asc(registrationPayments.createdAt)),
    db.select().from(registrationRefunds).where(eq(registrationRefunds.registrationId, registration.id)),
    db.select().from(registrationVolunteerRoles)
      .innerJoin(registrationAttendees, eq(registrationAttendees.id, registrationVolunteerRoles.attendeeId))
      .where(and(
        eq(registrationAttendees.registrationId, registration.id),
        isNull(registrationAttendees.deletedAt),
      )),
    db.select().from(registrationPasses).where(eq(registrationPasses.registrationId, registration.id)),
  ]);
  const rolesByAttendee = new Map();
  for (const { registration_volunteer_roles: role } of volunteerRoles) {
    const roles = rolesByAttendee.get(role.attendeeId) ?? [];
    roles.push(role.roleCode);
    rolesByAttendee.set(role.attendeeId, roles);
  }
  const balance = calculateRegistrationBalance(
    registration.totalCents,
    payments,
    refunds,
    Boolean(event?.cancelledAt),
  );
  const payment = selectCurrentPayment(payments);
  return {
    registration,
    household,
    attendees: attendees.map((attendee) => ({ ...attendee, volunteerRoles: rolesByAttendee.get(attendee.id) ?? [] })),
    performances,
    payment,
    payments,
    refunds,
    balance,
    entryPass: !event?.cancelledAt && registration.status === 'confirmed' && balance.amountDueCents === 0 && pass
      ? revealProtectedPass(pass, qrEncryptionKey)
      : null,
  };
}

export async function listHouseholdRegistrations(db, householdId, qrEncryptionKey) {
  const rows = await db
    .select({ registration: registrations, event: events })
    .from(registrations)
    .innerJoin(events, eq(events.id, registrations.eventId))
    .where(and(eq(registrations.householdId, householdId), isNull(registrations.deletedAt)))
    .orderBy(desc(registrations.createdAt));

  return Promise.all(rows.map(async ({ registration, event }) => {
    const [payments, refunds, attendees, performances, volunteerRoles, [pass]] = await Promise.all([
      db.select().from(registrationPayments).where(eq(registrationPayments.registrationId, registration.id)).orderBy(asc(registrationPayments.createdAt)),
      db.select().from(registrationRefunds).where(eq(registrationRefunds.registrationId, registration.id)),
      db.select().from(registrationAttendees).where(and(
        eq(registrationAttendees.registrationId, registration.id),
        isNull(registrationAttendees.deletedAt),
      )),
      db.select().from(registrationPerformances).where(eq(registrationPerformances.registrationId, registration.id)),
      db.select({
        attendeeId: registrationVolunteerRoles.attendeeId,
        roleCode: registrationVolunteerRoles.roleCode,
      })
        .from(registrationVolunteerRoles)
        .innerJoin(registrationAttendees, eq(registrationAttendees.id, registrationVolunteerRoles.attendeeId))
        .where(and(
          eq(registrationAttendees.registrationId, registration.id),
          isNull(registrationAttendees.deletedAt),
        )),
      db.select().from(registrationPasses).where(eq(registrationPasses.registrationId, registration.id)),
    ]);
    const rolesByAttendee = new Map();
    for (const { attendeeId, roleCode } of volunteerRoles) {
      const roles = rolesByAttendee.get(attendeeId) ?? [];
      roles.push(roleCode);
      rolesByAttendee.set(attendeeId, roles);
    }
    const balance = calculateRegistrationBalance(
      registration.totalCents,
      payments,
      refunds,
      Boolean(event.cancelledAt),
    );
    const payment = selectCurrentPayment(payments);
    return {
      registration,
      event,
      payment,
      payments,
      refunds,
      balance,
      attendees: attendees.map((attendee) => ({
        ...attendee,
        volunteerRoles: rolesByAttendee.get(attendee.id) ?? [],
      })),
      performances,
      entryPass: !event.cancelledAt && registration.status === 'confirmed' && balance.amountDueCents === 0 && pass
        ? revealProtectedPass(pass, qrEncryptionKey)
        : null,
    };
  }));
}

function selectCurrentPayment(payments) {
  return payments.find((payment) => payment.status === 'pending') ?? payments.at(-1) ?? null;
}

export function calculateRegistrationBalance(totalCents, payments = [], refunds = [], eventCancelled = false) {
  const confirmedPaymentsCents = payments
    .filter((payment) => payment.status === 'confirmed')
    .reduce((sum, payment) => sum + payment.amountCents, 0);
  const completedRefundsCents = refunds.reduce((sum, refund) => sum + refund.amountCents, 0);
  const netPaidCents = confirmedPaymentsCents - completedRefundsCents;
  return {
    confirmedPaymentsCents,
    completedRefundsCents,
    amountDueCents: eventCancelled ? 0 : Math.max(totalCents - netPaidCents, 0),
    refundDueCents: eventCancelled ? Math.max(netPaidCents, 0) : Math.max(netPaidCents - totalCents, 0),
  };
}

function validateZelleRefund({ zelleDestination, zelleReference }) {
  const destination = typeof zelleDestination === 'string' ? zelleDestination.trim() : '';
  const reference = typeof zelleReference === 'string' ? zelleReference.trim() : '';
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination) && destination.length <= 254;
  const digits = destination.replace(/\D/g, '');
  const phone = /^[+\d().\s-]+$/.test(destination)
    && (digits.length === 10 || (destination.startsWith('+') && digits.length >= 8 && digits.length <= 15));
  if (!email && !phone) {
    throw new RegistrationRefundError('Enter the Zelle email address or phone number used for the refund.');
  }
  if (!reference || reference.length > 150) {
    throw new RegistrationRefundError('Enter a Zelle confirmation or payment reference up to 150 characters.');
  }
  return {
    zelleDestination: email ? destination.toLowerCase() : destination.startsWith('+') ? `+${digits}` : digits,
    zelleReference: reference,
  };
}

export function completeRegistrationRefund(db, {
  eventId,
  registrationId,
  adminEmail,
  zelleDestination,
  zelleReference,
  expectedAmountCents,
  now = new Date(),
}) {
  const refundDetails = validateZelleRefund({ zelleDestination, zelleReference });
  return inTransaction(db, async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, eventId));
    const [registration] = await tx.select().from(registrations).where(and(
      eq(registrations.id, registrationId),
      eq(registrations.eventId, eventId),
      isNull(registrations.deletedAt),
    )).for('update');
    if (!event || !registration) throw new RegistrationRefundError('This registration is no longer available.');
    const [payments, refunds] = await Promise.all([
      tx.select().from(registrationPayments).where(eq(registrationPayments.registrationId, registration.id)),
      tx.select().from(registrationRefunds).where(eq(registrationRefunds.registrationId, registration.id)),
    ]);
    const balance = calculateRegistrationBalance(
      registration.totalCents,
      payments,
      refunds,
      Boolean(event.cancelledAt),
    );
    if (balance.refundDueCents <= 0) throw new RegistrationRefundError('There is no refund currently due for this registration.');
    if (expectedAmountCents != null) {
      const submittedAmountCents = Number(expectedAmountCents);
      if (!Number.isSafeInteger(submittedAmountCents) || submittedAmountCents !== balance.refundDueCents) {
        throw new RegistrationRefundError('The refund amount no longer matches the amount due. Reload the refund queue.');
      }
    }

    const [refund] = await tx.insert(registrationRefunds).values({
      registrationId: registration.id,
      amountCents: balance.refundDueCents,
      ...refundDetails,
      completedBy: adminEmail,
      completedAt: now,
      notificationStatus: 'pending',
      createdAt: now,
    }).returning();
    await writeHistory(tx, 'registration_refund', refund.id, 'create', refund, adminEmail);
    await writeHistory(tx, 'registration', registration.id, 'update', {
      before: { registration, payments, refunds, balance },
      after: {
        registration,
        payments,
        refunds: [...refunds, refund],
        balance: calculateRegistrationBalance(
          registration.totalCents,
          payments,
          [...refunds, refund],
          Boolean(event.cancelledAt),
        ),
      },
    }, adminEmail);
    return { registration, refund, balance };
  });
}

export function updateRefundNotificationStatus(db, {
  eventId,
  refundId,
  adminEmail,
  status,
  now = new Date(),
}) {
  if (!['sent', 'failed'].includes(status)) throw new TypeError('Refund notification status must be sent or failed.');
  return inTransaction(db, async (tx) => {
    const [existing] = await tx.select({ refund: registrationRefunds, registration: registrations })
      .from(registrationRefunds)
      .innerJoin(registrations, eq(registrations.id, registrationRefunds.registrationId))
      .where(and(
        eq(registrationRefunds.id, refundId),
        eq(registrations.eventId, eventId),
      ));
    if (!existing) throw new RegistrationRefundError('Refund record is no longer available.');
    if (existing.refund.notificationStatus === 'sent') return { refund: existing.refund, alreadySent: true };

    const [refund] = await tx.update(registrationRefunds)
      .set({
        notificationStatus: status,
        notificationSentAt: status === 'sent' ? now : null,
      })
      .where(and(
        eq(registrationRefunds.id, refundId),
        ne(registrationRefunds.notificationStatus, 'sent'),
      ))
      .returning();
    if (!refund) throw new RegistrationRefundError('Refund notification status changed. Reload the refund queue.');
    await writeHistory(tx, 'registration_refund', refund.id, 'update', refund, adminEmail);
    return { refund, alreadySent: false };
  });
}

export function updateRegistration(db, {
  event,
  registrationId,
  data,
  ownerHouseholdId = null,
  actor = 'public',
  now = new Date(),
}) {
  return inTransaction(db, async (tx) => {
    const filters = [
      eq(registrations.id, registrationId),
      eq(registrations.eventId, event.id),
      isNull(registrations.deletedAt),
    ];
    if (ownerHouseholdId) filters.push(eq(registrations.householdId, ownerHouseholdId));
    const [existing] = await tx
      .select()
      .from(registrations)
      .where(and(...filters));
    if (!existing) throw new RegistrationEditError('This registration link is no longer valid.');
    if (existing.status === 'cancelled' || event.cancelledAt) throw new RegistrationEditError('This registration is no longer available.');
    if (!existing.editEnabled) {
      throw new RegistrationEditError('Registration editing is not enabled for this family. Contact the organizers if you need help.');
    }

    const oldAttendees = await tx
      .select()
      .from(registrationAttendees)
      .where(and(eq(registrationAttendees.registrationId, existing.id), isNull(registrationAttendees.deletedAt)));
    const oldAttendeeIds = new Set(oldAttendees.map((attendee) => attendee.id));
    const submittedAttendeeIds = data.attendees.map((attendee) => attendee.attendeeId).filter(Boolean);
    if (new Set(submittedAttendeeIds).size !== submittedAttendeeIds.length
      || submittedAttendeeIds.some((attendeeId) => !oldAttendeeIds.has(attendeeId))) {
      throw new RegistrationEditError('One or more attendees are no longer available. Reload the form and try again.');
    }
    const oldRoles = oldAttendeeIds.size
      ? await tx.select().from(registrationVolunteerRoles).where(inArray(registrationVolunteerRoles.attendeeId, [...oldAttendeeIds]))
      : [];
    const oldRolesByAttendee = new Map();
    for (const role of oldRoles) {
      const roles = oldRolesByAttendee.get(role.attendeeId) ?? [];
      roles.push(role.roleCode);
      oldRolesByAttendee.set(role.attendeeId, roles);
    }
    const oldPerformances = await tx
      .select()
      .from(registrationPerformances)
      .where(eq(registrationPerformances.registrationId, existing.id));
    const culturalEditsOpen = !event.culturalEditsDisabled
      && (!event.culturalEditDeadlineDate
        || now < registrationDeadlineCloseAt(event.culturalEditDeadlineDate, event.timezone));

    const [registration] = await tx
      .update(registrations)
      .set({
        contactName: data.contactName,
        contactEmail: normalizeEmail(data.contactEmail),
        contactMobileE164: data.mobileE164,
        contactWhatsappE164: data.whatsappE164,
        suggestions: data.suggestions,
        whatsappConsentAt: data.whatsappE164 && data.whatsappConsent ? now : null,
        totalCents: data.totalCents,
        editEnabled: false,
        updatedAt: now,
      })
      .where(and(
        ...filters,
        eq(registrations.editEnabled, true),
        ne(registrations.status, 'cancelled'),
      ))
      .returning();
    if (!registration) {
      throw new RegistrationEditError('Registration editing is not enabled for this family. Contact the organizers if you need help.');
    }

    const submittedAttendeeIdSet = new Set(submittedAttendeeIds);
    const removedAttendeeIds = oldAttendees.map((attendee) => attendee.id).filter((attendeeId) => !submittedAttendeeIdSet.has(attendeeId));
    if (removedAttendeeIds.length) {
      await tx.update(registrationAttendees)
        .set({ deletedAt: now })
        .where(and(inArray(registrationAttendees.id, removedAttendeeIds), isNull(registrationAttendees.deletedAt)));
    }
    if (culturalEditsOpen) {
      await tx.delete(registrationPerformances).where(eq(registrationPerformances.registrationId, registration.id));
    }

    const attendees = [];
    for (const attendee of data.attendees) {
      const attendeeValues = {
        name: attendee.name,
        ageBand: attendee.ageBand,
        feeCents: attendee.feeCents,
        willingToVolunteer: attendee.willingToVolunteer,
      };
      const [savedAttendee] = attendee.attendeeId
        ? await tx.update(registrationAttendees)
            .set(attendeeValues)
            .where(and(
              eq(registrationAttendees.id, attendee.attendeeId),
              eq(registrationAttendees.registrationId, registration.id),
              isNull(registrationAttendees.deletedAt),
            ))
            .returning()
        : await tx.insert(registrationAttendees)
            .values({ registrationId: registration.id, ...attendeeValues, createdAt: now })
            .returning();
      if (!savedAttendee) throw new RegistrationEditError('One or more attendees are no longer available. Reload the form and try again.');
      if (attendee.attendeeId) {
        await tx.delete(registrationVolunteerRoles).where(eq(registrationVolunteerRoles.attendeeId, savedAttendee.id));
      }
      if (attendee.volunteerRoles.length) {
        await tx.insert(registrationVolunteerRoles).values(attendee.volunteerRoles.map((roleCode) => ({
          attendeeId: savedAttendee.id,
          roleCode,
        })));
      }
      attendees.push({ ...savedAttendee, volunteerRoles: attendee.volunteerRoles });
    }
    const performances = culturalEditsOpen
      ? data.performances.length
        ? await tx
            .insert(registrationPerformances)
            .values(data.performances.map((performance) => ({ registrationId: registration.id, ...performance, createdAt: now })))
            .returning()
        : []
      : oldPerformances;
    const [household] = await tx.select().from(households).where(eq(households.id, existing.householdId));
    const [paymentRows, refunds] = await Promise.all([
      tx.select().from(registrationPayments).where(eq(registrationPayments.registrationId, registration.id)),
      tx.select().from(registrationRefunds).where(eq(registrationRefunds.registrationId, registration.id)),
    ]);
    const balance = calculateRegistrationBalance(registration.totalCents, paymentRows, refunds);
    let pendingPayment = paymentRows.find((payment) => payment.status === 'pending');
    if (pendingPayment && pendingPayment.amountCents !== balance.amountDueCents) {
      const [updatedPendingPayment] = await tx.update(registrationPayments)
        .set({
          amountCents: balance.amountDueCents,
          payerName: null,
          zelleReference: null,
          declaredAt: null,
          updatedAt: now,
        })
        .where(and(
          eq(registrationPayments.id, pendingPayment.id),
          eq(registrationPayments.status, 'pending'),
        ))
        .returning();
      if (!updatedPendingPayment) throw new RegistrationEditError('Payment status changed. Reload the registration and try again.');
      pendingPayment = updatedPendingPayment;
      await writeHistory(tx, 'registration_payment', pendingPayment.id, 'update', pendingPayment, actor);
    } else if (!pendingPayment && registration.status === 'payment_pending') {
      [pendingPayment] = await tx.insert(registrationPayments)
        .values({
          registrationId: registration.id,
          amountCents: balance.amountDueCents,
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      await writeHistory(tx, 'registration_payment', pendingPayment.id, 'create', pendingPayment, actor);
    }
    const paymentsAfter = await tx.select().from(registrationPayments)
      .where(eq(registrationPayments.registrationId, registration.id));
    const afterAttendees = attendees.map((attendee) => attendee);
    const beforeAttendees = oldAttendees.map((attendee) => ({
      ...attendee,
      volunteerRoles: oldRolesByAttendee.get(attendee.id) ?? [],
    }));
    const after = {
      ...registration,
      attendees: afterAttendees,
      performances,
      payments: paymentsAfter,
    };
    await writeHistory(tx, 'registration', registration.id, 'update', {
      ...after,
      before: { registration: existing, attendees: beforeAttendees, performances: oldPerformances, payments: paymentRows },
      after,
    }, actor);
    return {
      registration,
      household,
      attendees,
      performances,
      payment: pendingPayment ?? paymentsAfter.at(-1) ?? null,
      payments: paymentsAfter,
      balance,
    };
  });
}

export function updateCulturalPerformances(db, { registrationId, performances, now = new Date() }) {
  return inTransaction(db, async (tx) => {
    const [registration] = await tx
      .select()
      .from(registrations)
      .where(and(eq(registrations.id, registrationId), isNull(registrations.deletedAt)));
    const [event] = registration
      ? await tx.select().from(events).where(eq(events.id, registration.eventId))
      : [];
    if (!registration || registration.status === 'cancelled' || event?.cancelledAt) {
      throw new RegistrationEditError('This registration is no longer available.');
    }

    const existing = await tx
      .select()
      .from(registrationPerformances)
      .where(eq(registrationPerformances.registrationId, registration.id));
    const existingIds = new Set(existing.map((performance) => performance.id));
    const submittedIds = performances.flatMap((performance) => performance.performanceId ? [performance.performanceId] : []);
    const submittedIdSet = new Set(submittedIds);
    if (submittedIdSet.size !== submittedIds.length
      || submittedIds.some((id) => !existingIds.has(id))
      || [...existingIds].some((id) => !submittedIdSet.has(id))) {
      throw new RegistrationEditError('Submitted cultural entries changed. Reload the page and try again.');
    }

    for (const performance of performances) {
      const { performanceId, ...details } = performance;
      if (performanceId) {
        await tx
          .update(registrationPerformances)
          .set(details)
          .where(and(
            eq(registrationPerformances.id, performanceId),
            eq(registrationPerformances.registrationId, registration.id),
          ));
      } else {
        await tx.insert(registrationPerformances).values({
          registrationId: registration.id,
          ...details,
          createdAt: now,
        });
      }
    }

    const updated = await tx
      .select()
      .from(registrationPerformances)
      .where(eq(registrationPerformances.registrationId, registration.id));
    await writeHistory(tx, 'registration', registration.id, 'update', {
      registrationId: registration.id,
      performances: updated,
    }, 'public');
    return updated;
  });
}

export function declarePaymentSent(db, { registrationId, payerName, zelleReference, now = new Date() }) {
  const cleanPayerName = typeof payerName === 'string' ? payerName.trim() : '';
  const cleanReference = typeof zelleReference === 'string' ? zelleReference.trim() : '';
  if (cleanPayerName.length < 2 || cleanPayerName.length > 150) {
    throw new PaymentDeclarationError('Enter the name shown on the Zelle payment.');
  }
  if (cleanReference.length < 1 || cleanReference.length > 100) {
    throw new PaymentDeclarationError('Enter the Zelle confirmation or payment reference.');
  }

  return inTransaction(db, async (tx) => {
    const [registration] = await tx.select().from(registrations).where(and(
      eq(registrations.id, registrationId),
      isNull(registrations.deletedAt),
      ne(registrations.status, 'cancelled'),
    ));
    if (!registration) return null;
    const [event] = await tx.select().from(events).where(eq(events.id, registration.eventId));
    if (event?.cancelledAt) throw new PaymentDeclarationError('This event has been cancelled. No additional payment is needed.');
    const [payments, refunds] = await Promise.all([
      tx.select().from(registrationPayments)
        .where(eq(registrationPayments.registrationId, registrationId))
        .orderBy(asc(registrationPayments.createdAt)),
      tx.select().from(registrationRefunds).where(eq(registrationRefunds.registrationId, registrationId)),
    ]);
    const balance = calculateRegistrationBalance(registration.totalCents, payments, refunds);
    if (balance.amountDueCents === 0) return null;
    let payment = payments.find((row) => row.status === 'pending');
    if (!payment) {
      if (registration.status !== 'confirmed') return null;
      [payment] = await tx.insert(registrationPayments).values({
        registrationId,
        amountCents: balance.amountDueCents,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      }).returning();
      await writeHistory(tx, 'registration_payment', payment.id, 'create', payment, 'public');
    } else if (payment.amountCents !== balance.amountDueCents) {
      [payment] = await tx.update(registrationPayments)
        .set({
          amountCents: balance.amountDueCents,
          payerName: null,
          zelleReference: null,
          declaredAt: null,
          updatedAt: now,
        })
        .where(and(
          eq(registrationPayments.id, payment.id),
          eq(registrationPayments.status, 'pending'),
        ))
        .returning();
      if (!payment) throw new PaymentDeclarationError('Payment status changed. Reload the registration and try again.');
    }
    const [updated] = await tx
      .update(registrationPayments)
      .set({ payerName: cleanPayerName, zelleReference: cleanReference, declaredAt: now, updatedAt: now })
      .where(and(
        eq(registrationPayments.id, payment.id),
        eq(registrationPayments.status, 'pending'),
      ))
      .returning();
    if (!updated) throw new PaymentDeclarationError('Payment status changed. Reload the registration and try again.');
    await writeHistory(tx, 'registration_payment', updated.id, 'update', updated, 'public');
    return updated;
  });
}

export function confirmRegistrationPayment(db, { eventId, registrationId, adminEmail, qrEncryptionKey, now = new Date() }) {
  return inTransaction(db, async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, eventId));
    const [registration] = await tx.select().from(registrations).where(and(eq(registrations.id, registrationId), eq(registrations.eventId, eventId)));
    if (!registration || registration.deletedAt || !event) throw new RegistrationEditError('This registration is no longer available.');
    if (event.cancelledAt || registration.status === 'cancelled') throw new RegistrationEditError('This event has been cancelled. Payments can no longer be confirmed.');
    const [payments, refunds] = await Promise.all([
      tx.select().from(registrationPayments)
        .where(eq(registrationPayments.registrationId, registrationId))
        .orderBy(asc(registrationPayments.createdAt)),
      tx.select().from(registrationRefunds).where(eq(registrationRefunds.registrationId, registrationId)),
    ]);
    let payment = payments.find((row) => row.status === 'pending');
    if (!payment) {
      const [existingPass] = await tx.select().from(registrationPasses).where(eq(registrationPasses.registrationId, registrationId));
      if (!existingPass) throw new RegistrationEditError('Payment record is missing for this registration.');
      const confirmedPayment = payments.findLast((row) => row.status === 'confirmed');
      if (!confirmedPayment) throw new RegistrationEditError('Payment record is missing for this registration.');
      return {
        registration,
        payment: confirmedPayment,
        pass: existingPass,
        token: revealProtectedPass(existingPass, qrEncryptionKey),
        alreadyConfirmed: true,
      };
    }
    if (registration.status !== 'payment_pending' && registration.status !== 'confirmed') {
      throw new RegistrationEditError('This registration is not awaiting payment.');
    }
    const balance = calculateRegistrationBalance(registration.totalCents, payments, refunds);
    if (payment.amountCents !== balance.amountDueCents) {
      throw new RegistrationEditError(registration.status === 'confirmed'
        ? 'The additional payment amount no longer matches the outstanding balance.'
        : 'Payment amount no longer matches the registration total.');
    }
    if (balance.amountDueCents === 0) throw new RegistrationEditError('No payment is currently due.');

    const [confirmedPayment] = await tx
      .update(registrationPayments)
      .set({ status: 'confirmed', confirmedBy: adminEmail, confirmedAt: now, updatedAt: now })
      .where(and(eq(registrationPayments.id, payment.id), eq(registrationPayments.status, 'pending')))
      .returning();
    if (!confirmedPayment) throw new RegistrationEditError('Payment status changed. Reload the payment queue.');
    const [updatedRegistration] = registration.status === 'payment_pending'
      ? await tx.update(registrations)
          .set({ status: 'confirmed', updatedAt: now })
          .where(and(eq(registrations.id, registration.id), eq(registrations.status, 'payment_pending')))
          .returning()
      : [registration];
    if (!updatedRegistration) throw new RegistrationEditError('Registration status changed. Reload the payment queue.');
    let [pass] = await tx.select().from(registrationPasses).where(eq(registrationPasses.registrationId, registrationId));
    let token;
    if (pass) {
      token = revealProtectedPass(pass, qrEncryptionKey);
    } else {
      const protectedPass = createProtectedPass(qrEncryptionKey);
      [pass] = await tx
        .insert(registrationPasses)
        .values({
          registrationId,
          tokenHash: protectedPass.tokenHash,
          encryptedToken: protectedPass.encryptedToken,
          encryptionIv: protectedPass.encryptionIv,
          authTag: protectedPass.authTag,
          keyVersion: protectedPass.keyVersion,
          issuedAt: now,
        })
        .returning();
      token = protectedPass.token;
      await writeHistory(tx, 'registration_pass', pass.id, 'create', { registrationId, keyVersion: pass.keyVersion, issuedAt: pass.issuedAt }, adminEmail);
    }

    await writeHistory(tx, 'registration', registrationId, 'update', updatedRegistration, adminEmail);
    await writeHistory(tx, 'registration_payment', confirmedPayment.id, 'update', confirmedPayment, adminEmail);
    return { registration: updatedRegistration, payment: confirmedPayment, pass, token, alreadyConfirmed: false };
  });
}