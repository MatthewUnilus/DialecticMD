from pathlib import Path
from docx import Document
from docx.shared import Pt
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
R=Path(r'C:\Users\matth\OneDrive\Desktop\bitlinux')
F=R/'DialecticMD_FYP_Documentation_Expanded_Draft.docx';D=Document(F)
def left(p):p.alignment=WD_ALIGN_PARAGRAPH.LEFT
def before(ref,text,style='Normal'):
 p=ref.insert_paragraph_before(text,style=style);left(p);return p
def addtbl(ref,heads,rows):
 t=D.add_table(rows=1,cols=len(heads));t.alignment=WD_TABLE_ALIGNMENT.LEFT
 for j,h in enumerate(heads):t.rows[0].cells[j].text=h
 for row in rows:
  cells=t.add_row().cells
  for j,v in enumerate(row):cells[j].text=str(v)
 for ri,row in enumerate(t.rows):
  for c in row.cells:
   for p in c.paragraphs:left(p)
   if ri==0:
    sh=OxmlElement('w:shd');sh.set(qn('w:fill'),'DCE8EF');c._tc.get_or_add_tcPr().append(sh)
 ref._p.addprevious(t._tbl)
def find(starts):
 return next(p for p in D.paragraphs if p.text.strip().startswith(starts))
def repl(starts,text):
 p=find(starts);p.text=text;left(p)
