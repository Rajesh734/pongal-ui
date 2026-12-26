# Spec Delta

## MODIFIED Requirements

### Requirement: QR pass privacy and eligibility
Each fully paid confirmed registration MUST have a QR pass with an unguessable token that contains no attendee names, email addresses, or phone numbers. A registration with any remaining balance MUST NOT have a usable entry pass.

#### Scenario: Confirmed pass is scanned
- **GIVEN** a registration is confirmed and has no remaining balance
- **WHEN** its QR pass is scanned by an authorized check-in user
- **THEN** the system identifies the registration and shows its current attendee list

#### Scenario: Unconfirmed pass is scanned
- **WHEN** a household's payment has not been confirmed
- **THEN** entry is denied and the scanner displays "Payment is not confirmed. Ask an organizer for help."

#### Scenario: Outstanding balance pass is scanned
- **GIVEN** a previously confirmed registration has a remaining balance after an attendee is added
- **WHEN** an authorized check-in user scans its existing QR pass
- **THEN** entry is denied, no attendee details are shown, and the scanner displays "Payment is not confirmed. Ask an organizer for help."

#### Scenario: Unknown or altered QR value is scanned
- **WHEN** the scanner receives a token that does not match a valid pass
- **THEN** no registration details are shown and the scanner displays "Pass not recognized. Check the QR code or ask an organizer for help."

## ADDED Requirements

### Requirement: Scanner resolves the current active attendee list
The scanner MUST retrieve the current non-removed attendees when a household pass is scanned, rather than relying on attendee details captured when the pass was issued.

#### Scenario: Attendees change after pass issuance
- **GIVEN** a household pass was issued before an organizer-enabled edit
- **WHEN** the household's paid registration is scanned after the edit
- **THEN** the scanner shows the current attendees, includes newly added attendees, and excludes removed attendees
