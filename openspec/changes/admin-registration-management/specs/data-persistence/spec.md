# Spec Delta

## MODIFIED Requirements

### Requirement: Respondent data is never hard-deleted
The system MUST NOT physically delete household, response, registration, or attendee rows. Removal SHALL set `deleted_at`, and removed rows MUST be excluded from normal reads while remaining available in audit history.

#### Scenario: Soft delete
- **WHEN** a response is removed
- **THEN** its row still exists with `deleted_at` set to the current UTC time, and it no longer appears in lists or counts

#### Scenario: Attendee is removed from a registration
- **GIVEN** an organizer-enabled edit removes attendee Arun from Priya's registration
- **WHEN** the update is saved
- **THEN** Arun's attendee row remains with `deleted_at` set, is excluded from totals, volunteer reports, CSV exports, and check-in, and the update is recorded in change history
