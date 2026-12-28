# Proposal

## Why

Families need an organizer-enabled way to correct their registration after submission, while organizers need reliable totals, refund tracking, and an entry pass that reflects the family's current attendees. Registration and event reports also need direct CSV exports, and the mobile registration form must make submission errors easy to find without requiring WhatsApp details or consent.

## What Changes

- Let organizers enable one successful household edit for an individual active registration. The household can update its registration details through its secure guest link or authenticated account; successful save recalculates the total and consumes the edit permission.
- Track confirmed and supplemental Zelle payments separately from the current amount due. Show the family the revised total, payments received, and remaining balance.
- Create a refund queue when confirmed payments exceed the revised total. Organizers can mark a refund complete; the system records the action and emails the family. If email delivery fails, keep the refund recorded and provide a visible retry path.
- Let organizers cancel an event for refunds. Cancellation closes registration, household editing, and entry passes; every confirmed payment not yet refunded appears as an individual full-refund item. The organizer records the Zelle phone/email and confirmation/reference, and the household receives an appreciation email describing that transfer.
- Keep the existing opaque household QR token stable. The scanner resolves the current active attendee list, excludes removed attendees, and blocks the household pass until its balance is fully paid or the event is cancelled.
- Add protected CSV downloads for cultural performances and volunteer assignments, respecting the selected event and volunteer-role filters and using spreadsheet-safe CSV output.
- Add an accessible registration error summary immediately above Submit and bring it into view when client or server validation fails. Make WhatsApp number and consent choices optional; never treat a number as consent to contact.
- Preserve removed attendee data and record all changes in the existing audit history.

## Capabilities

### New Capabilities

- `registration-payment-adjustments`: Reconcile a registration's current price with confirmed and additional payments, outstanding balances, and organizer-completed refunds.

### Modified Capabilities

- `event-registration`: Allow organizer-enabled post-registration updates, show revised totals and balances, make WhatsApp details/consent optional, and surface validation errors beside the submit action.
- `organizer-operations`: Manage one-time registration edit access and payment adjustments, and export cultural-program and volunteer reports as CSV.
- `entry-pass`: Keep the household token stable while basing pass eligibility on a fully paid balance and current active attendees.
- `event-check-in`: Resolve the attendee list at scan time and deny household check-in while any balance remains due.
- `data-persistence`: Clarify that removed attendee records are retained as soft-deleted data and excluded from active registration views.

## Impact

Changes affect registration and payment schemas/services, organizer routes and views, household registration/status views, QR/check-in behavior, email templates, CSV exports, localization catalogs, database migrations, tests, and the OpenSpec data model and route map. Existing organizer authentication, CSRF protections, secure household access, configured age-band pricing, CSV serializer, and history mechanism will be reused.

## Out of Scope

- Online payment processing or automatic bank/Zelle verification.
- Partial household check-in or separate QR passes for individual attendees.
- Changes to registrations that are cancelled or deleted.
- Changing cultural performances through an organizer-enabled full registration edit when the separate cultural-edit window is closed or disabled. Organizers retain their dedicated cultural-management controls after cutoff.
- Changing survey CSV exports.