# Cover and completed-project tense.
repl('PROJECT PROPOSAL REPORT','FINAL YEAR PROJECT REPORT')
repl('This chapter describes the research methods used or planned','This chapter describes the completed research and development method. Secondary research informed the workflow and safety boundaries. The proposal-reported questionnaire is the only primary research result included; no interviews, direct observations or clinical trials are claimed.')
repl('Secondary research will involve','Secondary research reviewed published and official sources on emergency triage, digital health, clinical decision support, health-data security, ethics and software quality. The purpose was to identify workflow and engineering lessons for the completed prototype.')
for st,tx in [
(chr(0x2022)+' Emergency-triage literature will be reviewed','Emergency-triage literature was reviewed to understand how urgency categories are assigned and why a patient’s clinical risk must take precedence over arrival order. The Emergency Severity Index handbook provided a reference for structured triage thinking (Gilboy et al., 2020).'),
(chr(0x2022)+' Emergency-care systems guidance will be reviewed','Emergency-care guidance was reviewed to understand how timeliness, safety and system capacity relate to crowded emergency settings (World Health Organization, 2019).'),
(chr(0x2022)+' AI and machine-learning literature will be reviewed','AI and machine-learning literature was reviewed to understand possible decision-support benefits and the need for evaluation, transparency and human supervision (Rajkomar, Dean and Kohane, 2019).'),
(chr(0x2022)+' Algorithmic-bias research will be reviewed','Algorithmic-bias research was reviewed to identify risks when data does not represent the population in which a model is used (Obermeyer et al., 2019).'),
(chr(0x2022)+' Existing systems such as Ada Health','Published descriptions of symptom-assessment and clinical-support products were reviewed for patterns such as structured questioning and clinician oversight. Vendor descriptions were not treated as independent evidence of effectiveness.'),
(chr(0x2022)+' Legal and ethical sources will be reviewed','Ethical and privacy guidance informed the report’s limits on consent, confidentiality, access control and sensitive data use. No identifiable patient data was used in development.')
]:repl(st,tx)
# Replace the prospective primary methods section with the actual evidence boundary.
for st,tx in [
('The developer will seek approval from the University','The available project record does not document ethics approval for additional interviews, observations or patient research. This report therefore makes no claims that those activities were conducted.'),
('The developer will also seek permission','No site-specific permission or named healthcare institution is claimed. Any future staff or patient research must first obtain the relevant academic and operational approvals.'),
('Participants will be asked for informed consent','The questionnaire results are included only as described in the original proposal. The underlying participant materials and raw export were unavailable for this revision, so consent details and response-level data could not be independently reviewed.'),
('No patient-identifiable information will be collected','No patient-identifiable information was used in development. Synthetic records were used for technical checks. Any future research involving health information must apply appropriate approval, consent and data-protection controls.'),
('The proposal reports questionnaire feedback','The only primary research evidence used here is the questionnaire summary reported in the proposal. Interviews and direct observation are not claimed.')
]:repl(st,tx)
repl('Each question will have a clear objective','The questionnaire questions addressed reported queue delays, attitudes toward priority suggestions, device preferences and the need for human override. Their findings are summarized in Chapter 5 as proposal-reported. The original raw response file was not available for recalculation.')
repl('From Questionnaire The survey was distributed','The proposal reports that an online questionnaire was distributed to 25 medical students across clinical rotations. The respondent count and percentages are transcribed from that report; raw responses and denominator details were not available for independent verification.')
# Completed implementation scope and truthful feature exclusions.
repl('The system provides a patient portal','The system provides a patient portal for a patient’s own submissions, appointments and information that staff have approved for release.')
repl('Core functions include account access','Core functions include account access, staff access management, patient registration and verified account linking, appointments, walk-in check-in, manually confirmed triage, doctor consultation, laboratory requests and results, pharmacy status, linked inpatient admission, bed assignment, observation plans, ward measurements and discharge preparation.')
repl('Planned or in-progress functions include','The completed prototype also includes bed assignment, doctor-directed observations, ward measurements and discharge preparation. AI-generated triage suggestions, AI consultation summaries, external message delivery, predictive alerts, aggregate operational reporting and a production rollout are not implemented in the verified build.')
repl('AI decision support is a planned feature','The current build has no AI model or provider integration. The agreed design specifies that any future triage suggestion would require nurse confirmation and any generated consultation summary would remain a doctor-reviewed draft. Patient destination recommendations are outside V1.')
repl('Triage staff claim a task, record an assessment','Triage staff claim a task, record an assessment and confirm urgency. The queue uses a synthetic development configuration. No AI recommendations are active.')
repl('The system architecture was therefore planned','The system architecture uses a lightweight React interface, Appwrite authentication and database services, and server Functions for protected workflow operations. This arrangement keeps secrets out of the browser and centralizes access checks.')
repl('The development process was planned in stages','The project used an incremental, slice-based development process. Each slice connected a user action to its screen, data model, server authorization, audit behavior and focused acceptance checks before later workflows were added.')
# Refresh chapter 4 numbering headings from future tense and remove institution typos.
for p in D.paragraphs:
 for r in p.runs:r.text=r.text.replace('the the hospital','the hospital').replace('�','’')
 if p.text.strip()=='Chapter 4: Research Methods':p.text='Chapter 4: Research and Development Methods'
 if p.text.strip()=='4.2 Primary Research Methods and Ethical Considerations':p.text='4.2 Primary research evidence and ethical boundaries'
 if p.text.strip()=='4.3 Questionnaire design and reported data':p.text='4.3 Questionnaire evidence and limitations'
 if p.text.strip()=='6.3 Work in progress and planned features':p.text='6.3 Features outside the verified build'
 if p.text.strip().startswith('Bed reservation and correction, doctor observation plans'):
  p.text='The verified build includes bed reservation and correction, doctor observation plans, ward measurements and discharge preparation. The project does not include AI triage, AI consultation drafts, external message delivery, predictive alerts, aggregate reporting or a production clinical deployment.'
 if p.text.strip().startswith('� Bed, observation and discharge workflows are incomplete'):
  p.text='The development limitations are the absence of clinical validation, independent user evaluation, locally approved urgency and bed rules, AI implementation, production rollout, final follow-up scheduling and measured operational outcomes.'
 if p.text.strip().startswith('The implementation has been accepted through synthetic workflows'):
  p.text='The completed academic prototype was evaluated through synthetic development workflows. Hosted authenticated acceptance for every role and clinical validation were outside the available evidence.'
 if p.text.strip().startswith('The target readers for this proposal will include'):
  p.text='The target readers are the project supervisor, academic assessors, hospital administrators, clinical staff and information-systems stakeholders who need to understand the design, implementation and limits of the completed prototype.'
 if p.text.startswith('The main challenge will be that triage staff'):
  p.text=p.text.replace('will be','is').replace('will have to','must').replace('will depend','depends').replace('will affect','affects')
 if p.text.startswith('A second challenge will be'):
  p.text=p.text.replace('will be','is').replace('will arrive','may arrive').replace('will need','needs')
 if p.text.startswith('These problems will be encountered'):
  p.text=p.text.replace('will be encountered','can occur').replace('will arrive','arrive').replace('will lack','lacks')
 if p.text.startswith('There will be reason to believe'):
  p.text=p.text.replace('There will be reason to believe','Research provides a basis for considering').replace('can assist this process because','may assist the process because').replace('have shown','describe').replace('will be grouped','can be grouped')
 if p.text.startswith('The development process was planned'):
  p.text='The development process used incremental slices to implement, review and accept workflow behavior using synthetic data.'
