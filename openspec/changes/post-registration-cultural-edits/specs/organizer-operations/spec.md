# Spec Delta

## ADDED Requirements

### Requirement: Organizer controls the cultural edit deadline
An authorized organizer SHALL be able to set or clear an event's cultural edit deadline. The change MUST take effect immediately and MUST be recorded in change history under the organizer's verified email.

#### Scenario: Organizer opens the cultural program
- **WHEN** an authorized organizer opens `/admin/cultural-program`
- **THEN** the page shows the selected event's cultural edit deadline and its cultural performance entries

#### Scenario: Organizer enables or changes the edit window
- **WHEN** an authorized organizer saves January 10, 2027 as the cultural edit deadline for Pongal 2027
- **THEN** household cultural edits are accepted through that date in the event timezone and history records the organizer as the actor

#### Scenario: Organizer disables the edit window
- **WHEN** an authorized organizer selects "Disable cultural edits immediately"
- **THEN** household cultural edits are disabled immediately and the change is recorded in history

#### Scenario: Organizer clears the cultural edit deadline
- **GIVEN** the organizer has not disabled cultural edits
- **WHEN** an authorized organizer clears the cultural edit deadline
- **THEN** household cultural edits remain open without a date-based cutoff and the change is recorded in history

#### Scenario: Organizer submits an invalid date
- **WHEN** an organizer submits a nonexistent calendar date such as February 30, 2027
- **THEN** the update is rejected, the saved deadline remains unchanged, and the page displays "Enter a valid cultural edit deadline."

### Requirement: Organizer manages cultural performance entries
An authorized organizer SHALL be able to review and update submitted cultural performance details for a selected event, including after the household edit deadline. Organizer changes MUST update only cultural performance data and MUST be recorded in change history.

#### Scenario: Organizer updates a submitted cultural entry
- **GIVEN** an authorized organizer is reviewing the Pongal 2027 cultural program
- **WHEN** the organizer saves a valid update to Priya's performance details
- **THEN** the cultural entry changes, other registration and payment data remain unchanged, and the page displays "Cultural entry updated."

#### Scenario: Organizer updates an entry after the household deadline
- **GIVEN** the household cultural edit deadline has passed
- **WHEN** an authorized organizer updates a cultural performance
- **THEN** the organizer's update succeeds and is recorded in history

#### Scenario: Non-organizer requests cultural management
- **WHEN** a visitor without organizer authentication requests `/admin/cultural-program` or submits an update
- **THEN** access is denied and no cultural or registration data is returned or changed
