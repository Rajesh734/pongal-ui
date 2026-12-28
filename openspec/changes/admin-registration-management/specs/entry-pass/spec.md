# Spec Delta

## MODIFIED Requirements

### Requirement: Pass issued on payment confirmation
The system SHALL issue exactly one entry pass per registration after an organizer confirms payment in full. It MUST NOT show or accept the household pass while the registration is cancelled or has a remaining balance. A pass already issued MUST retain the same token when attendee details change.

#### Scenario: Payment confirmed
- **GIVEN** a registration in `payment_pending` with no outstanding balance
- **WHEN** an organizer confirms its Zelle payment
- **THEN** the registration becomes confirmed, one pass is issued, and the registration status page shows the QR code

#### Scenario: Payment still pending
- **WHEN** a household opens a registration whose payment has not been confirmed
- **THEN** no QR entry pass is shown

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
