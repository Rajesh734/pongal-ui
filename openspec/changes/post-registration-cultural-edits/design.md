# Design

## Context

See `proposal.md` for motivation and the spec deltas for user-visible behavior. The registration schema currently requires every performance field, and `registration_performances` stores performer names and compere introductions as non-null text. `/register/edit/:token` is intentionally read-only. Guest status and signed-in My Registrations pages already load performance entries. Events store the organizer-managed registration deadline separately from the YAML event snapshot, and admin mutations use Cloudflare Access, CSRF/origin protection, and `change_history`.

## Goals / Non-Goals

**Goals:**
- Keep cultural edits independent from registration, household, attendee, volunteer, and payment data.
- Enforce the edit cutoff on every server request, including requests made with a page left open past the cutoff.
- Preserve access for both guest registrants and the signed-in household that owns the registration.
- Give organizers an audited way to manage the edit window and correct cultural entries.

**Non-Goals:**
- Re-enable the existing full-registration edit route.
- Let public users delete submitted performance records or edit cancelled registrations.
- Add event announcements, email notifications, or payment changes.

## Decisions

### Persist the edit window on the event row

Add nullable `events.cultural_edit_deadline_date DATE` and `events.cultural_edits_disabled BOOLEAN NOT NULL DEFAULT FALSE`. Cultural edits are open by default when no deadline is set. A configured date keeps edits open through that calendar date; they close at midnight at the start of the next date in the event timezone. Organizers can also disable edits immediately with the explicit disable control. Reuse the existing date-to-timezone cutoff logic for both registration and cultural edits.

This follows the existing persisted registration-deadline pattern and survives event reseeding and restarts. A YAML-only setting would be overwritten by configuration reseeding and would not support organizer changes. A separate boolean plus date could produce contradictory states, so a nullable date is the single source of truth.

### Store the two optional strings as nullable values

Change `registration_performances.participant_names` and `compere_introduction` to nullable text. Keep `title`, `participant_count`, and `duration_minutes` required. Update database checks so null is accepted for the optional fields and non-null values still satisfy the current trimmed length limits. Normalize blank optional form values to null in the shared validation path.

Nullable columns represent “not provided” without placeholder strings or ambiguous empty values. The same shared Zod schema remains authoritative for server validation and browser-side behavior.

### Use narrow edit routes and enforce ownership server-side

Keep `/register/edit/:token` read-only. Add dedicated cultural edit pages for guests using `/register/access/:token` and signed-in households from My Registrations. Guest access continues to use the existing hashed, expiring access token; account access checks that the registration belongs to the authenticated household. Both paths accept only performance data, enforce the two-entry limit and existing title/count/duration rules, and re-check the edit deadline on POST.

The handler updates only `registration_performances`; it does not accept or persist contact, attendee, volunteer, total, or payment fields. Pending and confirmed registrations can update cultural entries until the cutoff; cancelled or deleted registrations cannot. This is safer than reopening the existing full-registration edit endpoint, which could reset payment data and totals.

### Combine organizer controls and cultural review in one page

Add an authenticated `/admin/cultural-program` page with an event selector, edit-deadline control, explicit disable toggle, and submitted-performance list. Use separate POST actions for saving/clearing the deadline and updating an individual performance. Register the fixed deadline route before any parameterized performance route. The deadline and explicit disable setting jointly control public edits; organizers can still correct entries after the public cutoff.

This keeps related cultural operations together and avoids adding separate admin pages for the date and entry list. The existing admin route hooks provide authentication and CSRF/origin protection. Each deadline or performance update runs transactionally and records a `change_history` snapshot with the verified organizer email as actor.

### Show field requirements and the edit window in the public UI

Mark every required field in the registration, payment, and cultural edit forms with a visible `*`, and include the exact explanatory text from the spec. Mark performer/group name and compere introduction as optional, without browser `required` attributes. When a deadline exists, show its formatted date and explain that only cultural details can be changed later. When it is unset or expired, do not show an edit action and explain that the window is closed.

Add guest edit links to the secure status page and signed-in edit links to the household's own registration card. Keep non-cultural registration data displayed read-only. Add all new public labels, guidance, and errors to the Tamil, Telugu, Kannada, and Malayalam catalogs; English remains the fallback.

### Data model

- `events`: nullable `cultural_edit_deadline_date DATE` and `cultural_edits_disabled BOOLEAN NOT NULL DEFAULT FALSE`.
- `registration_performances`: nullable `participant_names TEXT` and `compere_introduction TEXT`; existing `id` and `registration_id` keys remain unchanged. No hard-delete field or endpoint is added.
- `change_history`: retain the existing table and write update snapshots for deadline changes and performance changes.

## Risks / Trade-offs

- [A request can arrive just after the cutoff while its form is still open] → Re-check the event-local cutoff in every POST handler and return the closed-window message without writing.
- [Existing database checks reject null optional values] → Generate and review an additive Drizzle migration, then verify it with PGlite and PostgreSQL-compatible SQL.
- [A guest access token may be expired or invalid] → Reuse the existing not-found behavior and never reveal registration details before token lookup succeeds.
- [An organizer could accidentally alter non-cultural data] → Restrict admin forms and update services to performance fields, and test that registration and payment rows remain unchanged.
- [A deployment rollback may encounter new null values] → Roll back application code only after checking whether optional nulls were written; preserve the additive schema and restore required values before any future constraint rollback.

## Migration Plan

1. Add the event deadline column and make the two optional performance columns nullable with conditional length checks; generate the migration with `npm run db:generate`.
2. Deploy and apply the additive migration before deploying code that writes null optional values.
3. Keep the edit window disabled until an organizer saves a deadline on `/admin/cultural-program`.
4. Verify guest and account edits, cutoff enforcement in the event timezone, organizer updates, change-history records, and unchanged non-cultural data in tests and non-production.
5. To roll back application code, first confirm no optional null values exist or restore valid values. Do not remove the new columns while newer application data depends on them.

## Open Questions

None. The admin wording is treated as management of submitted cultural performance entries, not event announcements; see the assumption in `proposal.md`.
