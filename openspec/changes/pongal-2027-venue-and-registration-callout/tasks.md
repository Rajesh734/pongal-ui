# Tasks

## 1. Event venue configuration

- [x] 1.1 Configure the undecided Pongal venue and headcount/feedback note, allow missing address and landmark, and test config validation.

## 2. Venue presentation

- [x] 2.1 Render the undecided venue and note on Home without address, landmark, or map link; add focused tests for the rendered copy.
- [x] 2.2 Render the same venue name and note in guest registration status and signed-in registration history, omitting absent location details.

## 3. Registration entry and read-only status

- [x] 3.1 Add the signed-out `/register` recommendation with `/signup`, `/login`, and "Continue as a guest" actions; test signed-out display, signed-in omission, and guest continuation without account creation.
- [x] 3.2 Remove household edit controls and make legacy edit GET/POST paths read-only with the organizer-contact notice; test guest GET, direct POST non-mutation, and signed-in registration details.
- [x] 3.3 Update `openspec/route-map.md` to describe the retained edit path as read-only; verify its route purpose matches the implemented behavior.

## 4. Localization

- [x] 4.1 Add translations for the venue name and note, community feedback callout, suggestions field, registration recommendation/actions, and read-only notice in all five languages.

## 5. Deadline and registration feedback

- [x] 5.1 Set December 20, 2026 as the default registration deadline and show the localized venue feedback callout using the active deadline between the deadline callout and agenda.
- [x] 5.2 Add the optional registration suggestions textarea, validation, database migration, and organizer report/email visibility.

## 6. Deployment and verification

- [ ] 6.1 Deploy the change to the staging environment and verify the seeded Pongal 2027 venue snapshot, Home and registration venue details, suggestions, and guest/account registration paths.
- [x] 6.2 Run `npm test` and `npm run test:browser`; verify all five locales, venue details, registration feedback, and read-only behavior for old edit links.
