PROJECT SPECIFICATION SHEET
QR-Based Smart Emergency Medical Response System (EMRS)
Document Version: 1.0

Status: Draft / Ready for Implementation

System Type: Web Application (Mobile-First Responsive + PWA) with QR Generation, Hybrid SOS Dispatch, and Voice Assistance

1. Executive Summary
The QR-Based Smart Emergency Medical Response System (EMRS) enables rapid access to a patient's vital medical information and instant multi-channel emergency notifications during medical incidents. Users register their medical profile and emergency contacts on a web portal and receive a unique downloadable QR code that can be printed on a keychain or wallet card, or set as a phone lockscreen wallpaper.

When an emergency occurs, a bystander scans the QR code using a standard smartphone camera to open a high-visibility emergency view without installing an app. The view displays life-saving details, provides a voice assistant for hands-free listening and commands, offers direct call buttons for emergency contacts, and supports a one-tap SOS alert that sends location data via both online and offline fallback mechanisms.

2. User Roles & Personas
Registered User / Patient: Creates and maintains a personal medical profile, adds emergency contacts, generates and exports QR assets (keychain, wallet card, lockscreen wallpaper), and updates medical records dynamically without changing the QR code.

Bystander / First Responder: Unauthenticated user who scans the QR code during an emergency, views medical alerts, uses the voice assistant, places calls to emergency contacts, and triggers SOS alerts.

Emergency Contact: Family member, guardian, or designated contact who receives SOS alerts (location link or coordinates) and incoming phone calls during an emergency.

3. Functional Specifications
3.1 User Registration & Medical Profile Management
Authentication: Account registration and login via mobile OTP or email/password.

Personal Details: Full name, age, gender, primary phone number, and optional profile photo for visual identification.

Core Medical Details:

Blood group (e.g., A+, A-, B+, B-, AB+, AB-, O+, O-)

Known allergies (medications, food, environmental)

Chronic conditions (e.g., diabetes, hypertension, asthma, epilepsy, cardiac conditions)

Current medications and dosage notes

General medical / emergency instructions (e.g., carries an inhaler or EpiPen)

Emergency Contacts: Support for adding, editing, ordering, and removing multiple emergency contacts (recommended 3 to 5 contacts) with name, relationship, and phone number.

Dynamic Profile Updates: Editing profile details updates the live emergency web page immediately while keeping the user's unique QR identifier unchanged.

3.2 QR Code Generation & Export Templates
Unique Identifier: Each registered user receives a unique non-sequential identifier (such as a UUID) mapped to their profile.

Error Correction: Generate QR codes with High Error Correction (Level H — up to 30% damage tolerance) so codes remain readable despite scratches or wear on keychains and wallets.

Dual-Payload Support:

