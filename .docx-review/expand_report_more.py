from pathlib import Path
from docx import Document
from docx.shared import Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from PIL import Image,ImageDraw,ImageFont
import textwrap
R=Path(r'C:\Users\matth\OneDrive\Desktop\bitlinux')
F=R/'DialecticMD_FYP_Documentation_Expanded_Draft.docx'
A=R/'.docx-review'/'dialecticmd-figures'
try: f=ImageFont.truetype(r'C:\Windows\Fonts\arial.ttf',28); b=ImageFont.truetype(r'C:\Windows\Fonts\arialbd.ttf',35)
except: f=b=ImageFont.load_default()
def chart(name,title,lines):
 im=Image.new('RGB',(1500,760),'white');d=ImageDraw.Draw(im);d.text((50,35),title,font=b,fill='#18354b')
 for i,s in enumerate(lines):
  y=180+i*155; d.rounded_rectangle((70,y,1430,y+105),radius=15,fill='#eaf3f7',outline='#4f8095',width=3)
  d.text((100,y+28),s,font=f,fill='#18354b')
 im.save(A/name,dpi=(180,180))
chart('survey1.png','Proposal-Reported Survey Finding: Queue Delays',['90.9%+ reported seeing triage bottlenecks every shift.','Respondent group and denominator require verification from raw survey export.'])
chart('survey2.png','Proposal-Reported Survey Finding: AI Suggestion Attitude',['About 95.5% reported willingness to use a generated priority suggestion.','This is a stated preference, not an accuracy or safety evaluation.'])
chart('survey3.png','Proposal-Reported Survey Finding: Hardware Preference',['Tablets were described as the preferred device.','The available report did not provide a verified percentage or response export.'])
D=Document(F)
def left(p):p.alignment=WD_ALIGN_PARAGRAPH.LEFT
def before(ref,text,style='Normal'):
 p=ref.insert_paragraph_before(text,style=style);left(p);return p
def table_before(ref,heads,rows):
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
def picture_before(ref,path,caption):
 p=ref.insert_paragraph_before();left(p);p.add_run().add_picture(str(path),width=Inches(6.0))
 c=before(ref,caption,'Caption')
# Replace three empty Figure placeholder lines with visible proposal-reported graphics.
for ix,path in enumerate(['survey1.png','survey2.png','survey3.png'],1):
 cap=next(p for p in D.paragraphs if p.text.strip().startswith(f'Figure {ix}:'))
 picture_before(cap,A/path,f'Figure {ix}. Proposal-reported questionnaire theme {ix}; raw survey records were unavailable for verification.')
# Remove the empty literal Figure paragraphs after the original figure captions.
for p in list(D.paragraphs):
 if p.text.strip()=='Figure':p._element.getparent().remove(p._element)
# Normalize all figure captions sequentially by order of document occurrence.
caps=[p for p in D.paragraphs if p.text.strip().startswith('Figure ') and '.' in p.text]
names=['Queue delays reported by survey respondents','Attitude toward AI-generated priority suggestions as reported in the proposal','Qualitative device preference reported in the proposal','Application architecture','Patient journey and department handoffs','User roles and responsibility boundaries','Protected data flow','Core encounter data model','Server-side authorization decision path','Role-specific workspace map','Security and integrity controls','Laboratory order and result sequence','Admission and bed reservation','Discharge responsibilities']
for n,p in enumerate(caps,1):p.text=f'Figure {n}. {names[n-1] if n<=len(names) else p.text.split(".",1)[-1].strip()}'
# Rewrite list of figures at the front to match actual graphics.
lo=next(i for i,p in enumerate(D.paragraphs) if p.text.strip()=='List of Figures')
hi=next(i for i,p in enumerate(D.paragraphs) if p.text.strip().startswith('Chapter 1:'))
for p in list(D.paragraphs[lo+1:hi]):p._element.getparent().remove(p._element)
lst=before(next(p for p in D.paragraphs if p.text.strip().startswith('Chapter 1:')),'List of Tables','Heading 1')
for n,name in reversed(list(enumerate(names,1))):
 p=lst.insert_paragraph_before(f'Figure {n}. {name}.');left(p)
# Add substantial system and data-analysis details before implementation chapter.
ch6=next(p for p in D.paragraphs if p.text.strip()=='Chapter 6: System Implementation')
def section(title,items):
 before(ch6,title,'Heading 2')
 for s in items:before(ch6,s)
