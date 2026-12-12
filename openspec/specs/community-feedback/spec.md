# community-feedback Specification

## Purpose

Lets community members share planning ideas and post-event feedback for Pongal 2027, including venue and ticket-price preferences, while giving organizers a protected read-only review page.

## Requirements

### Requirement: Public feedback form accepts guests and signed-in households
The public site SHALL provide `/feedback` for anonymous visitors and signed-in households. Signed-in household name and email MUST prefill the optional contact fields, and accepted signed-in submissions MUST be associated with that household.

#### Scenario: Guest shares feedback
- **WHEN** an anonymous visitor opens `/feedback` and submits a valid response
- **THEN** the response is accepted without requiring an account

#### Scenario: Signed-in household shares feedback
- **GIVEN** a household is signed in
- **WHEN** it opens `/feedback`
- **THEN** its profile name and email prefill the optional fields and its accepted response is associated with its household account

### Requirement: Form captures planning and review details
The form SHALL require submission timing (before event or after event) and free-text suggestions (maximum 2,000 characters). It SHALL also provide optional name (maximum 100), email (valid and maximum 150), registration status, multi-select household priorities, venue name (maximum 150), non-negative approximate venue rental price, and venue notes (maximum 300). The venue suggestion controls MUST be visually grouped. Adult and child ticket-price columns MUST remain nullable for existing stored submissions, but the pricing questions MUST NOT be shown on the public form or be required by submission validation.

#### Scenario: Visitor provides optional venue suggestions
- **WHEN** a visitor submits valid optional fields along with required timing and feedback text
- **THEN** the venue estimate, notes, and other values are persisted, while adult and child ticket-price preferences may remain null

#### Scenario: Legacy ticket-price values remain compatible
- **GIVEN** a stored feedback submission has adult or child ticket-price preferences
- **WHEN** an organizer views the feedback table
- **THEN** the stored preferences remain available, although the public form no longer asks for them

#### Scenario: Invalid required or bounded value
- **WHEN** a visitor omits timing or feedback text, supplies an invalid email or option, or exceeds a field limit
- **THEN** the form is re-rendered with localized field errors and entered values preserved

### Requirement: Successful feedback submission confirms receipt
After an accepted submission, the page SHALL show a localized thank-you confirmation. A filled hidden honeypot SHALL show the same confirmation without persisting a row.

#### Scenario: Valid submission is accepted
- **WHEN** a valid submission passes security checks
- **THEN** a localized thank-you confirmation is shown

### Requirement: Organizers can review feedback
Authenticated organizers SHALL have a read-only `/admin/feedback` view that presents submitted feedback, household priorities, adult and child ticket-price preferences, and venue rental estimates.

#### Scenario: Organizer views feedback
- **GIVEN** an organizer is authenticated
- **WHEN** they open `/admin/feedback`
- **THEN** feedback submissions are listed without any editing controls or raw visitor IP addresses
