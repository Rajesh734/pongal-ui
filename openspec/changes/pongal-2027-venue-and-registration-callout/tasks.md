# Tasks

## 1. Event venue configuration

- [x] 1.1 Add the confirmed venue to `config/events/pongal-2027.yaml` and extend event-config validation; test the configured venue, missing required fields, and a valid `harvest-2028` event without a venue.

## 2. Venue presentation

- [x] 2.1 Render the configured venue name, address, landmark, and encoded Google Maps search link on the Home page; add a focused test proving the placeholder is absent and the link targets the configured address.
- [x] 2.2 Render the same venue details and map link in guest registration status and signed-in registration history; add focused view tests for both paths.

## 3. Registration entry and read-only status

- [x] 3.1 Add the signed-out `/register` recommendation with `/signup`, `/login`, and "Continue as a guest" actions; test signed-out display, signed-in omission, and guest continuation without account creation.
- [x] 3.2 Remove household edit controls and make legacy edit GET/POST paths read-only with the organizer-contact notice; test guest GET, direct POST non-mutation, and signed-in registration details.
- [x] 3.3 Update `openspec/route-map.md` to describe the retained edit path as read-only; verify its route purpose matches the implemented behavior.

## 4. Localization

- [x] 4.1 Add translations for all venue labels, map-link text, registration recommendation/actions, and read-only notice in English, Tamil, Telugu, Kannada, and Malayalam; test each new key and render the configured venue facts unchanged in every locale.

## 5. Deployment and verification

- [ ] 5.1 Deploy the change to the staging environment and verify the seeded Pongal 2027 venue snapshot, Home and registration venue links, and guest/account registration paths.
- [x] 5.2 Run `npm test` and `npm run test:browser`; verify all five locales, guest and signed-in registration, and that neither GET nor POST through an old edit link changes submitted details.
