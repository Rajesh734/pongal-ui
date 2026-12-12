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

Configure Pongal 2027 with venue `name` and `note` fields. Require both fields for this event; keep `address` and `landmark` optional so they remain absent until confirmed. The existing event seed process stores the venue in `events.config_snapshot` JSONB and updates its hash.

- **Alternative: add venue columns to `events`.** Rejected because event-specific descriptive configuration already belongs in the JSON snapshot and the UI reads that snapshot.
- **Alternative: make venue required on every event.** Rejected because future or historical event definitions may not have confirmed location details.

### D2. Show map links only after an address is configured

When a confirmed address is configured, build a Google Maps search URL from it using standard URL encoding and render a translated, descriptive link. Until then, omit address, landmark, and map-link UI. Escape venue content through the existing template rendering path.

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

Use English message keys with Tamil, Telugu, Kannada, and Malayalam catalog translations. Translate the undecided venue name and note, Home-page feedback callout, optional feedback field, interface labels, recommendation copy, and read-only notice. Preserve any confirmed address and landmark exactly as configured.

- **Alternative: translate confirmed addresses per locale.** Rejected because addresses must remain consistent with directions and organizer records.
- **Alternative: use runtime translation.** Rejected because the project uses static catalogs and needs predictable event and registration wording.

## Data Model

Add a nullable `suggestions` column to registrations, limited to 2000 characters.

| Existing table | Keys and constraints | Effect of this change |
| --- | --- | --- |
| `events` | UUID primary key; unique `slug`; non-null JSONB `config_snapshot` and `config_hash` | The existing snapshot contains the new optional `venue` object for Pongal 2027; startup seeding updates the snapshot and hash. |
| `registrations` | UUID primary key; non-null foreign keys to `events` and `households`; status and total checks | Adds nullable `suggestions` (up to 2000 characters); household edits remain blocked in the application routes. |
| `registration_attendees` | UUID primary key; non-null registration foreign key; age-band and fee checks | No changes; submitted rows are rendered read-only. |
| `registration_performances` | UUID primary key; non-null registration foreign key; participant and duration checks | No changes; submitted rows are rendered read-only. |
| `registration_access_tokens` | UUID primary key; unique token hash; non-null registration foreign key and expiry | Existing guest status links continue to work and resolve to read-only details. |

Generate and apply a portable migration to add the nullable suggestions column and length constraint on both PGlite and PostgreSQL.

## Risks / Trade-offs

- [Old edit URLs may already be bookmarked] → Keep the route and render a localized read-only notice instead of returning a missing page.
- [A direct POST could bypass removed UI controls] → Reject all writes on the legacy edit route and test that stored registration data does not change.
- [Venue is not yet confirmed] → Keep address, landmark, and map-link fields absent until the registration headcount and attendee feedback inform venue selection.
- [A locale catalog could omit a new message] → Add coverage for every new message key across all five configured languages.
- [A code rollback could re-enable registration edits] → Do not roll back the read-only route guard; any rollback must preserve that guard or use a compatible fix release.

## Migration Plan

1. Deploy the application, updated event file, and generated SQL migration.
2. On startup, the existing event-seeding process stores the updated Pongal 2027 config snapshot.
3. Verify the Home callout and undecided venue, registration suggestions persistence and organizer reporting, account links, guest continuation, and read-only behavior for both old GET and POST edit links.
4. If rolling back other UI changes, retain the read-only route guard so submitted registration details cannot become editable again.

## Open Questions

None.
