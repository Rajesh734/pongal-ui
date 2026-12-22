# Spec Delta

## ADDED Requirements

### Requirement: Venue and registration interface text is localized
The venue name and note, feedback callout, optional suggestions field, venue labels, registration recommendation copy, guest-continuation text, and read-only notice MUST have translations for English, Tamil, Telugu, Kannada, and Malayalam. Configured street addresses and landmarks MUST remain unchanged as entered.

#### Scenario: Visitor views new copy in English
- **GIVEN** a visitor selects English
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the home page shows the English venue update and feedback callout, and `/register` shows the English optional suggestions field and account recommendation

#### Scenario: Visitor views new copy in Tamil
- **GIVEN** a visitor selects Tamil
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the venue name and note, feedback callout, suggestions field, account recommendation, guest action, and read-only notice appear in Tamil

#### Scenario: Visitor views new copy in Telugu
- **GIVEN** a visitor selects Telugu
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the venue name and note, feedback callout, suggestions field, account recommendation, guest action, and read-only notice appear in Telugu

#### Scenario: Visitor views new copy in Kannada
- **GIVEN** a visitor selects Kannada
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the venue name and note, feedback callout, suggestions field, account recommendation, guest action, and read-only notice appear in Kannada

#### Scenario: Visitor views new copy in Malayalam
- **GIVEN** a visitor selects Malayalam
- **WHEN** the visitor opens the Home page or `/register`
- **THEN** the venue name and note, feedback callout, suggestions field, account recommendation, guest action, and read-only notice appear in Malayalam
