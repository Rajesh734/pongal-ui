# Proposal

## Why

Families currently have to provide all cultural performance details at registration, even when performer names and the compere introduction are not ready. They also cannot update cultural information later without changing other registration data, so organizers need a controlled, auditable cultural-only edit window.

## What Changes

- Mark required inputs in the public registration and payment forms with a visible asterisk and explain the marker.
- Make performer/group name and compere introduction optional during initial registration, while clearly telling families that they can complete or update cultural details later.
- Keep cultural edits open by default when no deadline is configured. A configured date keeps edits open through that date in the event timezone, and organizers can also disable edits immediately with an explicit control.
- Let guests using their secure registration link and signed-in households update only their cultural performance entries while the edit window is open. Keep contact, household, attendee, payment, and other registration data read-only.
- Add organizer tools to review and update cultural performance entries and control the edit deadline. Record updates in change history.
- Localize new public labels, guidance, and status messages in English, Tamil, Telugu, Kannada, and Malayalam.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `event-registration`: identify required fields, allow the two specified cultural fields to be blank initially, and define secure, date-limited cultural-only edits.
- `organizer-operations`: allow organizers to configure the edit deadline and manage submitted cultural performance details.

## Impact

- Event-level cultural deadline and disable settings, plus nullable performer/group and compere-introduction values, require Drizzle migrations.
- Registration validation, guest and account registration views/routes, organizer routes/views/navigation, and their tests will change.
- Existing organizer authentication, CSRF/origin checks, secure guest access links, and change-history records will be reused.
- OpenSpec route-map and data-model documentation will be updated with the new routes and nullable fields.

## Out of Scope

- Editing household contact details, attendees, volunteer preferences, registration totals, or payment details after submission.
- Allowing public edits after the configured cutoff or without a valid guest link/authenticated household.
- Adding a general event-announcement or messaging system.
- Changing the existing registration or payment email content.

## Assumption

“Admin should be able to update cultural updates” means organizers can correct or update submitted performance entries on behalf of a household; it does not mean publishing event announcements.
