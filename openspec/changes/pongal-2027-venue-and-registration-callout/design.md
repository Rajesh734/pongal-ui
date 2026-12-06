# Design

## Context

See proposal.md and the capability specs for the user-facing contract. Event configuration is validated at startup and stored in `events.config_snapshot`; the Home and registration pages use that snapshot. The registration module currently exposes a guest edit form and update endpoint, as well as read-only account history and payment-status views. Existing signup, login, and locale catalogs can support the new recommendation without an authentication or database redesign.

## Goals / Non-Goals

**Goals:**
- Keep event facts in the event definition and keep the venue consistent across public and registration views.
- Preserve the existing guest and signed-in registration flows while making submitted household details immutable.
- Use the existing localization, account, event-snapshot, and testing patterns.

**Non-Goals:**
- Add account features, database entities, migrations, or organizer-edit tools.
- Add event announcements, online maps APIs, or a separate venue URL setting.

## Decisions

### D1. Store venue facts as a structured event-config object

Add `venue` with `name`, `address`, and `landmark` fields to `pongal-2027.yaml`. Validate each field as a non-empty string. The config schema permits the object to be absent on other events, but requires it for `pongal-2027`. The existing event seed process stores the venue in the `events.config_snapshot` JSONB value and updates its hash.

- **Alternative: add venue columns to `events`.** Rejected because event-specific descriptive configuration already belongs in the JSON snapshot and the UI reads that snapshot.
- **Alternative: make venue required on every event.** Rejected because future or historical event definitions may not have confirmed location details.

### D2. Derive the Google Maps search link from the configured address

Build a Google Maps search URL from the address using standard URL encoding, and render it as a translated, descriptive "Open in Google Maps" link. Escape venue content through the existing template rendering path. Do not accept a separately configured URL.

- **Alternative: store a Maps URL in YAML.** Rejected because the address is the source of truth and a separately editable URL could become stale or point somewhere else.
- **Alternative: use a geocoding or Maps API.** Rejected because a search link requires no credentials, dependency, or runtime network call by the server.

### D3. Reuse existing account and guest entry points

Show the recommendation before the registration form only for signed-out visitors. Link to the existing `/signup` and `/login` pages and provide an in-page guest continuation target. Keep the existing registration submission, guest access, and payment-status mechanisms unchanged apart from the read-only edit behavior in D4.

- **Alternative: require account creation or redirect guests.** Rejected because guest registration is an existing supported path and must remain available.
- **Alternative: add a new registration dashboard.** Rejected because `/account/registrations` already displays the signed-in household's registrations and status.

### D4. Make the existing edit path read-only without breaking old links

Remove edit actions from household-facing status views. Keep `/register/edit/:token` as a compatibility path: GET shows the registration read-only with the organizer-contact notice, while POST returns the same notice without validating or persisting submitted changes. Preserve payment declaration and organizer payment confirmation because they do not edit the submitted household details.

- **Alternative: only hide the edit form in the page.** Rejected because direct POST requests would still permit changes.
- **Alternative: remove the old route entirely.** Rejected because existing guest links would fail without an explanatory path; retaining it read-only gives a clear outcome.

### D5. Add new interface strings to existing locale catalogs

Add English message keys and translations to Tamil, Telugu, Kannada, and Malayalam catalogs. Translate interface labels, recommendation copy, link labels, and the read-only notice; preserve the venue name, address, and landmark exactly as configured.

- **Alternative: translate venue facts per locale.** Rejected because addresses and proper names must remain consistent with directions and organizer records.
- **Alternative: use runtime translation.** Rejected because the project uses static catalogs and needs predictable event and registration wording.

## Data Model

No relational schema changes are required.

| Existing table | Keys and constraints | Effect of this change |
| --- | --- | --- |
| `events` | UUID primary key; unique `slug`; non-null JSONB `config_snapshot` and `config_hash` | The existing snapshot contains the new optional `venue` object for Pongal 2027; startup seeding updates the snapshot and hash. |
| `registrations` | UUID primary key; non-null foreign keys to `events` and `households`; status and total checks | No columns, keys, or constraints change. Household edits are blocked in the application routes. |
| `registration_attendees` | UUID primary key; non-null registration foreign key; age-band and fee checks | No changes; submitted rows are rendered read-only. |
| `registration_performances` | UUID primary key; non-null registration foreign key; participant and duration checks | No changes; submitted rows are rendered read-only. |
| `registration_access_tokens` | UUID primary key; unique token hash; non-null registration foreign key and expiry | Existing guest status links continue to work and resolve to read-only details. |

No migration SQL is generated, so PGlite/PostgreSQL SQL portability is unaffected.

## Risks / Trade-offs

- [Old edit URLs may already be bookmarked] → Keep the route and render a localized read-only notice instead of returning a missing page.
- [A direct POST could bypass removed UI controls] → Reject all writes on the legacy edit route and test that stored registration data does not change.
- [Venue text could be malformed in a Maps URL] → Encode the configured address as a query value and test the resulting link against the exact Somersworth address.
- [A locale catalog could omit a new message] → Add coverage for every new message key across all five configured languages.
- [A code rollback could re-enable registration edits] → Do not roll back the read-only route guard; any rollback must preserve that guard or use a compatible fix release.

## Migration Plan

1. Deploy the application and updated event file; no SQL migration or data backfill is required.
2. On startup, the existing event-seeding process stores the updated Pongal 2027 config snapshot.
3. Verify the Home, guest status, and signed-in registration views; test account links, guest continuation, and read-only behavior for both old GET and POST edit links.
4. If rolling back other UI changes, retain the read-only route guard so submitted registration details cannot become editable again.

## Open Questions

None.
