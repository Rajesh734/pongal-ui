# Spec Delta

## MODIFIED Requirements

### Requirement: Cultural performance entries
A household MAY submit up to two performances. Each entry MUST include a performance name or type, participant count, and duration. Performer or group name and compere introduction MAY be omitted at initial registration and completed or updated later while the event's cultural edit window is open.

#### Scenario: Performance details are submitted
- **WHEN** a household submits one performance with a title, participant count, duration, and optional performer/group name and compere introduction
- **THEN** the supplied details appear in the household registration and organizer report, and omitted optional values are shown as not provided

#### Scenario: Household adds a performance
- **WHEN** a household opens the form, no empty performance entry is shown until it selects "Add performance"
- **THEN** each added performance appears in its own card with example placeholders, compact "Performers" and "Minutes" boxes side by side, a live "Up to N minutes for ..." hint based on the performer count, and a Remove link, and the add action disappears once the maximum is reached

#### Scenario: Contact enters a phone number on a phone
- **WHEN** a contact views the mobile or WhatsApp number on a narrow screen
- **THEN** a compact country-code selector showing only the calling code (for example "+1") sits beside the number field, and opening it lists full country names

#### Scenario: More than two performances are requested
- **WHEN** a household tries to add a third performance
- **THEN** the system blocks the entry and displays "A family may register up to two performances. Contact the organizers for more."

#### Scenario: Duration exceeds the group limit
- **WHEN** a solo performer enters 5 minutes, a group of 2 to 4 enters 6 minutes, or a group of 5 or more enters 8 minutes
- **THEN** the system rejects the duration and displays "The maximum performance time is 4 minutes for a solo, 5 minutes for 2-4 performers, or 7 minutes for 5 or more performers."

#### Scenario: Required performance details are missing
- **WHEN** a performance entry is missing its title, participant count, or duration
- **THEN** the system does not save that entry and displays "Complete the required details for each performance."

#### Scenario: Optional cultural fields are left blank
- **GIVEN** the organizer has configured the cultural edit deadline as January 10, 2027
- **WHEN** a household submits a performance without a performer or group name or compere introduction
- **THEN** the system accepts the performance, marks both fields as optional, and explains "You can update cultural details until January 10, 2027. Other registration details cannot be changed online."

#### Scenario: Cultural edit deadline is unset and edits have not been disabled
- **GIVEN** no cultural edit deadline is configured and the organizer has not disabled cultural edits
- **WHEN** a household views its registration or opens its secure cultural edit page
- **THEN** cultural edits are available and the page explains "Cultural details can be updated online until the organizer disables edits."

## ADDED Requirements

### Requirement: Required fields are identified
The public registration and payment forms MUST visibly mark every required input with an asterisk and explain the marker. Optional cultural fields MUST NOT be rejected when blank; the optional performer/group name is labelled as optional, and the optional compere introduction has no required marker.

#### Scenario: Visitor views required inputs
- **WHEN** a visitor opens the registration form
- **THEN** required input labels include an asterisk and the form explains "Required fields are marked with an asterisk (*)."

#### Scenario: Visitor distinguishes optional cultural fields
- **WHEN** a visitor opens a cultural performance entry
- **THEN** the labels read "Performer or group name (optional)" and "Short introduction for the compere"

### Requirement: Household cultural edits are limited by organizer controls
An authorized household MUST be able to add or update only its cultural performance entries through its secure guest link or signed-in account while edits are enabled. A configured event deadline closes edits after that date; an organizer may disable edits immediately. Other registration, household, attendee, volunteer, and payment details MUST remain read-only.

#### Scenario: Guest updates cultural details before the deadline
- **GIVEN** the event cultural edit deadline is January 10, 2027 in `America/New_York`
- **WHEN** a guest opens a valid registration access link before January 11 at 12:00 AM Eastern and saves cultural changes
- **THEN** only that registration's performance entries change and the page displays "Cultural details updated. Other registration details remain unchanged."

#### Scenario: Signed-in household updates cultural details
- **GIVEN** Priya is signed in to the household that owns her Pongal registration
- **WHEN** she opens My Registrations and updates a cultural entry while the edit window is open
- **THEN** the system saves the cultural entry and displays "Cultural details updated. Other registration details remain unchanged."

#### Scenario: Organizer disables cultural edits
- **GIVEN** the organizer has explicitly disabled cultural edits for the event
- **WHEN** a household views its registration
- **THEN** no cultural edit action is offered and the page displays "Cultural updates are currently closed. Contact the organizers if you need to change them."

#### Scenario: Cultural edit window has closed
- **GIVEN** the cultural edit deadline is January 10, 2027 in `America/New_York`
- **WHEN** a household opens or submits a cultural edit at or after January 11 at 12:00 AM Eastern
- **THEN** no cultural data changes and the page displays "The cultural update deadline has passed. Contact the organizers for changes."

#### Scenario: Household tries to change non-cultural registration data
- **WHEN** a household submits altered contact, attendee, volunteer, or payment fields to a cultural edit action
- **THEN** the system rejects or ignores those fields and leaves all non-cultural registration data unchanged

#### Scenario: Access does not belong to the registration
- **WHEN** a guest uses an invalid or expired access link, or a signed-in household requests another household's registration
- **THEN** the system reveals no registration data and makes no changes
