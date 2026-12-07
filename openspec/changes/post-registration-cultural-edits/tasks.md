# Tasks

## 1. Data and validation

- [x] 1.1 Add `events.cultural_edit_deadline_date` and make performer/group name and compere introduction nullable with conditional length checks; generate the Drizzle migration and verify existing rows migrate under PGlite, then update `openspec/data-model.md`.
- [x] 1.2 Normalize blank optional cultural values to null in the shared registration schema while retaining title, performer count, duration, and two-performance limits; verify with focused schema tests for blank optional values and invalid required values.

## 2. Public forms and localization

- [x] 2.1 Mark every required registration and payment input with `*`, explain the marker, and add native required constraints to mandatory performance inputs; verify rendered labels and required attributes in registration and status route tests.
- [x] 2.2 Mark performer/group name and compere introduction as optional without redundant optional text on the introduction label; keep cultural edits open by default when no deadline is configured and show the configured edit date when set; verify blank optional values save and guidance covers default-open, disabled, and expired states.
- [x] 2.3 Localize new public labels, guidance, and status messages in English, Tamil, Telugu, Kannada, and Malayalam; verify the registration, guest status, and cultural edit views in each language.
- [x] 2.4 Preserve the cultural add-performance controls, two-entry limit, duration hints, and narrow-screen layout; verify with focused browser tests at mobile width.

## 3. Household cultural editing

- [x] 3.1 Add guest cultural-edit GET/POST handling through the secure registration access token; test token validity, active registration checks, and successful performance-only updates with history records.
- [x] 3.2 Enforce the event-local cutoff and explicit organizer disable on guest edit GET and POST requests; test default-open, disabled, open-through-date, exact cutoff, expired, and invalid-token behavior with no writes after closure.
- [x] 3.3 Add signed-in cultural-edit handling scoped to the authenticated household; test successful updates, cross-household denial, cutoff enforcement, and unchanged contact, attendee, volunteer, total, and payment data.
- [x] 3.4 Add cultural edit forms and open/closed guidance to guest status and My Registrations views; verify that edit actions appear only while enabled and that non-cultural registration details remain read-only.

## 4. Organizer cultural management

- [x] 4.1 Add event-level cultural deadline and immediate-disable controls to `/admin/cultural-program`, including save, clear, invalid-date handling, and history attribution; verify deadline boundaries, default-open behavior, and persistence with admin route tests.
- [x] 4.2 Add the organizer cultural-entry list and editable fields; verify event selection, existing optional values, and empty-event behavior in admin route tests.
- [x] 4.3 Add organizer update actions with validation and history snapshots; test updates after the public cutoff, unchanged registration/payment data, CSRF protection, and rejection of invalid performance details.
- [x] 4.4 Add the cultural program link to organizer navigation and document its routes in `openspec/route-map.md`; verify navigation and denial of non-organizer requests.

## 5. Deployment and verification

- [x] 5.1 Run `npm test`, `npm run test:browser`, and `openspec validate post-registration-cultural-edits --type change --strict`; resolve failures and verify integrated guest, account, and organizer flows.
- [ ] 5.2 Deploy the migration and application to non-production, set and clear the edit deadline as an organizer, then verify guest and account edits before the cutoff, rejection at the cutoff, organizer corrections, and unchanged non-cultural registration data.