# Rename proposal-era problem headings and remove first-person/future claims in benefits.
for p in D.paragraphs:
 if p.text.strip()=='2.1 What will be the issue at hand?':p.text='2.1 The issue addressed'
 if p.text.strip()=='2.2 What will be the main challenge faced?':p.text='2.2 Main workflow challenges'
 if p.text.strip()=='2.3 When will they encounter such problems?':p.text='2.3 Conditions that increase workflow pressure'
 if p.text.startswith('� It will improve documentation'):p.text='Structured triage records support consistent review of recorded symptoms and observations; this benefit was not measured with clinical users.'
 if p.text.startswith('� It will support reporting'):p.text='Structured workflow records can support future operational reporting after governance and retention rules are approved; aggregate reporting is not present in the verified build.'
 if p.text.startswith('� It will improve confidence'):p.text='A clear queue and recorded rationale may support staff understanding; this outcome has not been measured.'
 if p.text.startswith('� It will improve patient trust'):p.text='Visible status and approved patient-facing instructions may improve transparency; no patient trust study was conducted.'
 if p.text.startswith('The system records nurse-confirmed triage urgency and task ownership across departments. AI triage'):
  p.text='The system records nurse-confirmed triage urgency and task ownership across departments. AI triage and consultation-summary functions are not present in the verified application.'
 if p.text.startswith('The project has produced a working prototype'):
  p.text='The project produced and evaluated the DialecticMD patient-flow and care-coordination prototype using synthetic workflows. Project records document access checks, audit events, task claims, handoffs, versioned records and retry handling. The system has not demonstrated reduced delays or improved clinical outcomes.'
