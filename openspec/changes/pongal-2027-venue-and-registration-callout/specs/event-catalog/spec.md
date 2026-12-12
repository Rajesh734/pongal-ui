# Spec Delta

## ADDED Requirements

### Requirement: Undecided Pongal venue is configured and validated
The Pongal 2027 event MUST define a non-empty venue name and explanatory note. Address and landmark fields are optional and MUST remain absent until a venue is confirmed.

#### Scenario: Pongal 2027 venue is undecided
- **GIVEN** `config/events/pongal-2027.yaml` defines venue name "Venue to be decided" and a note explaining that location will be finalized based on registered headcount and attendee feedback for comfort and value
- **WHEN** the server starts
- **THEN** event `pongal-2027` is available with the undecided venue name and note and no address or landmark

#### Scenario: Venue note is missing
- **GIVEN** `config/events/pongal-2027.yaml` has a venue without a note
- **WHEN** the server starts
- **THEN** startup fails and identifies `venue.note` as missing

#### Scenario: Optional address is absent
- **GIVEN** `config/events/pongal-2027.yaml` has no `venue.address` or `venue.landmark`
- **WHEN** the server starts
- **THEN** startup succeeds without address, landmark, or map-link details

#### Scenario: Valid event file without venue
- **GIVEN** a valid event file for `harvest-2028` omits its optional venue
- **WHEN** the server starts
- **THEN** the event remains available without venue details
