# registration-payment-adjustments Specification

## Purpose

Tracks payment adjustments after a family changes its registration, so both families and organizers can see an accurate balance, supplemental payments, and refunds.

## Requirements

### Requirement: Registration balance reflects confirmed payments and refunds
The system SHALL show the current registration total, confirmed payments, and either the remaining balance due or the refund amount outstanding. Refunds already marked complete MUST reduce the amount still refundable.

#### Scenario: Attendee is added after payment confirmation
- **GIVEN** Priya's confirmed payments total $60.00 and an enabled registration edit raises her total to $95.00
- **WHEN** Priya views her registration
- **THEN** the page shows a $95.00 total, $60.00 paid, and $35.00 remaining, and says "Your entry pass will be available after the remaining balance is confirmed."

#### Scenario: Attendee is removed after payment confirmation
- **GIVEN** Priya's confirmed payments total $95.00 and her revised registration total is $60.00
- **WHEN** Priya views her registration before the organizer completes the refund
- **THEN** the page shows a $35.00 refund pending with the organizers, and the paid household pass remains available

#### Scenario: A completed refund is included in the balance
- **GIVEN** a household has $95.00 in confirmed payments, a $60.00 current total, and a $20.00 completed refund
- **WHEN** its payment summary is displayed
- **THEN** the remaining refundable amount is $15.00 and no completed refund is counted twice

### Requirement: Cancelled event refunds confirmed payments in full
An authorized organizer SHALL be able to cancel an event irreversibly for refunds. After cancellation, registration and entry passes are closed, amount due is zero, and each household's refund due is its confirmed payments minus completed refunds. The organizer MUST record the full calculated refund with a valid Zelle phone/email destination and confirmation/reference before it is marked complete; partial refunds MUST be rejected.

#### Scenario: Organizer cancels the event
- **WHEN** an authorized organizer confirms event cancellation
- **THEN** the cancellation actor and time are recorded, new registration and pass use are closed, and every household with confirmed payments not yet refunded appears in the refund queue

#### Scenario: Organizer records an individual full refund
- **GIVEN** a household has $60.00 in confirmed payments and the event is cancelled
- **WHEN** the organizer enters the Zelle phone/email destination and confirmation/reference and submits the refund
- **THEN** the system records one $60.00 refund with organizer, destination, reference, and time, removes it from the pending queue, and sends the household a refund email

#### Scenario: Partial refund is attempted
- **WHEN** an organizer attempts to record less than the full current refund due
- **THEN** the system rejects the submission and no refund record or email is created

#### Scenario: Refund destination is invalid
- **WHEN** an organizer enters neither a valid email address nor a valid phone number as the Zelle destination
- **THEN** the system shows a validation error and records no refund

#### Scenario: Cancelled-event refund email thanks the household
- **WHEN** a successful cancelled-event refund email is rendered
- **THEN** it thanks the household for its support, names the Eastcoast Tamil Community, amount, event, Zelle phone/email destination, and confirmation/reference, and appreciates the household's support and understanding

### Requirement: Families report supplemental payments for organizer confirmation
A household with a remaining balance SHALL be able to report a supplemental Zelle payment. A reported payment MUST remain pending until an organizer verifies and confirms it.

#### Scenario: Household reports the remaining balance paid
- **GIVEN** Priya has a $35.00 balance due
- **WHEN** she submits the payer name and Zelle reference for the additional payment
- **THEN** the system records a pending $35.00 payment, keeps the balance due until organizer confirmation, and displays "Additional payment submitted for organizer review."

#### Scenario: Organizer confirms a supplemental payment
- **GIVEN** Priya's pending supplemental payment matches the transfer received
- **WHEN** an authorized organizer confirms it
- **THEN** the confirmed amount is added to her payment history, the balance is recalculated, and a payment confirmation email is sent with her existing QR pass

#### Scenario: Supplemental payment no longer matches the balance
- **GIVEN** an organizer's pending supplemental payment amount differs from the current remaining balance
- **WHEN** the organizer attempts to confirm it
- **THEN** the payment remains pending, no balance or pass eligibility changes, and the organizer sees "The additional payment amount no longer matches the outstanding balance."

### Requirement: Confirmed overpayment creates an auditable refund
When confirmed payments minus completed refunds exceed the current registration total, the system SHALL show the excess in an organizer refund queue. An organizer MUST mark a refund complete only after issuing it; the system MUST record the amount, actor, time, and history snapshot.

#### Scenario: Organizer reviews a refund due
- **GIVEN** confirmed payments exceed a household's current total by $35.00
- **WHEN** an authorized organizer opens the refund queue
- **THEN** the queue shows the household, event, and $35.00 pending refund

#### Scenario: Organizer marks the refund complete
- **GIVEN** an organizer has issued Priya's $35.00 refund
- **WHEN** the organizer marks that refund complete
- **THEN** the system records the refund and organizer in history, removes it from the pending queue, and sends "Your $35.00 refund for Pongal 2027 has been processed."

### Requirement: Refund email failures are visible and retryable
The system MUST retain a completed refund if its email cannot be sent, report the email failure to the organizer, and allow the email to be retried without recording another refund.

#### Scenario: Refund email fails
- **GIVEN** an organizer has marked a refund complete but the mail service fails
- **WHEN** the refund action finishes
- **THEN** the refund remains complete, the organizer sees "Refund recorded, but the email could not be sent. Try sending it again.", and an email retry action is available

#### Scenario: Organizer retries a failed refund email
- **GIVEN** a completed refund has a failed email delivery
- **WHEN** an authorized organizer retries the notification and email succeeds
- **THEN** the family receives the refund email and the refund amount and completion history remain unchanged

### Requirement: Completed refunds remain reportable and selectively resendable
The refund page SHALL retain and display every completed refund for the selected event, including household contact, paid amount, Zelle destination/reference, completion actor/time, email status, and last successful email time. An organizer MUST be able to select one or more completed refunds and explicitly resend their email notifications. Resending MUST NOT create another refund record or change the refunded amount.

#### Scenario: Organizer reviews completed refunds
- **WHEN** an authorized organizer opens the completed-refund report
- **THEN** completed refunds remain visible whether email status is Pending, Sent, or Failed, with the household and transfer details for audit

#### Scenario: Organizer resends a successful notification
- **GIVEN** a completed refund's previous email status is Sent
- **WHEN** the organizer selects that refund and confirms a resend
- **THEN** another email is sent, the refund record remains singular, and the last successful notification time is updated

#### Scenario: Organizer resends multiple notifications
- **WHEN** an authorized organizer selects multiple completed refunds and submits the resend action
- **THEN** each selected refund email is attempted and the report shows each resulting status

#### Scenario: No refund is selected
- **WHEN** the organizer submits the resend action without selecting a completed refund
- **THEN** no email is sent and the page asks the organizer to select at least one completed refund
