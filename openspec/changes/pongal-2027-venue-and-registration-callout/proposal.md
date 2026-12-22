# Proposal

## Why

Families need a venue selected for their headcount and feedback, clear notice that last year's location is not locked in, and time to register before the December 20 deadline. The guest path must remain available, while submitted registration details should be viewable but not editable by households.

## What Changes

- Set the Pongal 2027 venue to "Venue to be decided" with a note that the location will be finalized based on registered headcount and attendee feedback; omit street address, landmark, and map link until confirmed.
- Set the registration deadline to December 20, 2026 and show a localized Home-page venue feedback callout with the registration date.
- Add an optional suggestions textarea to registration, persist it, and include it in organizer reports.
- Add a prominent, localized recommendation on `/register` for signed-out visitors to sign up or sign in before registering, with an explicit option to continue as a guest.
- Make submitted registration details read-only for households, including through existing guest access links; show that changes must be requested from the organizers. Payment status actions remain separate.
- Provide translations for all new venue, feedback, and form labels in English, Tamil, Telugu, Kannada, and Malayalam.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `event-catalog`: validate the undecided venue and December 20 registration deadline.
- `community-portal`: show the venue update and community feedback callout.
- `event-registration`: recommend account sign-in or signup without removing guest registration, and make submitted household details read-only.
- `site-localization`: localize the venue update, feedback callout, optional suggestions field, and registration recommendation.

## Impact

Expected changes include `config/events/pongal-2027.yaml`, its Zod validation, Home and registration views/routes, locale catalogs, a nullable registration suggestions column and migration, organizer reports, and focused tests. Existing guest access, account registration history, and payment confirmation remain in place.

## Out of Scope

- Reworking account authentication, adding a new dashboard, or changing the existing account-to-household linking behavior.
- Adding an organizer announcement system or changing payment, pricing, or QR-pass workflows.
- Changing venue details for other events or changing registration data after submission on behalf of organizers.
