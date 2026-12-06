# Spec Delta

## ADDED Requirements

### Requirement: Confirmed event venue is configured and validated
Event configuration MAY include a venue with non-empty `name`, `address`, and `landmark` fields. The Pongal 2027 event MUST define its confirmed venue.

#### Scenario: Pongal 2027 venue is configured
- **GIVEN** `config/events/pongal-2027.yaml` defines venue name "1899 Ballroom & Function Hall (VFW Dumont-Lessard Post 4485)", address "43 High St, Somersworth, NH 03878", and landmark "Located near Somersworth City Hall on High Street"
- **WHEN** the server starts
- **THEN** event `pongal-2027` is available with the configured venue details

#### Scenario: Venue field is missing
- **GIVEN** `config/events/pongal-2027.yaml` has a venue without a street address
- **WHEN** the server starts
- **THEN** startup fails and identifies `venue.address` as missing

#### Scenario: Venue field is empty
- **GIVEN** `config/events/pongal-2027.yaml` has an empty `venue.landmark`
- **WHEN** the server starts
- **THEN** startup fails and identifies `venue.landmark` as invalid

#### Scenario: Valid event file without venue
- **GIVEN** a valid event file for `harvest-2028` omits its optional venue
- **WHEN** the server starts
- **THEN** the event remains available without venue details
