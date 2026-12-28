# Design

## Context

See proposal.md for motivation and the spec deltas for behavior. The admin plugin already verifies Cloudflare Access and CSRF/origin on mutations. Registration totals are stored on `registrations`; `registration_payments` currently permits one row per registration. The registration service rejects edits to confirmed registrations, the QR pass is an opaque household token, and check-in resolves attendees from the database. `registration_attendees` currently has no soft-delete column. Admin CSV generation uses the shared `toCsv` serializer. Registration validation is shared between browser and server, but currently requires WhatsApp consent when a number is supplied.

## Goals / Non-Goals

**Goals:**
- Preserve confirmed payment history while deriving current due/refund amounts after edits.
- Make an organizer's one-save edit permission atomic, scoped to one registration, and auditable.
- Keep the existing household pass token stable while evaluating current payment eligibility and attendees.
- Reuse current admin access, CSRF, validation, CSV, email, and history infrastructure.

**Non-Goals:**
- Online payment processing, automatic transfer verification, or partial household check-in.
- Changing the household account's login identity when event-specific registration contact details are edited.
- Retrofitting older removed attendee rows that were already physically deleted.

## Decisions

### D1. Store one-time edit permission on each registration

Add a disabled-by-default edit-enabled flag to `registrations`, with the enabling organizer and timestamp for attribution. An organizer mutation enables or re-enables one successful household save. The registration update transaction verifies ownership and permission, applies validated registration changes, and consumes the flag atomically. Invalid submissions leave it enabled. The registration's event-specific contact details may change, but the linked household account identity does not. Cultural performances are updated by this full edit only while the separate cultural-edit window is open; otherwise the existing performances are preserved while other registration changes continue.

- **Alternative: event-wide edit deadline** — rejected because the user requests enabling edits for a particular family only when they ask.
- **Alternative: allow edits until an organizer disables them** — rejected because the user selected a single successful save per enable action.
- **Alternative: let the household choose its own edit permission** — rejected because the permission must be explicitly granted by an organizer.

### D2. Preserve attendee rows and resolve active attendees at read time

Add nullable `registration_attendees.deleted_at`. Registration edits update retained attendee rows, soft-delete removed rows, and insert newly added rows. All active-registration reads, totals, volunteer reports, exports, and check-in queries filter removed attendees. Write the before/after registration snapshot to `change_history` in the same transaction.

- **Alternative: replace the attendee list by deleting and reinserting every row** — rejected because it loses respondent records and breaks auditability.
- **Alternative: embed attendee names in a new QR code** — rejected because the pass must remain opaque and stable; check-in already resolves the attendee list from the registration.

### D3. Treat payment records as an append-only payment ledger

Remove the unique constraint on `registration_payments.registration_id`; each row represents one payment, with its existing pending/confirmed state and confirmation actor/time. Preserve existing rows as the initial payment. Permit at most one pending payment per registration; when an edit changes a pending amount, refresh its expected amount and clear any stale declaration. A supplemental declaration creates a pending row for the current balance, and an organizer confirms it only if that amount still matches the balance.

Compute `net paid = confirmed payment amounts - completed refund amounts`. Compute `amount due = max(current total - net paid, 0)` and `refund due = max(net paid - current total, 0)`. Only confirmed payment amounts affect the balance. Keep `registrations.status` for the initial registration lifecycle; pass eligibility additionally checks that the derived amount due is zero.

- **Alternative: overwrite the original payment amount with the revised total** — rejected because it destroys the amount actually received and prevents calculating refunds.
- **Alternative: add a single paid-total field** — rejected because it cannot audit separate supplemental payments or their organizers.

### D4. Record completed refunds separately and send email after commit

Add `registration_refunds` with registration, amount, Zelle destination, Zelle confirmation/reference, completion actor/time, and notification state. The pending refund queue is derived from current overpayment. For a cancelled event, the effective total is zero, so each household's refund due is its confirmed payments minus completed refunds. Marking a refund complete records the full remaining amount and transfer details transactionally; the organizer cannot submit a partial refund. Send the email after the database commit. If delivery fails or is unavailable, retain the refund, record failed notification state, show the organizer an error, and allow retry without inserting a second refund.

