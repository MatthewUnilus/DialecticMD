from pathlib import Path
from docx import Document
from docx.shared import Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
R=Path(r'C:\Users\matth\OneDrive\Desktop\bitlinux');F=R/'DialecticMD_FYP_Documentation_Expanded_Draft.docx';D=Document(F)
def left(p):p.alignment=WD_ALIGN_PARAGRAPH.LEFT
def before(ref,text,style='Normal'):
 p=ref.insert_paragraph_before(text,style=style);left(p);return p
def table_before(ref,heads,rows,title):
 t=D.add_table(rows=1,cols=len(heads));t.alignment=WD_TABLE_ALIGNMENT.LEFT
 for j,h in enumerate(heads):t.rows[0].cells[j].text=h
 for row in rows:
  c=t.add_row().cells
  for j,v in enumerate(row):c[j].text=str(v)
 for ri,row in enumerate(t.rows):
  for cell in row.cells:
   for p in cell.paragraphs:left(p)
   if ri==0:
    sh=OxmlElement('w:shd');sh.set(qn('w:fill'),'DCE8EF');cell._tc.get_or_add_tcPr().append(sh)
 p=OxmlElement('w:p');t._tbl.addprevious(p)
 from docx.text.paragraph import Paragraph
 cap=Paragraph(p,D._body);cap.style='Caption';cap.add_run(title);left(cap)
 return t
