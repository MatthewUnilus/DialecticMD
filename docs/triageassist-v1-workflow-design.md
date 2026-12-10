# TriageAssist V1: Hospital Workflow and Data Handoffs

## Summary

TriageAssist V1 uses one linked patient chart with a separate encounter for each visit or admission. Reception combines appointments and walk-ins in one intake flow; triage prioritizes by urgency, and orders create visible department work. Doctors, lab staff, pharmacists, ward staff, and reception record their work in the encounter, with access tied to role and active care assignment. The interview narrowed the prior MVP to English text entry, no voice input, and general health information without patient destination recommendations. AI triage urgency is confirmed by a nurse. AI consultation summaries are saved as drafts visible to the care team and must be signed by a doctor before being shown to patients. The intake-to-discharge flow is shown in [the workflow diagram](triageassist-v1-workflow-design-visual.html).

## Terms

- **Encounter** — A visit or admission episode that groups the care, tasks, and records created for that episode. Avoid: “patient record,” “case.”
- **Handoff** — A recorded transfer of the next action and its responsible team from one department to another. Avoid: “routing.”

## Why

The project needs to extend from triage to a system used across the hospital, from patient intake through consultation, laboratory work, pharmacy, inpatient care, and discharge. The aim is to understand what each department records, who can use that information, and how responsibility moves when a patient or task crosses departments.

## Locked decisions

### Q1. Organize each visit or admission as an encounter

**Decision: Create a separate encounter for each visit or admission, linked to the patient's longer-term chart.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| **A. Separate encounter per visit/admission, linked to patient history** | good | good | mixed | good |
| B. One continuous record divided by dates and departments | mixed | poor | poor | good |
| C. Separate encounter at every department, linked together | mixed | mixed | mixed | mixed |

A shared encounter lets departments coordinate one episode while preserving history. Its weakest axis is risk: staff must select the right active encounter. B makes episode boundaries and responsibilities harder to follow. C fragments the same visit across departments and adds linking work.

### Q2. Transfer responsibility when an order is placed

**Decision: Responsibility transfers when the sending team places an order or referral.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| A. Sending team remains responsible until receiving team accepts | mixed | good | good | mixed |
| **B. Transfer on order or referral** | good | mixed | poor | good |
| C. Both teams share responsibility until completion/discharge | mixed | mixed | mixed | mixed |

The choice avoids a separate acceptance action, but it can leave an order without an individual acting on it. The shared department queue, task claiming, and overdue-task alerts are the safeguards chosen elsewhere in this design. A adds a handoff step; C leaves ownership ambiguous.

### Q3. Limit staff access by role and active care relationship

**Decision: Access follows staff role and active care relationship; access is logged.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| A. Any signed-in staff member reads the full chart | good | mixed | poor | good |
| **B. Role plus active care relationship and audit log** | mixed | good | good | mixed |
| C. Department-only records unless manually shared | poor | mixed | mixed | poor |

This supports cross-department care while limiting access to staff involved in the encounter. Its weakest axis is user experience: access must follow assignment and task claiming promptly. A grants too much routine access; C creates barriers to shared care.

### Q4. Order the unified queue by urgency, then timing

**Decision: Triage urgency comes first; appointment time and arrival time break ties within an urgency level.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| **A. Urgency, then appointment time and arrival time** | good | good | good | mixed |
| B. Arrival time only | mixed | mixed | poor | good |
| C. Scheduled appointments before walk-ins | good | mixed | poor | good |

This was best on every axis except cost: staff need to keep triage and appointment data current. B ignores urgency, while C can delay a higher-risk walk-in.

### Q7. Match patients using name and phone search

**Decision: Reception searches by name and phone number and selects the closest match.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| A. Search identifiers, confirm demographics, then use/create a facility ID | mixed | good | good | mixed |
| **B. Search name and phone; reception selects the closest match** | good | mixed | poor | good |
| C. Register everyone as new and merge duplicates later | mixed | poor | poor | poor |

The selected flow is quicker for reception, but its weakest axis is risk: similar names or changed phone numbers can attach an encounter to the wrong chart or create duplicates. A is safer but adds intake steps; C intentionally creates duplicates that are difficult to reconcile.

### Q8. Require nurse confirmation of AI triage urgency

**Decision: AI structures the complaint and suggests urgency; the nurse confirms or changes it before queue placement.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| **A. AI suggests urgency; nurse confirms/changes before queue** | good | good | good | mixed |
| B. AI structures complaint; nurse sets urgency without AI suggestion | mixed | good | good | good |
| C. AI urgency enters queue automatically; nurse confirms destination | good | mixed | poor | mixed |

The selected workflow keeps the queue decision with the nurse while using AI to organize the complaint. Its weakest axis is cost: the model must respond quickly and fit into the triage workflow. B is safer but uses less of the approved AI prioritization feature; C lets an unconfirmed score change queue order.

### Q9. Use free-text lab and medication orders

**Decision: Doctors enter lab and medication requests as free text for receiving staff to interpret.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| A. Structured order lists with a free-text fallback | mixed | good | good | mixed |
| **B. Free-text orders; receiving staff interpret them** | good | poor | poor | good |
| C. Structured lists only; missing items require administrator help | poor | good | good | mixed |

