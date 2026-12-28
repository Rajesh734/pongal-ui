# Spec Delta

## ADDED Requirements

### Requirement: Organizer cancels an event and records individual refunds
An authorized organizer SHALL be able to access a refund page that requires explicit confirmation before irreversibly cancelling an event. Once cancelled, the page SHALL show each household's contact, confirmed amount paid, full refund due, and a form for the Zelle phone/email and confirmation/reference. Submission SHALL record exactly the full calculated amount and send the household an appreciation refund email.

#### Scenario: Organizer opens the cancellation refund page
- **WHEN** an authorized organizer opens the Refunds page before event cancellation
- **THEN** the page explains the irreversible effect and requires an explicit confirmation before cancellation

#### Scenario: Organizer records a household refund
- **GIVEN** the event is cancelled and Priya has a confirmed payment remaining to refund
- **WHEN** the organizer enters a valid Zelle phone/email and confirmation/reference
- **THEN** Priya's full refund due is recorded, her row leaves the pending refund queue, and an email is sent with the transfer details

#### Scenario: Non-organizer attempts cancellation or refund
- **WHEN** a visitor without organizer access requests the refund page or submits cancellation/refund actions
- **THEN** access is denied and no event or refund data is changed

### Requirement: Organizer grants one successful registration edit
An authorized organizer SHALL be able to enable or re-enable one successful household edit for an active registration. Each permission change MUST be attributed to the organizer in history.

#### Scenario: Organizer enables edit mode
- **WHEN** an authorized organizer enables editing for Priya's Pongal registration
- **THEN** the household can make one successful registration update and the organizer sees "Registration editing enabled."

#### Scenario: Successful household edit consumes permission
- **GIVEN** Priya's registration edit is enabled
- **WHEN** Priya saves a valid edit
- **THEN** the permission is consumed and the organizer page shows editing as unavailable until enabled again

#### Scenario: Organizer re-enables editing
- **GIVEN** Priya's previous edit permission was consumed
- **WHEN** an authorized organizer enables editing again
- **THEN** one further successful household update is allowed and the change is attributed to that organizer

#### Scenario: Non-organizer attempts to enable editing
- **WHEN** a visitor without organizer authentication submits an edit-mode change
- **THEN** access is denied and the registration remains unchanged

### Requirement: Organizer exports cultural-program entries
An authorized organizer SHALL be able to download the selected event's cultural-program entries as a UTF-8, spreadsheet-safe CSV that follows the event filter on the Cultural Program page.

#### Scenario: Organizer exports cultural performances
- **GIVEN** the selected event has two active performances
- **WHEN** an authorized organizer downloads the cultural-program CSV
- **THEN** the file has one row per performance and columns for event, registration ID, household contact, email, mobile, registration status, payment status, performance title, performer or group, participant count, duration, and compere introduction

#### Scenario: Cultural export uses spreadsheet-safe CSV
- **WHEN** a cultural field begins with a spreadsheet formula character
- **THEN** the exported cell is treated as text, every cell is quoted, and the file uses a UTF-8 byte-order mark and CRLF line endings

#### Scenario: Event has no cultural performances
- **WHEN** an authorized organizer exports an event with no performances
- **THEN** the CSV contains its header row and no data rows

#### Scenario: Non-organizer requests cultural export
- **WHEN** a visitor without organizer authentication requests a cultural-program CSV
- **THEN** access is denied and no registration data is returned

### Requirement: Organizer exports filtered volunteer assignments
An authorized organizer SHALL be able to download the volunteer rows shown for the selected event and role filter as a UTF-8, spreadsheet-safe CSV.

#### Scenario: Organizer exports all volunteer assignments
- **GIVEN** Priya volunteered for Registration Desk and Photography
- **WHEN** an organizer exports all roles for Pongal 2027
- **THEN** her attendee appears once with both roles and the household and attendee details shown on the Volunteers page

#### Scenario: Organizer exports one volunteer role
- **GIVEN** the Volunteers page is filtered to Photography
- **WHEN** an organizer downloads its CSV
- **THEN** only attendees who selected Photography appear and the download preserves the event and role filter

#### Scenario: Volunteer export has no matching attendees
- **WHEN** an organizer exports a selected event and role with no volunteers
- **THEN** the CSV contains its header row and no data rows

#### Scenario: Non-organizer requests volunteer export
- **WHEN** a visitor without organizer authentication requests a volunteer CSV
- **THEN** access is denied and no personal data is returned