section('5.4 Department Data and Information Lifecycle',[
'The patient record begins at reception with identity and contact details required to locate or create a chart. Search terms are normalized for bounded facility-scoped matching. A search result is a candidate, not an automatic identity decision. Reception records which candidate was selected and the action is audited. This design acknowledges that name and phone number are imperfect identifiers and that human confirmation is still required.',
'Appointment data records the requested time, department, patient, status and change history. It answers scheduling questions, not clinical priority. When a person arrives, check-in records the arrival path and time. A scheduled visit and a walk-in both create an encounter and a triage task, so appointment status cannot bypass nurse assessment.',
'Triage data contains the complaint narrative, assessment fields, urgency and authoring time. The nurse’s confirmed urgency is distinct from the original patient submission. The system records a versioned assessment so a later correction does not erase what was first documented. Queue order is derived from confirmed urgency and configured timing fields.',
'Consultation data is authored by a doctor assigned to the encounter. The note has revisions and a signed state. Orders refer to the same encounter and identify the receiving department. A lab request and medicine request create separate work items so each department can claim the work appropriate to its role.',
'Laboratory data includes the order link, result content, draft/final state, verifier and timestamps. Result creation and verification are separate actions. The clinician’s acknowledgement is another record because “result is final” and “assigned doctor has opened it” describe different events. Neither state alone proves that the result was acted on clinically.',
'Pharmacy data records how much of a medication request was supplied or why it was not. Partial and unavailable states are preserved rather than collapsed into a generic completed status. This allows the care team to see unresolved supply without implying that the application chooses an alternative treatment.',
'Inpatient data begins with a doctor’s admission order, which creates a linked inpatient encounter and ward task. Bed availability is represented explicitly and reservation is protected against two active assignments to the same bed. A ward observation plan is authored by a doctor; nurses enter values only for the planned measures and units.',
'Discharge data combines nurse preparation, doctor review, outstanding-work visibility and a signed patient-facing summary. The system keeps clinical drafts separate from released content. Follow-up intent is stored separately from a confirmed appointment so an intention to follow up is not mistaken for a booked visit.',
'Across every department, audit events record who performed a protected action and when. Command receipts allow safe retry after a timeout. Recipient refresh rows alert the correct user that current data may have changed. These operational records are not clinical observations and must not be treated as such.'
])
section('5.5 Information Access by Workflow Stage',[
'At arrival, reception can search and register identity, manage the appointment and check the patient in. Reception receives only enough clinical context to complete intake. The system does not expose consultation text merely because a receptionist can see a patient’s name.',
'During triage, an eligible nurse can see the queue for the assigned department and claim a task. The claimed nurse can inspect the encounter context required for assessment. Other nurses cannot silently open a claim held by someone else, and a patient account cannot use the clinical queue.',
'During consultation, the assigned doctor can review the triage assessment, relevant permitted history, orders and results. The doctor can write a draft note and sign a final version. The patient portal does not publish the draft. An administrator can operate accounts without being granted the chart.',
'When a laboratory task is created, the receiving team sees its own work queue and the information required to perform the requested test. Laboratory users do not gain unrestricted access to the patient’s full longitudinal record. Verification authority belongs to the designated laboratory role.',
'When a medicine task is created, pharmacy users see the order and its operational context. They record the true supply outcome and any required reason. A pharmacist’s task access does not provide general editing rights over consultation notes or triage history.',
'During ward care, an assigned ward nurse can see the admission task, bed status, active observation plan and recorded measurements. The nurse does not author the doctor’s observation plan. The treating doctor can review ward information and prepare discharge. The nurse checklist cannot sign the doctor’s summary.',
'At discharge, the doctor reviews current open tasks and results before signing. Patient-facing content contains only approved material. Staff access ends when the care assignment is ended; sensitive Functions re-check this status on every later request.',
'Access is therefore contextual rather than purely role-based. A role says which kind of work a user may perform; a facility and assignment identify where and for whom that work may be performed. Both dimensions are necessary to avoid turning a job title into an unrestricted chart key.'
])
section('6.13 Reception and Patient Portal Implementation',[
'The reception workspace supports patient search, registration, explicit candidate selection, patient-account verification, appointment management and arrival check-in. Candidate search is bounded so that an ordinary query does not expose an unbounded identity directory. Each patient identifier returned is audited before the response is released; if the audit cannot be written, the Function fails closed.',
'Registration uses a client request identifier to make repeated submissions idempotent. A successful registration and its audit record are committed together. Patient account linking requires an explicit action by a reception user after identity verification. An exact email match does not create a link automatically, because a contact address is not sufficient proof that a portal user owns an existing chart.',
'The patient portal derives the caller from the Appwrite session. A caller cannot choose a patient ID to obtain another person’s submissions. The Function checks the active patient-account link before returning appointments or clinical-facing content. Submission creation is idempotent; reusing the same request identifier for a different account is rejected.',
'General health information is static and non-personalized. It does not route a patient to a destination or interpret symptoms. This honors the agreed V1 boundary and avoids implying that a public informational page is a substitute for clinical assessment.'
])
section('6.14 Triage, Consultation, Laboratory and Pharmacy Implementation',[
'Triage task claiming creates a deterministic assignment and changes the task state in one transaction. If two eligible nurses claim at nearly the same time, only one assignment can commit. The other request receives an explicit “claimed by another nurse” outcome. Releasing a claim ends the assignment and returns the task to the queue. Every subsequent detail or assessment route checks the active claim again.',
'The urgency scheme is stored as facility configuration and read by the server on each request. It is marked synthetic and locally unvalidated. Missing or malformed configuration fails closed rather than applying an undocumented default. The queue returns server time to avoid calculating wait duration solely from a client clock.',
'Doctor consultation access requires an active doctor assignment for the encounter. A newly assigned doctor can continue a predecessor’s draft while authorship of each revision is retained. Saving a note appends a revision. Signing records the reviewing doctor and makes that version immutable. An amendment links to the prior version and records its reason.',
'Laboratory orders create a department task and handoff when placed. The laboratory user claims work and saves results as a draft before an authorized verifier finalizes them. A doctor acknowledgement is recorded only on explicit open, not on a preview. This distinction preserves a clear history of result creation, verification and review.',
'Medication requests create pharmacy work. A pharmacy user claims the task before recording accepted, dispensed, partially dispensed or unavailable status. Incomplete outcomes require an explanatory reason. The status update and relevant audit/receipt work are committed as a coherent command, preventing the interface from showing success before the server confirms it.'
])
section('6.15 Ward, Bed and Observation Implementation',[
'Admission creates a linked inpatient encounter from the outpatient episode. A ward task and handoff are created at the point the doctor places the order, which follows the product decision that responsibility transfers with the order. The admission remains visible even if no bed is available.',
'Automatic bed selection uses facility-configured suitability tags and a deterministic ordering rule. A unique active-bed index is the final protection against conflicting reservations. If the preferred bed is taken between selection and commit, the command retries selection; if no suitable bed remains, it records an awaiting-bed state. This is an application-level conflict path, not a clinically approved bed allocation policy.',
'Ward staff can move a bed assignment only while holding the current admission task claim and must give a reason. The old bed, new bed, assignment history, encounter status, audit event and refresh signal update together. This prevents a bed board from displaying a move that the assignment history does not support.',
'Observation plans are structured and versioned. A doctor can create or amend an inpatient plan only for an encounter under the doctor’s current assignment. A nurse must hold the ward claim and can record only the measurement type and unit currently specified. Invalid numerical input, an absent plan or a stale plan revision is rejected. Amendments preserve earlier plans and measurements.'
])
# Add evidence and interpretation before Chapter 8.
ch8=next(p for p in D.paragraphs if p.text.strip()=='Chapter 8: Critical Evaluation')
section('7.5 Testing Procedure and Results Interpretation',[
'Each command test began with a known synthetic fixture and a stated actor role. The test submitted a valid request, inspected the returned status and compared persisted rows with the expected state. Negative tests changed one authorization condition at a time, such as removing the active assignment or using the wrong department role. Retry tests submitted an identical command key twice and verified that the operation did not create duplicate records.',
'Concurrency scenarios used competing requests that targeted the same task, note revision or bed. The expected behavior was a single committed owner or version, with the losing request receiving a conflict response that could be safely handled by refreshing current state. These cases are important because two users can see the same queue item before either has claimed it.',
'Transaction rollback checks forced an audit-write failure in a local test double. The expected behavior was that the related encounter, order, task, assignment, receipt and signal did not partially commit. This establishes local transaction boundary behavior for the exercised command; it does not establish how every production infrastructure failure will behave.',
'Authentication checks probed protected routes without a session and expected an unauthorized response. Role checks used synthetic caller contexts and verified that staff outside the department or encounter assignment were denied. The hosted checks recorded in the development log were unauthenticated probes; a complete hosted authenticated matrix remains a gap.',
'The test record is stronger for deterministic server-side rules than for visual usability. Automated acceptance can prove that a patient-role request is rejected in the tested path, but it cannot prove that a nurse understands a status label, that a patient can use the portal with assistive technology, or that the workflow matches local clinical practice.'
])
# Add appendices with operational requirements and glossary before references.
refs=next(p for p in D.paragraphs if p.text.strip()=='References')
before(refs,'Appendix E: Detailed Acceptance Scenario Matrix','Heading 1')
table_before(refs,['Test ID','Precondition and action','Expected system result','Evidence note'],[
('AT-01','Reception searches a patient with two similar names.','Both candidates remain distinct; no automatic chart is selected.','Synthetic identity search.'),('AT-02','Reception links a patient account after identity review.','Only the selected account receives the active link.','Explicit action required.'),('AT-03','Patient requests another patient’s submission by ID.','Function denies; no other patient information is returned.','Server-side ownership check.'),('AT-04','Reception checks in a scheduled appointment twice.','One encounter and one triage task exist.','Idempotent check-in.'),('AT-05','Nurse submits a triage assessment without a claim.','Function denies the write.','Assignment check.'),('AT-06','Doctor signs a note and then corrects it.','Signed note remains; correction is a linked amendment.','Append-only history.'),('AT-07','Lab worker saves a draft without verification.','Care team sees draft state; patient release excludes it.','Draft/final boundary.'),('AT-08','Pharmacist records partial supply without reason.','Function rejects incomplete outcome.','Input validation.'),('AT-09','Doctor places admission order while no bed is suitable.','Ward work remains visible as awaiting bed.','No silent dropped admission.'),('AT-10','Nurse records measurement against an old plan revision.','Stale plan conflict; nurse reloads current plan.','Optimistic concurrency.'),('AT-11','Doctor reviews discharge while an order is open.','Pending task remains visible to doctor.','Current server-state review.'),('AT-12','Audit event write fails during transactional command.','Related rows do not partially persist.','Local failure injection.'),('AT-13','Staff profile is deactivated before a later read.','Next protected Function call is denied.','Current profile recheck.'),('AT-14','Realtime session changes from one account to another.','Old subscription is discarded and new role-scoped data is fetched.','Requires hosted session exercise.')])
before(refs,'Appendix F: Glossary','Heading 1')
table_before(refs,['Term','Meaning in this project'],[
('Patient chart','Longer-term identity record to which visits are linked.'),('Encounter','One visit or admission episode.'),('Handoff','Recorded transfer of the next action and its responsible team.'),('Task','Department work item that can be claimed and completed.'),('Care assignment','Time-bounded relationship between a staff member and encounter/task.'),('Draft','Work in progress that has not been signed or verified.'),('Final result','Laboratory content confirmed by an authorized verifier.'),('Acknowledgement','Evidence that an assigned doctor explicitly opened a final result; not proof of clinical action.'),('Idempotency','Behavior where retrying the same command does not create a second effect.'),('Row Security','Appwrite TablesDB capability that scopes row access when configured.'),('Synthetic data','Fictional test records used to exercise software without real patient information.'),('Realtime signal','Recipient-specific revision notice that triggers an authorized refetch.')])
# Refresh figure/table lists and left alignment, then save.
names=['Queue delays reported by survey respondents','Attitude toward AI-generated priority suggestions as reported in the proposal','Qualitative device preference reported in the proposal','Application architecture','Patient journey and department handoffs','User roles and responsibility boundaries','Protected data flow','Core encounter data model','Server-side authorization decision path','Role-specific workspace map','Security and integrity controls','Laboratory order and result sequence','Admission and bed reservation','Discharge responsibilities']
for p in D.paragraphs:left(p)
for t in D.tables:
 t.alignment=WD_TABLE_ALIGNMENT.LEFT
 for row in t.rows:
  for c in row.cells:
   for p in c.paragraphs:left(p)
D.save(F)
words=sum(len(p.text.split()) for p in D.paragraphs)+sum(len(c.text.split()) for t in D.tables for row in t.rows for c in row.cells)
print('updated',F,'bytes',F.stat().st_size,'words',words,'figures',len(D.inline_shapes),'tables',len(D.tables),'paragraphs',len(D.paragraphs))