refs=next(p for p in D.paragraphs if p.text.strip()=='References')
before(refs,'Appendix J: Role-Specific Operating Guide','Heading 1')
guides=[
('J.1 Patient account and appointment','The patient begins from the public sign-in or registration screen and uses an individual account. The patient submits only information about their own visit. Appointment actions show whether the request is awaiting confirmation, confirmed, rescheduled or cancelled. A requested time is not a confirmed appointment until the server commits the change. The patient portal derives the account identity from the active Appwrite session and checks its verified chart link before returning encounter-related information. If the link has been revoked, the next protected request no longer returns chart data. The patient sees content explicitly released for patient viewing and does not see internal tasks, staff access requests, unsigned notes or unverified results. The public health-information page contains general information and is not personalized triage advice.'),
('J.2 Reception intake','Reception searches for a patient within the correct facility using the permitted name or phone search fields. All candidate matches remain visible until the staff member selects the intended record. If no existing candidate is correct, reception creates a new record after the required identity checks. A patient account link is a separate action and requires identity verification; a matching email alone does not link a chart. Reception may book or confirm an appointment, or check a person in as a walk-in. Check-in creates the encounter and triage task in one server transaction. Reception confirms success only after the Function reports a committed response. If a network retry occurs with the same request identifier, the prior operation is returned instead of duplicating the encounter.'),
('J.3 Triage nurse','The nurse opens the queue for the assigned department and claims an awaiting triage task. The system records one active claim; a second worker attempting to claim the same task receives a conflict and must refresh. The assigned nurse reviews the submitted narrative and permitted encounter context, records the clinical assessment and confirms the urgency. The urgency setting in development is synthetic and is not an approved triage protocol. The nurse’s confirmation, author and time are saved as a versioned assessment. Once committed, the triage task completes and consultation work becomes visible according to the configured queue. The nurse can release an uncompleted claim; after release, the former claimant no longer has active-task access.'),
('J.4 Doctor consultation','The doctor opens the consultation queue and claims eligible work. The Function verifies the doctor’s current membership, facility and assignment before returning clinical context. The doctor saves a structured note draft and may create further revisions. Signing is a separate action that creates a final version; edits to signed history are amendments with an explanation. The doctor can place laboratory, medication or admission orders. Placing an order creates receiving-department work and transfers the next action to that team. A doctor reviews a verified final result explicitly; previewing the result does not create an acknowledgement. Before discharge preparation, the doctor reviews current pending tasks, results and supply outcomes.'),
('J.5 Laboratory staff','A laboratory worker opens the assigned department queue and claims a laboratory task. The work item links to the originating doctor’s order and encounter. The worker enters the result as a draft, checks that the intended patient and encounter match, and submits it for verification. Only an eligible verifier can make the result final. The verified result retains its author, verifier and version history. A correction appends a later version rather than erasing the prior verified result. The system returns the final result to the assigned care team. An assigned doctor must open the final result to record acknowledgement; this event does not by itself prove that clinical action was taken.'),
('J.6 Pharmacy staff','A pharmacy worker claims the medicine task and reviews the order and necessary encounter context. The worker records the actual outcome as accepted, dispensed, partially dispensed or unavailable. If the entire request was not supplied, the reason is recorded so the clinical team can see what remains unresolved. Pharmacy staff do not change the doctor’s order or choose a replacement treatment through the application. Task completion records the supply outcome and refreshes the appropriate care-team view. If an action fails before commit, the interface must continue to show the prior state and permit a safe retry.'),
('J.7 Ward staff','Ward staff claim the admission task and review the linked inpatient encounter. The bed board distinguishes available, reserved and occupied assignments. Automatic selection follows the synthetic suitability configuration; it must not be treated as locally approved bed policy. If there is no suitable bed, the ward task remains visible as awaiting bed. An authorized ward worker may move the bed assignment with a reason, and the change updates both bed states and assignment history together. Nurses review the active doctor-authored observation plan and record measurements only for configured measurement types and units. A changed plan revision causes a stale measurement form to be rejected until refreshed. The nurse completes discharge preparation without signing the doctor’s summary.'),
('J.8 Central administrator and department head','A department head submits or reviews a request for staff access within the assigned department. A central administrator verifies the requested role and provisions membership through the staff-management Function. Account approval, membership and private staff profile are coordinated and audited. Partial provisioning errors remain visible for reconciliation and safe retry. Deactivation marks the staff profile inactive; protected Functions check that current status rather than trusting a role cached in the browser. Neither a department-head role nor a central-admin role grants clinical chart access. A user who also provides care must hold a separate clinical role and active assignment.')
]
for h,t in guides:before(refs,h,'Heading 2');before(refs,t)
before(refs,'Appendix K: Department Data and Handoff Summary','Heading 1')
before(refs,'Table 7 summarizes which records each department produces and how the next action moves. “Access” refers to the application’s role and active relationship checks, not to a complete real-world policy for all health records.','Normal')
table_before(refs,['Stage / team','Main records generated','Next responsible team or recipient'],[
('Registration and reception','Patient identity, appointment, check-in and encounter start.','Triage nurse receives an awaiting-triage task.'),('Triage','Assessment, confirmed urgency, authored time and current task state.','Doctor queue receives the next consultation work.'),('Consultation','Versioned note, diagnostic/medication/admission order and handoff.','Laboratory, pharmacy or ward team claims its own task.'),('Laboratory','Draft result, verification record, final result and timestamps.','Assigned doctor reviews final result; acknowledgement is separate.'),('Pharmacy','Claim, supply status and reason for partial/unavailable outcome.','Care team reviews unresolved medication work.'),('Ward','Bed history, observations, nurse checklist and preparation state.','Treating doctor reviews pending work and signs discharge.'),('Discharge','Doctor-authored summary, approval and patient-facing release state.','Patient receives approved content; follow-up scheduling may be separate.'),('System operations','Audit events, command receipts and recipient signal revisions.','Authorized operator reviews operational records under policy.')], 'Table 7. Department-generated records and handoff responsibilities.')
before(refs,'Appendix L: Operational and Recovery Considerations','Heading 1')
for h,t in [
('L.1 Network interruption','The server commit is authoritative. When a request times out, a user should refresh or retry using the same command identifier rather than repeating the action with a new identifier. The interface should not show a completed state until the Function confirms commit. A Realtime gap is recovered through a fresh authorized read after focus, reconnect or session renewal. The prototype’s transactional commands and receipts support safe retry for selected workflows, but no complete offline mode is implemented.'),
('L.2 Account change and session expiry','Realtime subscriptions use the authenticated session that existed when the subscription was created. After logout, account switch or expiry, the client must disconnect subscriptions, clear cached role and encounter state, establish the new session, and subscribe again. The server independently checks current profile and assignment status on each protected request, so a stale screen cannot authorize an action.'),
('L.3 Error states and user recovery','An authorization denial should tell the user that the action is not available, without revealing whether another patient or encounter exists. A claim conflict should return the worker to the updated queue. A stale revision should preserve the user’s unsaved input where possible and provide a controlled refresh path. A transaction error should leave the previous state visible. Internal logs must omit secrets and unnecessary patient text.'),
('L.4 Operational readiness','A production operator would need documented account bootstrap and recovery, environment separation, scoped Function credentials, backup and restore procedures, incident response, monitoring, rate limits and a release process. Those operational controls were not established by the academic prototype and are not implied by Appwrite hosting. Before live use, a responsible institution would also need to approve the clinical workflow, data policy, retention period, role matrix and local operating rules.')
]:before(refs,h,'Heading 2');before(refs,t)
before(refs,'Appendix M: Research and Evaluation Boundaries','Heading 1')
for s in [
'The report distinguishes three evidence classes. First, published sources support general statements about handoffs, crowding, interoperability, authorization and software quality. Second, the original proposal reports questionnaire summaries from 25 medical students. Third, project records document source-code behavior and synthetic development checks. These classes answer different questions and should not be combined into a claim of clinical effectiveness.',
'The questionnaire’s reported 90.9% queue-delay response and 95.5% interest in AI suggestions are reproduced as reported in the proposal. Raw response records, question wording and denominator details were not available for independent verification. The tablet preference is qualitative. The results are descriptive context only; they do not represent patients, all hospital staff or a statistically validated sample.',
'Software acceptance checks show whether the tested code paths enforce specific rules under synthetic conditions. They do not establish that a triage urgency is clinically correct, that a doctor’s note is complete, that a patient will understand an instruction, or that the workflow is acceptable to a care team. Each of those questions requires a separate approved evaluation.',
'The prototype’s known limitations include no AI implementation, no locally approved urgency or bed policy, no external FHIR interface, no formal accessibility study, no production load test and no measured operational outcomes. These limits define the boundary of the project’s conclusions and the work needed before any real-world use.'
]:before(refs,s)
# Add table 7 to the front list of tables, after the existing six entries.
lst=next(p for p in D.paragraphs if p.text.strip()=='Chapter 1: Introduction')
p=lst.insert_paragraph_before('Table 7. Department-generated records and handoff responsibilities.');left(p)
for p in D.paragraphs:left(p)
for t in D.tables:
 t.alignment=WD_TABLE_ALIGNMENT.LEFT
 for row in t.rows:
  for c in row.cells:
   for p in c.paragraphs:left(p)
D.save(F)
words=sum(len(p.text.split()) for p in D.paragraphs)+sum(len(c.text.split()) for t in D.tables for row in t.rows for c in row.cells)
print('saved',F,'words',words,'tables',len(D.tables),'figures',len(D.inline_shapes))

