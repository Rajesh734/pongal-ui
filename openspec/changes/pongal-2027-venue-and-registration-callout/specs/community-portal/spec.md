# Spec Delta

## MODIFIED Requirements

### Requirement: Home is the public landing page
The root route SHALL render the Pongal event Home page with event details and a prominent registration action. The event date and final agenda MUST come from organizer-approved event information.

#### Scenario: Visitor opens the site root
- **WHEN** a visitor opens `/`
- **THEN** the Home page is shown with event details and a "Register" link to `/register`

#### Scenario: Final event details are not yet provided
- **WHEN** the event date or agenda has not been approved
- **THEN** the page does not present prior-year flyer details as confirmed 2027 information

#### Scenario: Visitor views the confirmed venue
- **WHEN** a visitor opens `/` for Pongal 2027
- **THEN** the "Event Agenda" venue card shows "1899 Ballroom & Function Hall (VFW Dumont-Lessard Post 4485)", "43 High St, Somersworth, NH 03878", and "Located near Somersworth City Hall on High Street", includes an "Open in Google Maps" link for the street address, and does not show "Venue details coming soon."