This reduces the doctor's entry work, but its weakest axis is risk: a lab or pharmacy staff member may misunderstand an incomplete or ambiguous request. A improves consistency but requires maintained catalogs; C can block care when an item is missing.

### Q12. Let doctors set the ward observation plan

**Decision: Nurses follow doctors' orders for which observations to perform.** The response was: “I THINK NURSES SHOULD FOLLOW DOCTOR ORDERS.” Q13 separately settles the data-entry format.

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| A. Structured measurements with time/author, optional note, and review flag | mixed | good | good | mixed |
| B. Free-text nursing notes | good | poor | poor | good |
| C. Capture from connected bedside devices | good | mixed | mixed | poor |
| **Custom: Doctors set the observation plan; nurses follow their orders** | — | — | — | — |

The custom response establishes who directs monitoring. The original options were about data capture; the separate Q13 decision selects structured measurement entry. Ratings are shown only for the original options; no ratings were assigned to the custom response.

### Q14. Limit patient self-triage to general health information

**Decision: Patient self-triage gives general information only and does not recommend a destination.** Q16 confirmed removing destination recommendations from V1.

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| A. Clinician-approved pathways route low-acuity patients and check warning signs | mixed | good | good | mixed |
| B. AI generates a destination and instructions from free text | good | mixed | poor | mixed |
| **C. General information only; no destination routing** | poor | good | mixed | good |

This narrows the earlier agreed care-navigation scope. Its weakest axis is user experience: patients must decide which service fits. A needs approved and maintained pathways; B risks inconsistent or unsafe generated advice.

### Q16. Remove patient destination recommendations from V1

**Decision: Change V1 to general health information only; remove destination recommendations.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| A. Keep clinician-approved pathways to suitable care options | good | good | good | mixed |
| **B. General health information only; no destination recommendations** | mixed | good | good | good |

This explicitly confirms the scope change from the previously agreed MVP. B is best on every axis for the selected narrower scope; A preserves navigation but requires local clinical review and pathway maintenance.

### Q18. Use a structured consultation note with clinician review

**Decision: Use sections for complaint, findings, assessment, and plan, with narrative fields and clinician review of any AI draft.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| **A. Structured sections, narrative fields, clinician-reviewed AI draft** | mixed | good | good | mixed |
| B. One free-text note | good | mixed | mixed | good |
| C. Fixed fields only, no narrative note | poor | mixed | mixed | poor |

A makes the consultation easier to follow across handoffs while preserving narrative context. Its weakest axis is cost: note sections must be useful without slowing doctors down. B gives less structure to later readers; C can make unusual consultations hard to document.

### Q20. Create a linked inpatient encounter when the doctor orders admission

**Decision: The admission order creates a new linked inpatient encounter and a ward task; ward responsibility starts when the order is placed.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| **A. New linked inpatient encounter and immediate ward task/ownership** | good | good | good | mixed |
| B. Keep outpatient encounter active until a bed is assigned, then convert it | mixed | mixed | mixed | good |
| C. Wait for admissions staff to create an encounter after ward arrival | poor | mixed | poor | good |

A matches the selected encounter and handoff rules. Its weakest axis is cost: the system must create the linked encounter and task together. B blurs the episode boundary; C delays the ward's visibility of an admission.

### Q21. Keep patient portal access to patient-facing information

**Decision: Patients see appointments, their submitted details, care instructions, and finalized discharge/follow-up information; clinical notes stay clinician-authored.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| **A. Appointments, submitted details, instructions, finalized discharge/follow-up** | good | good | good | mixed |
| B. All encounter notes and results as soon as staff enter them | good | mixed | poor | mixed |
| C. Appointments only; no encounter information | poor | good | good | good |

A gives patients useful visit information and follow-up without exposing unreviewed staff content. Its weakest axis is cost: staff must keep the patient-facing discharge information current. B exposes drafts and C withholds useful information.

### Q28. Remove voice-to-text from V1

**Decision: No voice input in V1; patient intake uses text entry.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| A. Keep optional voice-to-text with patient review before submission | good | good | good | mixed |
| **B. Remove voice-to-text; keep text entry only** | mixed | good | good | good |

This confirms the accessibility scope change from the earlier MVP and lecturer feedback. B is best on every axis for the selected V1 boundary; A supports more users but requires speech input and transcript review.

### Q29. Save AI summaries as drafts visible to the care team

**Decision: Save the AI summary immediately as a clearly marked draft visible to the care team, but hide it from the patient portal until the doctor signs it.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| A. Visible only to author until doctor signs | mixed | good | good | mixed |
| **B. Draft visible to care team; not patient-facing until signed** | good | mixed | mixed | good |
| C. Treat it as signed immediately and amend later | good | poor | poor | good |

B makes the draft useful to other assigned staff while keeping it out of patient-facing content. Its weakest axis is risk: every reader needs to recognize the draft label. A limits usefulness; C treats unreviewed AI text as final.

### Q31. Limit administrators to operational information unless assigned to care