Event cancellation is stored on `events` with actor and timestamp. It is irreversible, closes registration/editing/pass eligibility, and does not mark confirmed payments as void or physically delete registration data.

- **Alternative: mark a refund complete only after email succeeds** — rejected because refund execution occurs outside the application; email delivery must not undo the organizer's record of a completed transfer.
- **Alternative: infer refunds from a registration's changed total** — rejected because it cannot distinguish a refund that was issued from one still owed.

### D5. Keep QR content stable and enforce balance at lookup

Do not change the stored token or encode attendee data. Hide the pass while a balance is due, and check the derived balance again during every scan. A valid scan queries active attendees at that time, so additions/removals are reflected without issuing a replacement QR.

- **Alternative: revoke and issue a new token after every edit** — rejected because the household asked to keep the same QR and it adds needless pass lifecycle changes.
- **Alternative: allow existing paid attendees to check in while another attendee is unpaid** — rejected because household check-in is all-or-nothing in the current product; participant-level admission is out of scope.

### D6. Reuse existing admin reports and validation patterns

Add cultural and volunteer CSV actions to their existing admin pages and map the same selected event/role filters into export queries. Reuse `toCsv` for quoted, UTF-8-BOM, CRLF, formula-safe output. Keep registration error rendering in the existing form: a client/server error summary sits before the submit button and is focused into view; field-level messages remain in place.

Remove the consent-required cross-field rule from both shared Zod validation and browser validation. Store `whatsappConsentAt` only when a number exists and the household explicitly checks consent; relax the database check to allow a number without consent. A provided number without consent is not eligible for WhatsApp contact.

- **Alternative: add a CSV or validation dependency** — rejected because the existing serializer and validation modules already support the required behavior.
- **Alternative: rely only on the page-top error** — rejected because mobile users submitting from the bottom may not see it.

### Data model

- `registrations`: add `edit_enabled BOOLEAN NOT NULL DEFAULT FALSE`; preserve current total and event-specific contact fields.
- `registration_attendees`: add nullable `deleted_at TIMESTAMPTZ`.
- `registration_payments`: allow multiple rows per registration; add a non-unique registration index and a partial unique index for one pending payment per registration. Existing confirmed rows remain unchanged.
- `registration_refunds`: add UUID identity, registration FK, positive `amount_cents`, completion actor/time, notification state, and creation time.
- `registrations.contact_whatsapp_e164` and `whatsapp_consent_at`: permit a valid number with no consent timestamp; no timestamp is stored when the visitor has not opted in.
- `change_history`: record edit-permission changes, registration snapshots, supplemental-payment confirmation, refund completion, and notification retries.

All timestamps remain UTC `timestamptz`; monetary values remain integer cents. Migrations must run on both PGlite and PostgreSQL.

## Risks / Trade-offs

- [A family could submit two edits concurrently] → Consume the edit flag with a conditional update inside the same transaction as registration changes.
- [An amount changes after a payment was reported] → Recompute the balance before organizer confirmation and reject stale amounts without changing payment history.
- [Mail delivery fails after a refund] → Commit the refund first, persist notification failure, and provide an idempotent retry action.
- [Soft-deleted attendees remain in related volunteer-role rows] → Filter all normal reads through active attendee IDs; retain old associations for audit.
- [Removing the payment uniqueness constraint changes assumptions in existing readers] → Update all payment consumers and test both initial and supplemental payments before deployment.

## Migration Plan

1. Generate an additive Drizzle migration for the edit flag, attendee soft-delete column, payment index changes, refund table, and WhatsApp consent constraint.
2. Preserve all existing payment rows; treat the current row as the registration's initial payment. Do not rewrite previously confirmed amounts.
3. Deploy the migration before code that inserts supplemental payments, soft-deletes attendees, or records refunds.
4. Verify an enabled edit, changed balance, supplemental-payment confirmation, stable QR scanning, refund completion/email retry, both CSV exports, and WhatsApp-less form submission in tests and non-production.
5. Roll back application code without removing additive tables/columns if any new payment, refund, or soft-deleted attendee data exists.

## Open Questions

None; edit lifetime, payment confirmation, refund notification failure, and QR eligibility were confirmed with the user.