# Add longer department-by-department design and operator guidance.
ch8=next(p for p in D.paragraphs if p.text.strip()=='Chapter 8: Critical Evaluation')
for s in [
'Reception produces identity, appointment and arrival data. This data establishes who is seeking care and when the encounter begins. Reception does not decide clinical urgency. The intake Function validates appointment state and patient identity, creates an encounter and triage task together, and records an audit event. If the same check-in is retried, the idempotency receipt prevents a second encounter.',
'Triage produces a nurse-authored assessment and confirmed urgency. The original patient narrative and the clinical assessment have different authors and should remain distinguishable. The nurse queue uses urgency first and configured timing as a tie-breaker. The software does not decide the urgency and does not automatically direct the patient to another service.',
'Consultation produces a structured clinical note, diagnosis/assessment narrative, treatment plan and orders. A saved draft can be revised by an assigned doctor. Signing produces a stable final version. An order is a request for work; it does not itself prove that the requested test or treatment occurred. The receiving task records progress and completion.',
'Laboratory work produces a draft result and then, after verification, a final result. The record includes its order and encounter relationship, the worker who entered it and the authorized verifier. A doctor acknowledgement captures explicit opening of the final result. The system does not infer interpretation, diagnosis or treatment from the value.',
'Pharmacy work produces an operational supply outcome. Accepted, dispensed, partially dispensed and unavailable states are distinguishable because a medicine order may not be fully supplied. The application records the exception and hands unresolved work back to the care team; it does not select a substitute medicine.',
'Inpatient work produces a linked encounter, ward assignment, bed history, observation plan, measurements and discharge preparation. The treating doctor owns the observation instructions and final discharge authorization. Ward staff own the measurement and checklist actions assigned to them. A move or amendment retains its previous version and reason.',
'Patient-facing work is a separate publication boundary. Patients can view their own appointments and submissions, along with content explicitly released for them. A staff-authored draft, an unverified laboratory result or an internal handoff is not automatically published. The portal’s active account link is checked on every request.',
'Operational administration produces access-request, membership and deactivation records. A department head requests a role; central administration provisions or removes that access. Because administrative responsibilities do not imply clinical care, a user must hold a separate active care assignment before opening an encounter.'
]:before(ch8,s)
# Add appendix material before references to improve completeness without padding.
refs=next(p for p in D.paragraphs if p.text.strip()=='References')
before(refs,'Appendix G: Department Workflow and Record Responsibilities','Heading 1')
for head,body in [
('G.1 Reception','Reception creates or confirms the patient identity, records appointment state and arrival, and starts the encounter. Reception may view the minimum information needed to prevent a duplicate registration and direct the intake task. The system audits identity searches and changes. Reception never confirms triage urgency or signs clinical notes.'),
('G.2 Triage','The nurse receives a task from the common arrival queue, claims it and records an assessment. The urgency is confirmed manually before the consultation queue uses it. The claim determines the current work owner. Release or deactivation ends the active assignment and blocks later detail access.'),
('G.3 Consultation','The doctor reviews assigned encounter context, enters a note and signs the final clinical statement. The doctor may create laboratory, medication or admission orders. Those commands also create downstream department tasks and handoffs so the next action has a visible owner.'),
('G.4 Laboratory','Laboratory staff view assigned laboratory requests, claim work, enter result content and use a separate verification action. The verification step gives the result a final state. The doctor then opens the final result and a separate acknowledgement record is created.'),
('G.5 Pharmacy','Pharmacy staff claim medication requests and record what was supplied. Partial or unavailable supply includes a reason, so the care team can see that the order did not complete as expected. The supply record is not a substitute for a doctor’s treatment decision.'),
('G.6 Ward','Ward staff receive admission tasks, claim the work and use the ward workspace to review bed assignment and current observation instructions. Nurses record only measurements specified in the active doctor plan. The nurse checklist prepares discharge but does not sign the doctor’s summary.'),
('G.7 Patient portal','The patient submits information, manages appointments and views only the patient’s own content made available through an active verified link. Realtime updates trigger a server-authorized refetch. The portal does not receive internal queue or draft clinical information.'),
('G.8 Administration','The central administrator reviews staff access requests and membership changes. Department heads can request access for their units. Every protected operation checks the current membership and active profile; removing access blocks subsequent requests.')
]:before(refs,head,'Heading 2');before(refs,body)
before(refs,'Appendix H: Data Security and Privacy Review','Heading 1')
for s in [
'Confidentiality is supported through private TablesDB tables, row security, minimal Function responses and assignment-aware checks. Authorization is performed on the server for every protected read or write. OWASP recommends least privilege, deny-by-default behavior and checking permissions on every request (OWASP, n.d.). The implementation follows these principles in its workflow Functions; a separate independent security assessment has not been completed.',
'Integrity is supported by transaction boundaries, stable command identifiers, uniqueness indexes and append-only clinical versions. A transaction groups related changes so a task cannot be committed without its handoff or audit event in the exercised command. A command receipt makes the same request safe to retry and refuses reuse with different content.',
'Accountability is supported by audit events for sensitive views and changes. Audit data should have restricted access and a defined retention schedule. It should record enough context to review an event while avoiding unnecessary duplication of clinical narrative. Operational review of audit history requires a designated purpose and authorized role.',
'Availability and recovery depend on managed service availability, network connectivity, backups and operational procedures. The academic prototype does not have a documented disaster recovery exercise or production service-level target. A live implementation needs tested restore procedures, incident handling, monitoring and staff guidance for network interruption.',
'Data minimization is applied by returning bounded search results and role-relevant encounter details. Patient identity matching is confirmed by reception rather than automated. The development environment uses synthetic records. Test credentials and project secrets must remain outside browser bundles, logs and report appendices.',
'Privacy controls in software do not by themselves establish legal compliance. A deployment would require a jurisdiction-specific review of lawful basis, consent, retention, data subject rights, cross-border hosting, breach response, processor agreements and institutional governance.'
]:before(refs,s)
before(refs,'Appendix I: Expanded Test Execution Notes','Heading 1')
for s in [
'For an authorization denial test, create two synthetic staff users with different department roles and one encounter assigned to only one user. Sign in as the ineligible user and call the protected route directly, bypassing the interface. The expected outcome is a denial with no clinical fields in the response. Repeat after ending the eligible user’s assignment to confirm that access is rechecked rather than cached as permanent.',
'For idempotency, send the same command name, actor and request identifier twice with identical input. Confirm that the second response refers to the same operation and that the row counts for encounter, task, order and receipt do not increase. Then reuse that identifier with a changed payload; the Function should reject the request and leave the original records unchanged.',
'For a claim conflict, arrange two eligible workers to claim one unassigned task as close together as the test harness allows. Confirm that only one active assignment exists, the task has one owner, and the losing response indicates that the task has already been claimed. Verify that the losing user cannot subsequently read the claimed encounter detail.',
'For a version conflict, load a draft note or observation plan at revision N in two sessions. Save a revision in the first session, then submit the second session’s stale revision. Confirm a conflict response, retain the first committed version and show a refresh path to the second user.',
'For a transactional rollback, configure the local test double to reject an audit write after the command has staged its other related rows. Confirm that the whole operation is rolled back and that no success state is shown to the browser. This remains a local simulation unless the same failure mode is safely exercised in a hosted test environment.',
'For a patient publication boundary, create a staff-only draft and a final approved patient-facing record for synthetic accounts. Request the portal response as the linked patient and verify that only the approved content is present. Repeat using an unrelated patient account and after revoking the original link.',
'These procedures describe repeatable acceptance evidence but do not replace formal test records signed by independent testers. Before submission, the project owner should retain screenshots or logs from the executed synthetic tests and ensure no credentials, real patient identifiers or private secrets are visible.'
]:before(refs,s)
# Rebuild the list of figures and list of tables in ascending order and caption every table.
names=['Queue delays reported by survey respondents','Attitude toward AI-generated priority suggestions as reported in the proposal','Qualitative device preference reported in the proposal','Application architecture','Patient journey and department handoffs','User roles and responsibility boundaries','Protected data flow','Core encounter data model','Server-side authorization decision path','Role-specific workspace map','Security and integrity controls','Laboratory order and result sequence','Admission and bed reservation','Discharge responsibilities']
lo=next(i for i,p in enumerate(D.paragraphs) if p.text.strip()=='List of Figures')
lt=next(p for p in D.paragraphs if p.text.strip()=='List of Tables')
for p in list(D.paragraphs[lo+1:next(i for i,p in enumerate(D.paragraphs) if p.text.strip()=='List of Tables')]):p._element.getparent().remove(p._element)
lt=next(p for p in D.paragraphs if p.text.strip()=='List of Tables')
# Insertion before a fixed paragraph preserves the iteration order.
for n,name in enumerate(names,1):
 p=lt.insert_paragraph_before(f'Figure {n}. {name}.');left(p)
