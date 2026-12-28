# Tasks

## 1. Database and history

- [x] 1.1 Add the registration edit-enabled flag, attendee `deleted_at` column, and optional WhatsApp-consent constraint; generate the Drizzle migration and verify existing rows migrate under PGlite.
- [x] 1.2 Allow multiple payment rows per registration, retain existing payment rows, add the refund table and indexes, and verify initial payments remain readable after migration.
- [x] 1.3 Update `openspec/data-model.md` with edit permission, attendee soft deletion, payment ledger, refunds, and WhatsApp consent constraints; verify the documented model matches the schema.

## 2. Organizer-enabled registration edits

- [x] 2.1 Add the organizer control to enable or re-enable one successful edit per active registration; test CSRF, organizer attribution, cancelled/deleted registrations, and the enabled/consumed states.
- [x] 2.2 Implement secure guest-link and signed-in owner edit flows for all non-payment registration fields; test valid ownership, invalid/expired links, cross-household denial, and disabled edit mode.
- [x] 2.3 Update registration edits transactionally: recalculate configured fees, preserve confirmed payment rows, refresh stale pending amounts, soft-delete removed attendees, and write before/after history; test invalid retries and concurrent use of the one-save permission.
- [x] 2.4 Document organizer edit and household edit routes in `openspec/route-map.md`; verify every added route is listed with its access requirement.

## 3. Payment balances, supplemental payments, and refunds

- [x] 3.1 Add balance calculation from confirmed payments, current total, and completed refunds; test increased/decreased totals, completed-refund subtraction, and zero-balance boundaries.
- [x] 3.2 Show households the revised total, amount paid, due/refund summary, and supplemental Zelle reporting action; test pending and confirmed payment displays for guest and account views.
- [x] 3.3 Add supplemental-payment submission and organizer confirmation with stale-amount protection; test pending-to-confirmed history, unchanged payment totals on stale confirmation, confirmation email, and reuse of the same pass.
- [x] 3.4 Add the organizer refund queue and completion action; test calculated refund amounts, organizer/time history, and that repeated submissions cannot record the same refund twice.
- [x] 3.5 Add refund email delivery state and retry behavior; test successful delivery, SMTP failure retaining the completed refund, and retry without a duplicate refund record.
- [x] 3.6 Add the refund email and payment-adjustment messages to English, Tamil, Telugu, Kannada, and Malayalam catalogs; test rendered emails and public messages in each language.

## 4. QR eligibility and active attendee reads

- [x] 4.1 Filter soft-deleted attendees from totals, volunteer reports, registration views, CSV inputs, and check-in; test removed attendees are excluded while their history remains.
- [x] 4.2 Enforce the current balance during pass display and scan, and show the current attendee list without rotating the opaque token; test added/removed attendees, unpaid balance denial, restored eligibility after confirmation, and cancelled registrations.

## 5. Cultural and volunteer CSV exports

- [x] 5.1 Add the event-filtered cultural-program CSV link and download; test columns, one row per performance, empty events, formula protection, UTF-8 BOM, CRLF, and organizer-only access.
- [x] 5.2 Add the event/role-filtered volunteer CSV link and download; test parity with visible rows, empty filters, formula protection, UTF-8 BOM, CRLF, and organizer-only access.
- [x] 5.3 Document the cultural-program and volunteer export routes in `openspec/route-map.md`; verify the route map matches the filters and authentication behavior.

## 6. Registration validation and WhatsApp options

- [x] 6.1 Make WhatsApp number and consent optional in shared/browser validation and persist consent only when explicitly given; test missing consent, same-as-mobile, invalid numbers, and no inferred consent.
- [x] 6.2 Add and focus an accessible registration error summary immediately above Submit for client and server validation failures; test field links/messages and a 360 px browser flow.

## 7. Integrated verification and deployment

- [x] 7.1 Run focused registration, admin, payment, CSV, and check-in tests plus `openspec validate admin-registration-management --type change --strict`; resolve failures and verify all scenarios are covered.
- [x] 7.2 Run `npm test` and `npm run test:browser`; verify the integrated guest, account, organizer, payment-adjustment, refund, CSV, and QR flows.
- [ ] 7.3 Deploy the migration and application to non-production; verify one-time editing, additional payment confirmation, refund email retry, both CSV downloads, optional WhatsApp consent, and the updated QR attendee list before production rollout.

## 8. Event cancellation refunds

- [x] 8.1 Add event cancellation attribution, close public registration and pass/edit eligibility, and calculate confirmed payments minus completed refunds as the full refund due for each paid household.
- [x] 8.2 Extend refund records with a Zelle phone/email destination and confirmation/payment reference while preserving legacy rows; add the additive migration and migration-safety tests.
- [x] 8.3 Add a guarded irreversible cancellation action and individual refund forms to the organizer refund page; validate the Zelle destination and require the full calculated refund.
- [x] 8.4 Send a localized appreciation email containing the amount, event, Zelle destination, and confirmation/reference; verify retry behavior and cancellation-safe QR/public flows.
- [x] 8.5 Show a completed-refund audit report with household, amount, Zelle transfer details, actor/time, and Sent/Failed/Pending status; add checkboxes to resend selected notifications without duplicating refund records.
