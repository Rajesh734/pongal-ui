# Proposal

## Why

Families need the confirmed location for Pongal 2027, and visitors should know that an account makes registration status and event updates easier to follow. The guest path must remain available, while submitted registration details should be viewable but not editable by households.

## What Changes

- Add the confirmed venue name, street address, and landmark to the Pongal 2027 event configuration, validate the venue fields, and show the details with a Google Maps link on the Home page and registration views that display event details.
- Add a prominent, localized recommendation on `/register` for signed-out visitors to sign up or sign in before registering, with an explicit option to continue as a guest.
- Make submitted registration details read-only for households, including through existing guest access links; show that changes must be requested from the organizers. Payment status actions remain separate.
- Provide translations for new labels and messages in English, Tamil, Telugu, Kannada, and Malayalam.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `event-catalog`: validate and retain optional confirmed venue details in event configuration.
- `community-portal`: show the confirmed venue details and map link on event pages.
- `event-registration`: recommend account sign-in or signup without removing guest registration, and make submitted household details read-only.
- `site-localization`: localize the new venue labels and registration recommendation in all supported languages.

## Impact

Expected changes are limited to `config/events/pongal-2027.yaml`, its Zod validation, the Home and registration views/routes, locale catalogs, and focused tests. No database migration or new dependency is expected; existing guest access, account registration history, and payment confirmation remain in place.

## Out of Scope

- Reworking account authentication, adding a new dashboard, or changing the existing account-to-household linking behavior.
- Adding an organizer announcement system or changing payment, pricing, or QR-pass workflows.
- Changing venue details for other events or changing registration data after submission on behalf of organizers.
