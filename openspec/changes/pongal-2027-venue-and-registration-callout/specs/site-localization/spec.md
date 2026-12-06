# Spec Delta

## ADDED Requirements

### Requirement: Venue and registration recommendation text is localized
All new venue labels, map-link text, registration recommendation copy, guest-continuation text, and read-only notice MUST have translations for English, Tamil, Telugu, Kannada, and Malayalam. Venue names, addresses, and landmark text MUST remain unchanged as entered in event configuration.

#### Scenario: Visitor views new copy in English
- **GIVEN** a visitor selects English
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the venue labels read "Venue", "Street address", and "Landmark", the map link reads "Open in Google Maps", the recommendation reads "Recommended: Sign up or sign in first to track your registration status and view event updates." with "Sign up", "Sign in", and "Continue as a guest" actions, and a read-only status view says "For changes to your registration, please contact the organizers. Submitted registration details cannot be edited online."

#### Scenario: Visitor views new copy in Tamil
- **GIVEN** a visitor selects Tamil
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the new labels, recommendation, account and guest actions, and read-only notice appear in Tamil, while the venue name remains "1899 Ballroom & Function Hall (VFW Dumont-Lessard Post 4485)", the address remains "43 High St, Somersworth, NH 03878", and the landmark remains "Located near Somersworth City Hall on High Street"

#### Scenario: Visitor views new copy in Telugu
- **GIVEN** a visitor selects Telugu
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the new labels, recommendation, account and guest actions, and read-only notice appear in Telugu, while the venue name, address, and landmark remain unchanged

#### Scenario: Visitor views new copy in Kannada
- **GIVEN** a visitor selects Kannada
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the new labels, recommendation, account and guest actions, and read-only notice appear in Kannada, while the venue name, address, and landmark remain unchanged

#### Scenario: Visitor views new copy in Malayalam
- **GIVEN** a visitor selects Malayalam
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the new labels, recommendation, account and guest actions, and read-only notice appear in Malayalam, while the venue name, address, and landmark remain unchanged
