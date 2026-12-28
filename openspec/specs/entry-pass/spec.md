# entry-pass Specification

## Purpose

Defines the entry pass (QR code) issued when a registration's payment is confirmed: what the code contains, how it is stored, and when it is shown or revoked.

## Requirements

### Requirement: Pass issued on payment confirmation
The system SHALL issue exactly one entry pass per registration after an organizer confirms payment in full. It MUST NOT show or accept the household pass while the registration is cancelled or has a remaining balance. A pass already issued MUST retain the same token when attendee details change.

#### Scenario: Payment confirmed
- **GIVEN** a registration in `payment_pending` with no outstanding balance
- **WHEN** an organizer confirms the Zelle payment
- **THEN** the registration becomes `confirmed`, one pass is issued, and the registration status page shows the QR code

#### Scenario: Payment still pending
- **WHEN** a household opens a registration whose payment has not been confirmed
- **THEN** no QR code is shown

#### Scenario: An edit creates a remaining balance
- **GIVEN** Priya's confirmed registration has a $35.00 balance after an attendee is added
- **WHEN** Priya opens her registration or an organizer scans the existing pass
- **THEN** the same pass token is retained but is hidden from the household and is not accepted for check-in until the balance is confirmed

#### Scenario: Supplemental payment clears the balance
- **GIVEN** an existing household pass was held while a balance was due
- **WHEN** an organizer confirms the supplemental payment in full
- **THEN** the household can use the same QR token again and the pass is not duplicated

#### Scenario: Registration is cancelled
- **WHEN** a household registration is cancelled
- **THEN** its pass is not shown and cannot be used for entry

#### Scenario: Event is cancelled
- **WHEN** an organizer cancels the event for refunds
- **THEN** existing household passes are hidden and every preview, manual, or QR check-in confirmation rejects them as invalid

### Requirement: Opaque pass content
The QR code SHALL encode only a random token of 32 bytes (URL-safe base64, 43 characters). It MUST NOT contain names, emails or other personal data.

#### Scenario: Scan content
- **WHEN** a QR code is decoded
- **THEN** the text is a 43-character URL-safe token with no personal data

### Requirement: Protected pass storage
The database SHALL store the SHA-256 hash of the token for lookup, and the token itself only encrypted (AES-256-GCM with a random 12-byte IV, an authentication tag and a key version) so the household can view its QR again. The encryption key MUST come from the environment as 32 bytes of canonical base64, and the application MUST refuse to start when it is missing or malformed.

#### Scenario: Wrong key
- **WHEN** a stored pass is decrypted with a different key or its ciphertext was altered
- **THEN** decryption fails and no QR code is shown

#### Scenario: Unsupported key version
- **WHEN** a stored pass has a key version the application does not support
- **THEN** decryption fails with an "Unsupported QR pass key version" error

### Requirement: Single use and revocation
A pass SHALL admit its household once. A scan of a recognized pass MUST be reported as "already checked in" after the first successful check-in, and a revoked pass MUST be reported as not recognized.

#### Scenario: Second scan
- **GIVEN** a pass already checked in
- **WHEN** a volunteer scans it again
- **THEN** the result reads "This household was already checked in."

#### Scenario: Unknown code
- **WHEN** a volunteer scans an unrecognized code
- **THEN** the result reads "Pass not recognized. Check the QR code or ask an organizer for help."