table_names=['Functional and quality requirements','Representative synthetic acceptance checks','Core data dictionary and access boundaries','Requirements traceability matrix','Expanded acceptance scenario matrix','Project glossary']
for n,name in enumerate(table_names,1):
 p=next(x for x in D.paragraphs if x.text.strip()=='Chapter 1: Introduction').insert_paragraph_before(f'Table {n}. {name}.');left(p)
# Insert table captions before the six actual tables in document order.
for n,t in enumerate(D.tables,1):
 title=table_names[n-1] if n<=len(table_names) else 'System table'
 p=OxmlElement('w:p');t._tbl.addprevious(p)
 from docx.text.paragraph import Paragraph
 cp=Paragraph(p,D._body);cp.style='Caption';cp.add_run(f'Table {n}. {title}.');left(cp)
# left alignment and save
for p in D.paragraphs:left(p)
for t in D.tables:
 t.alignment=WD_TABLE_ALIGNMENT.LEFT
 for row in t.rows:
  for c in row.cells:
   for p in c.paragraphs:left(p)
D.core_properties.title='Development of DialecticMD: Hospital Patient Flow and Care Coordination'
D.save(F)
words=sum(len(p.text.split()) for p in D.paragraphs)+sum(len(c.text.split()) for t in D.tables for row in t.rows for c in row.cells)
print('saved',F,'words',words,'bytes',F.stat().st_size,'images',len(D.inline_shapes),'tables',len(D.tables),'paragraphs',len(D.paragraphs))

