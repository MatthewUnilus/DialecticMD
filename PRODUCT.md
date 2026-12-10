# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Patients use the portal to submit visit details, see their appointments and care stage, and read released instructions and finalized follow-up information. Hospital staff use the system across reception, triage, consultation, laboratory, pharmacy, and ward care.

## Product Purpose

DialecticMD supports a hospital visit from intake through discharge. A shared encounter and department work queues help staff coordinate patient care and recorded handoffs. Success means the right team can see and act on the information needed for its part of the encounter while patient and staff access stays appropriately limited.

## Capabilities and Constraints

The V1 workflow merges appointment and walk-in intake, records nurse-confirmed triage urgency, supports consultation, laboratory and pharmacy tasks, inpatient admission, ward observations, discharge and follow-up. Patients see their own appointments, submissions, care stage, released instructions, and finalized discharge/follow-up information. Staff accounts and roles are centrally managed; patient sign-up does not grant staff roles. English text entry only. General health information provides no personalized destination recommendation. AI may suggest triage urgency for nurse confirmation and draft consultation summaries for doctor review and signature. Clinical views and changes are audited. Appwrite provides data, authentication, functions, and live updates.

Product terminology: an **encounter** is one visit or admission episode; a **handoff** records transfer of the next action and its responsible team.

## Evidence on Hand

The confirmed V1 workflow and decisions are recorded in `docs/triageassist-v1-workflow-design.md`. The screen, data, access, and Appwrite plan is in `backend.md`. No deployed clinical workflow or hospital-specific validation is established yet; do not present the design as an existing implementation.

## Product Principles

- Keep one linked encounter for each visit or admission.
- Transfer responsibility with a recorded order or referral and visible department work.
- Give staff access according to role and active care relationship.
- Keep clinical decisions with clinicians; AI output is reviewed before it takes effect or reaches patients.
- Show patients only their own information that staff have released for them.

## Accessibility & Inclusion

V1 uses English text entry and excludes voice input and translation. Interfaces still need readable text, keyboard access, clear labels, and clear status states.