Primary URL Payload: Points to the live emergency profile route (https://<domain>/sos/<unique_id>).

Offline Fallback Payload: Compact structured plain text / vCard-style summary containing essential fields (Name, Blood Group, Key Allergies, Primary Emergency Contact) so basic scanners can still read critical info when network access is unavailable.

Downloadable Formats:

High-resolution PNG / PDF QR image

Printable Wallet Card layout

Keychain tag template

Mobile Lockscreen Wallpaper template with clear "IN CASE OF EMERGENCY — SCAN QR" labeling

3.3 Bystander Emergency View
Zero-App Access: Opens directly in a mobile browser after scanning with a standard camera or QR scanner.

High-Visibility Layout:

Prominent top banner showing patient name, age, blood group, and critical allergy/condition warnings.

Clear separation between immediate life-saving data and secondary notes.

Large, high-contrast tap targets (minimum 48x48 px) usable under stress.

Direct Calling: Each emergency contact includes a tap-to-call action (tel:<phone_number>) that launches the bystander's native phone dialer with the selected number pre-populated.

3.4 SOS Alert & Hybrid Online / Offline Location System
Location Capture: Attempts to retrieve current latitude, longitude, and accuracy using the browser Geolocation API (navigator.geolocation), with clear handling if location permission is denied or GPS signal is weak.

Online Mode (Internet Available):

Constructs a Google Maps location link ([https://maps.google.com/?q=](https://maps.google.com/?q=)<lat>,<lng>).

Sends automated emergency notifications (SMS and/or messaging API) containing the patient's name, SOS trigger status, timestamp, and map link to all registered emergency contacts, while also displaying a shareable/sendable message option on the bystander screen.

Offline / Low-Connectivity Fallback Mode:

Uses cached Progressive Web App (PWA) assets so the emergency interface still loads locally.

Generates a pre-filled SMS intent (sms:<numbers>?body=<encoded_message>) containing raw GPS coordinates (Lat, Lng) and timestamp so the bystander can send the SMS over cellular network even without mobile data.

Retains tel: links so voice calls can still be placed over cellular service.

3.5 Integrated Voice Assistant
Text-to-Speech (TTS): Reads out critical medical details clearly on demand (and optionally on load with user/bystander trigger), covering name, blood group, severe allergies, chronic conditions, and emergency contact names.

Voice Commands (Speech-to-Text): Supports hands-free commands such as:

"Read medical details" / "Repeat allergies"

"Send SOS" / "Alert emergency contacts"

"Call emergency contact" / "Call [Contact Name]"

Fallback Controls: Visible on-screen buttons for Play/Stop speech, microphone toggle, and manual contact selection in noisy environments or unsupported browsers.

4. Recommended Technical Architecture & Stack
Frontend: React or Next.js (or lightweight HTML5/CSS3/JS) styled mobile-first, configured as a Progressive Web App (PWA) with a service worker for offline asset caching.

Voice Capabilities: Browser Web Speech API (window.speechSynthesis for TTS and SpeechRecognition / webkitSpeechRecognition for voice commands).

Backend API: Node.js (Express / NestJS) or Python (FastAPI / Flask) handling profile CRUD, UUID generation, QR payload creation, and SOS dispatch endpoints.

Database: MongoDB or PostgreSQL storing user accounts, medical profiles, emergency contacts, and SOS event logs.

QR Library: qrcode (Node.js) or qrcode / segno (Python) configured with error correction level H.

SMS / Notification Provider: SMS gateway API (such as Twilio, MSG91, or Fast2SMS) for automated online SMS dispatch.

Hosting & Deployment: HTTPS-enabled web hosting (e.g., Vercel, Render, or cloud VM) — HTTPS is mandatory for camera access, Geolocation API, and Web Speech API in modern browsers.

5. Data Model / Schema Overview
users / medical_profiles
id (UUID, unique public QR key)

full_name (String)

age (Integer)

gender (String)

phone (String)

photo_url (String, optional)

blood_group (String)

allergies (Array of Strings / Text)

chronic_conditions (Array of Strings / Text)

medications (Array of Strings / Text)

medical_notes (Text)

updated_at (Timestamp)

emergency_contacts
contact_id (UUID / ID)

user_id (Foreign Key -> medical_profiles.id)

name (String)

relationship (String)

phone_number (String)

priority_order (Integer)

sos_alerts
alert_id (UUID / ID)

user_id (Foreign Key -> medical_profiles.id)

latitude (Float, nullable)

longitude (Float, nullable)

mode (Enum: online_api, offline_sms_fallback, location_unavailable)

triggered_at (Timestamp)

6. Non-Functional Requirements
Performance: Bystander emergency page should load quickly (target under 2 seconds on standard mobile connections) with minimal bundle size.

Reliability & Resilience: Graceful degradation when GPS permission is denied, internet drops, or speech recognition is unavailable.

Security & Privacy:

Enforce HTTPS across all routes.

Use non-guessable UUIDs rather than sequential numeric IDs (1, 2, 3...).

Encrypt sensitive medical data at rest and restrict profile editing/deletion to authenticated owners.

Avoid exposing unnecessary personal data (such as home address or government IDs) on the public bystander screen.

Usability & Accessibility: High-contrast typography, clear visual hierarchy for critical warnings, and accessible buttons for both touch and voice interaction.

7. End-to-End Execution Flow
Register: Patient signs up, fills medical profile and emergency contacts, and submits.

Generate & Save QR: System creates a unique QR code; patient downloads PNG/PDF/wallpaper and places it on a keychain, wallet, or lockscreen.

Scan in Emergency: Bystander scans QR code -> browser opens /sos/<id>.

Review & Listen: Bystander sees blood group, allergies, and conditions immediately, or uses the voice assistant to hear them read aloud.

Trigger SOS & Call: Bystander taps SOS (or says "Send SOS") to send location to emergency contacts via online alert or offline SMS fallback, and taps Call on an emergency contact to speak directly.