# event-catalog Specification

## Purpose

Defines how community events (one per year's celebration) and their survey, registration, and feedback settings are described in configuration files, validated, stored for history, and used by the portal.

## Requirements

### Requirement: Events defined in configuration files
The system SHALL load every `config/events/*.yaml` file at startup. Each file MUST define a unique slug, name, timezone, one or more event days, and the survey settings: open and close date-times, closed message, likelihood weights, headcount bands, total-people limit, food options, volunteer roles, cultural options, contribution options and comment length limit.

#### Scenario: Valid event file
- **GIVEN** `config/events/pongal-2027.yaml` with slug `pongal-2027`, timezone `America/New_York`, days `2027-01-16` and `2027-01-17`
- **WHEN** the server starts
- **THEN** event `pongal-2027` is available with two days labelled "Saturday, Jan 16" and "Sunday, Jan 17"

### Requirement: Invalid event files stop startup
The system MUST stop at startup when an event file is invalid, naming the file and the problem.

#### Scenario: Close before open
- **GIVEN** `pongal-2027.yaml` has `survey.opens_at: 2026-11-24T23:59` and `survey.closes_at: 2026-11-20T20:00`
- **WHEN** the server starts
- **THEN** it exits with code 1 and logs "config/events/pongal-2027.yaml: survey.closes_at must be after survey.opens_at"

#### Scenario: Unknown timezone
- **GIVEN** an event file with `timezone: America/Chennai`
- **WHEN** the server starts
- **THEN** it exits with code 1 and logs "config/events/pongal-2027.yaml: timezone 'America/Chennai' is not a valid IANA timezone"

#### Scenario: Duplicate slug
- **GIVEN** two event files both declare slug `pongal-2027`
- **WHEN** the server starts
- **THEN** it exits with code 1 and logs "Duplicate event slug 'pongal-2027' in config/events/a.yaml and config/events/b.yaml"

#### Scenario: Duplicate option code
- **GIVEN** an event file lists volunteer role code `cleanup` twice
- **WHEN** the server starts
- **THEN** it exits with code 1 and logs "config/events/pongal-2027.yaml: duplicate code 'cleanup' in survey.volunteer_roles"

### Requirement: Events seeded and snapshotted in the database
At startup the system SHALL create or update each configured event and its days by slug, and SHALL store a snapshot of the event's configuration with it.

#### Scenario: First start
- **GIVEN** an empty database
- **WHEN** the server starts with `pongal-2027.yaml`
- **THEN** one `events` row with slug `pongal-2027` and two `event_days` rows exist, and `change_history` records action `create` with actor `system`

#### Scenario: Close time extended
- **GIVEN** event `pongal-2027` is stored with close time 2026-11-24 23:59 ET
- **WHEN** `survey.closes_at` is changed to `2026-11-25T23:59` and the server restarts
- **THEN** the stored close time is 2026-11-25 23:59 ET and `change_history` records action `update` with actor `system`

#### Scenario: Unchanged file
- **WHEN** the server restarts with an unchanged event file
- **THEN** no `change_history` row is written for that event

### Requirement: Registration deadline default and organizer override
Registration-enabled event configuration SHALL provide a valid calendar-date deadline. The default SHALL seed the event's active registration deadline; an organizer's later database override MUST be preserved during restarts and config reseeding.

#### Scenario: Pongal 2027 deadline default
- **WHEN** the event is seeded from `pongal-2027.yaml`
- **THEN** its initial registration deadline is December 20, 2026

#### Scenario: Organizer override survives reseeding
- **GIVEN** an organizer has changed an event's active registration deadline
- **WHEN** the application restarts or the event config is reseeded
- **THEN** the active organizer-selected deadline remains unchanged

### Requirement: Pongal venue can remain undecided
The Pongal 2027 venue configuration SHALL provide a non-empty venue name and explanatory note. Address, landmark, and map-link details MUST remain absent until a venue is confirmed.

#### Scenario: Venue is awaiting registration and attendee feedback
- **WHEN** `pongal-2027.yaml` is loaded
- **THEN** its venue name is "Venue to be decided", its note explains that location selection depends on registered headcount and attendee feedback for comfort and value, and it has no address or landmark

### Requirement: Feedback choices are event-configured
Pongal 2027 configuration SHALL enable community feedback and define the submission timing, registration status, household priorities, adult and child ticket-price choices, and text-length limits used by the `/feedback` form.

#### Scenario: Configured feedback form
- **WHEN** the Pongal 2027 event configuration is loaded
- **THEN** feedback is enabled with planning and post-event timing choices, the specified registration and household-priority choices, adult prices of $30 and $35, child prices of $20 and $25, and the agreed text limits

### Requirement: Past events kept when their file is removed
Removing an event file MUST NOT remove or change the stored event, its days or anything linked to it.

#### Scenario: File removed next year
- **GIVEN** event `pongal-2027` is stored and `pongal-2027.yaml` is deleted
- **WHEN** the server restarts
- **THEN** event `pongal-2027` and its responses still exist unchanged

### Requirement: Survey window state from event time
The system SHALL treat the survey as `not_open` before its open time, `open` from the open time until the close time, and `closed` at or after the close time. Times in the file SHALL be read as local times in the event's timezone.

#### Scenario: Before opening
- **GIVEN** `opens_at: 2026-11-20T20:00` in `America/New_York`
- **WHEN** the current time is 2026-11-21T00:59:00Z (7:59 PM ET)
- **THEN** the survey state is `not_open`

#### Scenario: Open
- **WHEN** the current time is 2026-11-21T01:00:00Z (8:00 PM ET)
- **THEN** the survey state is `open`

#### Scenario: Closed at exact close time
- **GIVEN** `closes_at: 2026-11-24T23:59`
- **WHEN** the current time is 2026-11-25T04:59:00Z (11:59 PM ET)
- **THEN** the survey state is `closed`
