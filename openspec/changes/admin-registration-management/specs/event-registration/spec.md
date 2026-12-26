# Spec Delta

## MODIFIED Requirements

### Requirement: Primary contact and phone numbers
Each registration MUST include one primary contact name, email, and mobile number. Mobile and optional WhatsApp numbers MUST support international country codes and default to US +1. Each national phone number MUST contain exactly 10 digits, excluding its country calling code. WhatsApp number and contact-consent choices are optional; a number MUST NOT be treated as consent to contact.

#### Scenario: Different WhatsApp number is provided
- **WHEN** the primary contact selects India +91 for a WhatsApp number different from the mobile number and gives consent
- **THEN** the registration stores the two normalized numbers separately and records the explicit consent

#### Scenario: WhatsApp number has no consent
- **WHEN** the primary contact enters a WhatsApp number and leaves the optional consent checkbox clear
- **THEN** the registration is accepted, the number is not treated as consent, and organizers are not permitted to contact that number through WhatsApp

#### Scenario: WhatsApp number is the same as the mobile number
- **WHEN** the contact selects "My WhatsApp number is the same as my mobile number" and leaves the optional consent checkbox clear
- **THEN** the registration is accepted, the mobile number is stored as the WhatsApp number without recording consent, and an invalid mobile number is reported only once under the mobile number

#### Scenario: No WhatsApp details are provided
- **WHEN** the contact leaves the WhatsApp number and both WhatsApp checkboxes clear
- **THEN** the registration is accepted without a WhatsApp number or consent record

#### Scenario: Invalid phone number
- **WHEN** a contact submits a national mobile or WhatsApp number with fewer or more than 10 digits
- **THEN** the system does not save the registration and displays "Enter a 10-digit mobile number." for an invalid mobile number or "Enter a 10-digit WhatsApp number." for an invalid WhatsApp number

## ADDED Requirements

### Requirement: Household can use an organizer-enabled registration edit
An authenticated household or guest with a valid registration access link MUST be able to update all non-payment registration details once when an organizer has enabled edit mode for that active registration. The successful update MUST consume the permission; validation failures MUST NOT consume it. The existing cultural-only edit window remains separate and does not grant this broader permission.

#### Scenario: Household saves an enabled registration edit
- **GIVEN** an organizer enabled editing for Priya's active registration
- **WHEN** Priya updates her attendee list and other registration details using her secure link
- **THEN** the system saves the changes, recalculates the total from the event's configured prices, shows the revised total and payment balance, and displays "Registration updated."

#### Scenario: Signed-in household edits its own registration
- **GIVEN** Priya is signed in to the household that owns a registration with edit mode enabled
- **WHEN** she submits one valid update to that registration
- **THEN** the update is saved and the one-time permission is consumed

#### Scenario: Invalid update does not consume edit permission
- **GIVEN** an organizer enabled editing for Priya's registration
- **WHEN** Priya submits an invalid attendee name
- **THEN** no registration data changes, the field error is shown, and the permission remains available for a corrected submission

#### Scenario: Edit mode is disabled or already used
- **WHEN** a household requests a registration edit without an available organizer-enabled permission
- **THEN** the system makes no changes and displays "Registration editing is not enabled for this family. Contact the organizers if you need help."

#### Scenario: Another household requests the registration
- **WHEN** a signed-in household requests an edit for a registration it does not own
- **THEN** the system reveals no registration data and makes no changes

#### Scenario: Full edit occurs after the cultural cutoff
- **GIVEN** an organizer enabled a one-time full edit but the separate cultural-edit window is closed or disabled
- **WHEN** the household submits valid changes, including cultural form values
- **THEN** the non-cultural registration changes are saved, the existing cultural performances remain unchanged, and the one-time edit permission is consumed

### Requirement: Registration errors are visible beside the submit action
When registration validation fails in the browser or on the server, the form MUST show an accessible error summary immediately above the Submit button and bring the summary into view. The summary MUST tell the visitor that the submission has errors.

#### Scenario: Browser validation fails on a phone
- **WHEN** a visitor submits the form with an invalid attendee field
- **THEN** an alert immediately above Submit displays "There are errors in your submission. Review the highlighted fields.", the invalid field retains its inline error, and the summary is brought into view

#### Scenario: Server validation fails
- **WHEN** a registration submission bypasses browser checks and contains invalid values
- **THEN** the returned form displays the same error summary immediately above Submit, preserves the entered values, and brings the summary into view

### Requirement: Successful registration edit shows the current payment balance
After an organizer-enabled edit, the household MUST see the recalculated registration total, confirmed payments, and any remaining balance or pending refund without altering historical confirmed payment records as part of the registration edit.

#### Scenario: Edit increases the amount due
- **GIVEN** a confirmed $60.00 registration is updated to a $95.00 total
- **WHEN** the household views its updated registration
- **THEN** it sees $60.00 paid and $35.00 remaining to pay

#### Scenario: Edit lowers the amount due
- **GIVEN** a confirmed $95.00 registration is updated to a $60.00 total
- **WHEN** the household views its updated registration
- **THEN** it sees the $60.00 revised total and a $35.00 refund pending with the organizers
