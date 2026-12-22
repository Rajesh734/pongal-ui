# Spec Delta

## ADDED Requirements

### Requirement: Registration page recommends account access
The system SHALL show signed-out visitors a prominent account recommendation before the registration form while preserving an equally clear guest-registration path.

#### Scenario: Signed-out visitor chooses to register
- **WHEN** a signed-out visitor opens `/register`
- **THEN** a prominent callout before the form says "Recommended: Sign up or sign in first to track your registration status and view event updates.", offers "Sign up" to `/signup` and "Sign in" to `/login`, and provides a "Continue as a guest" option that leads to the registration form

#### Scenario: Signed-in visitor opens registration
- **WHEN** a signed-in household opens `/register`
- **THEN** the household can proceed to the registration form without an account recommendation callout

#### Scenario: Guest continues without an account
- **GIVEN** a signed-out visitor sees the recommendation callout
- **WHEN** the visitor selects "Continue as a guest"
- **THEN** the existing guest registration form remains available and does not require account creation

### Requirement: Submitted registration details are read-only to households
After submission, registration contact, attendee, performance, and volunteer details MUST NOT be editable or resubmitted by a household through an account or guest access link. The registration status view MUST say "For changes to your registration, please contact the organizers. Submitted registration details cannot be edited online."

#### Scenario: Guest opens a prior edit link
- **GIVEN** a guest has submitted a registration and has its secure access link
- **WHEN** the guest opens an existing registration edit link
- **THEN** the system shows the registration read-only with "For changes to your registration, please contact the organizers. Submitted registration details cannot be edited online."

#### Scenario: Household posts changes to a submitted registration
- **GIVEN** a submitted registration exists
- **WHEN** a household posts changed contact, attendee, performance, or volunteer details to an existing edit endpoint
- **THEN** the system does not change or resubmit any registration details and displays "For changes to your registration, please contact the organizers. Submitted registration details cannot be edited online."

#### Scenario: Signed-in household views its submitted registration
- **GIVEN** a household is signed in and has a submitted registration
- **WHEN** it views the registration in My Registrations
- **THEN** the details are read-only and the page says "For changes to your registration, please contact the organizers. Submitted registration details cannot be edited online."

### Requirement: Registration status views show the configured venue
The system SHALL show the configured Pongal 2027 venue name and note on registration status and account registration views. Address, landmark, and map links MUST be omitted until configured.

#### Scenario: Guest views registration status before the venue is confirmed
- **GIVEN** a guest opens the secure status link for a Pongal 2027 registration
- **WHEN** the registration status page is displayed
- **THEN** it shows "Venue to be decided" and the configured headcount-and-feedback note without a street address, landmark, or map link

#### Scenario: Signed-in household views registration history before the venue is confirmed
- **GIVEN** a signed-in household has a Pongal 2027 registration
- **WHEN** it opens My Registrations
- **THEN** its registration details include "Venue to be decided" and the configured note without address, landmark, or map-link details