**Decision: Administrators manage accounts and see aggregate operational reports; clinical records open only when they are assigned to a care team.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| **A. Accounts and aggregate reports; clinical access only by assignment** | mixed | good | good | mixed |
| B. Administrators read any chart by default | good | mixed | poor | good |
| C. Administrators cannot see reports or clinical data | poor | mixed | good | mixed |

A gives administrators the access needed for system operations while protecting clinical records. Its weakest axis is user experience: an administrator who also provides care needs a separate assigned role. B gives too much routine access; C blocks needed operational reporting.

### Q32. Centralize staff account creation and deactivation

**Decision: A central administrator creates and deactivates accounts; department heads request access and confirm the role needed.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| **A. Central account owner, with department requests and role confirmation** | mixed | good | good | mixed |
| B. Department heads manage accounts for their own staff | good | mixed | mixed | good |
| C. Staff self-register and choose their role | good | poor | poor | good |

A keeps role assignment and deactivation consistent. Its weakest axis is user experience: requests can wait on the administrator, so the workflow needs a clear request queue. B splits responsibility; C lets users choose their own access.

### Q33. Audit record views and changes across the encounter

**Decision: Record clinical record views, edits, orders, results, and handoffs with staff identity, time, encounter, and action.**

| Option | User experience | Technical correctness | Risk | Cost |
|---|---|---|---|---|
| **A. Log views and changes with identity, time, encounter, and action** | mixed | good | good | mixed |
| B. Log edits and orders but not record views | good | mixed | mixed | good |
| C. Log sign-ins only | good | poor | poor | good |

A supports review of who accessed or changed encounter information. Its weakest axis is cost: the history grows over time and needs protected storage and a designated review process. B cannot show who viewed a chart; C cannot explain activity within an encounter.

## Routine choices

- **Q5 — Lab results:** Lab staff enter results; an authorized lab staff member verifies them before they become final for the care team.
- **Q6 — Discharge:** The ward nurse completes the discharge checklist; the treating doctor signs the summary after reviewing follow-up plans and pending results. The system flags unfinished items.
- **Q10 — Result acknowledgement:** Opening a final result automatically marks it acknowledged. This is faster, but does not prove the clinician reviewed or acted on it.
- **Q11 — Pharmacy:** The pharmacist records accepted, dispensed, partially dispensed, or unavailable, with a reason when not fully dispensed.
- **Q13 — Ward observations:** Nurses enter doctor-ordered observations as structured measurements with time and author, with an optional note.
- **Q15 — Patient queue view:** The portal shows the patient's care stage and an approximate wait range.
- **Q17 — Department work:** Orders enter a shared department queue; an authorized staff member claims the task before starting work.
- **Q19 — Bed assignment:** The system assigns a suitable available bed automatically; authorized staff may change it.
- **Q22 — Arrival:** Reception searches/registers the patient, checks them in as scheduled or walk-in, and sends both into the same encounter and triage queue.
- **Q23 — Follow-up:** The doctor records the need and timing; reception schedules it and sends confirmation.
- **Q24 — Launch language:** English only for V1.
- **Q25 — Voice entry:** No voice input in V1. This is confirmed by durable Q28.
- **Q26 — AI summary persistence:** Save the summary automatically; durable Q29 defines it as a care-team-visible draft until signed and not visible in the patient portal.
- **Q27 — Operational alerts:** Include alerts for patients approaching a configured wait threshold and orders/results/follow-up tasks that remain unclaimed or unreviewed past their configured time. Predictive overcrowding and staffing forecasts are not selected.
- **Q30 — Staff access timing:** Staff gain encounter access when assigned to or claiming a task; access is logged and ends when they leave the care team.

## Verified facts

Workspace inspection found no existing app or project documents to verify current behavior. This document records the target design from the interview and prior conversation; it is not a description of an existing implementation.

## Risks

- Searching only by name and phone makes reception quicker but increases the chance of duplicate or mismatched patient records.
- Responsibility transfers when an order is placed. A task could wait without an individual acting on it; the shared queues, task claiming, and overdue alerts must work reliably.
- Free-text lab and medication orders are faster to enter but can be misread by receiving staff.
- Automatically acknowledging a lab result when opened can be mistaken for a confirmed clinical review or follow-up action.
- AI summaries are visible to the care team before a doctor signs them; draft labeling must remain clear, and the patient portal must keep them hidden until signed.
- Automatic bed assignment depends on current and accurate bed availability; staff need a correction path.
- English-only text entry and removal of voice-to-text reduce accessibility and language coverage compared with the prior MVP baseline.
- Removing patient destination recommendations changes the earlier care-navigation scope and does not implement the lecturer's proposed low-acuity routing in V1.
- Role-based access, task assignment, removal from the care team, and audit logging must stay synchronized to avoid either unnecessary exposure or blocked care.
- Hospital-specific workflows and patient accessibility needs still require validation with local staff and patients.

## Deferred

No interview questions were deferred. Validation of hospital workflows, English-language suitability, patient identity matching, bed assignment rules, and alert thresholds remains a pre-implementation task.

## Open threads

No discussion threads remain unresolved.
