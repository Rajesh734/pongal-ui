# Spec Delta

## MODIFIED Requirements

### Requirement: Home is the public landing page
The root route SHALL render the Pongal event Home page with event details and a prominent registration action. The event date and final agenda MUST come from organizer-approved event information.

#### Scenario: Visitor opens the site root
- **WHEN** a visitor opens `/`
- **THEN** the Home page is shown with event details and a "Register" link to `/register`

#### Scenario: Final event details are not yet provided
- **WHEN** the event date or agenda has not been approved
- **THEN** the page does not present prior-year flyer details as confirmed 2027 information

#### Scenario: Visitor views the undecided venue
- **WHEN** a visitor opens `/` for Pongal 2027
- **THEN** the "Event Agenda" venue card shows "Venue to be decided" and "Location will be finalized based on registered headcount and attendee feedback for comfort and value.", and has no street address, landmark, or Google Maps link

#### Scenario: Visitor reads the community feedback card
- **WHEN** a visitor opens `/` for Pongal 2027
- **THEN** a "Venue Update & Community Feedback" card appears immediately after the registration deadline and before "Event Agenda", explaining that last year's location is not locked in and inviting feedback and registrations by the active registration deadline (December 20, 2026 by default)

#### Scenario: Early-registration prompt follows the active deadline
- **GIVEN** an organizer changes the active registration deadline
- **WHEN** a visitor opens the Home page
- **THEN** the "Register Early" prompt uses the updated deadline instead of a hard-coded date
