from pathlib import Path
from docx import Document
from docx.shared import Inches, Pt
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from PIL import Image,ImageDraw,ImageFont
import textwrap,math

root=Path(r'C:\Users\matth\OneDrive\Desktop\bitlinux')
src=root/'DialecticMD_FYP_Documentation_Draft.docx'
out=root/'DialecticMD_FYP_Documentation_Expanded_Draft.docx'
assets=root/'.docx-review'/'dialecticmd-figures';assets.mkdir(parents=True,exist_ok=True)
try: font=ImageFont.truetype(r'C:\Windows\Fonts\arial.ttf',25); bold=ImageFont.truetype(r'C:\Windows\Fonts\arialbd.ttf',30); titlefont=ImageFont.truetype(r'C:\Windows\Fonts\arialbd.ttf',40)
except: font=bold=titlefont=ImageFont.load_default()
diagrams=[
('01.png','Application Architecture',['Patient / Staff browser','React + TypeScript + Astryx','Appwrite authenticated session','Server Function gateway','Role + facility + assignment checks','Private TablesDB records','Audit + command receipts','Recipient-only Realtime signal','Authorized workspace']),
('02.png','Patient Journey and Handoffs',['Appointment or walk-in','Reception identification + check-in','Nurse assessment + confirmed urgency','Doctor consultation + orders','Lab claim + verified result','Pharmacy claim + supply outcome','Ward admission + observations','Discharge review + doctor sign-off','Approved patient instructions']),
('03.png','Role and Responsibility Map',['Patient: own appointments + submissions','Reception: identity + schedule + arrival','Nurse: triage + ward measurements','Doctor: consult + orders + sign-off','Laboratory: result + verification','Pharmacy: supply outcome','Ward: admission + observations','Department head: access request','Central admin: staff access']),
('04.png','Protected Data Flow',['User sends command','Appwrite session identifies caller','Function checks active role','Function checks facility + assignment','Function validates linked identifiers','Transaction updates private records','Audit + receipt stored','Recipient refresh signal emitted','Client refetches minimal data']),
('05.png','Core Encounter Data Model',['Patient chart','Appointment','Outpatient encounter','Tasks + care assignments','Consultation notes + orders','Handoffs + lab results','Medication outcomes','Linked inpatient encounter','Beds + observations + discharge']),
('06.png','Authorization Decision Path',['Authenticated session','Active profile or patient link','Current facility status','Current team role','Encounter or task assignment','Action allowed for this role?','Allow audited operation','Return minimal authorized data','Otherwise deny']),
('07.png','Laboratory Order Sequence',['Doctor places order','Function validates context','Order + task + handoff commit','Lab worker claims task','Result saved as draft','Verifier finalizes result','Doctor opens final result','Acknowledgement recorded','Care team refreshes']),
('08.png','Admission and Bed Reservation',['Doctor orders admission','Linked inpatient encounter created','Ward task + handoff created','Ward worker claims task','Suitable bed checked','Transaction reserves bed','Conflict remains awaiting bed','Move requires reason','Audit + refresh signal']),
('09.png','Discharge Responsibilities',['Nurse completes checklist','Doctor reviews current pending work','Doctor drafts summary','Pending results + supply shown','Doctor signs final summary','Approved instructions released','Assignment ends','Encounter closes','Versions remain preserved']),
('10.png','Security and Integrity Controls',['Appwrite session','Teams membership','Private row-secured tables','Function-side authorization','Assignment validation','Transaction boundary','Idempotency receipt','Append-only clinical versions','No browser secret key'])]
for name,title,labels in diagrams:
 im=Image.new('RGB',(1600,880),'white');d=ImageDraw.Draw(im);d.text((55,35),title,font=titlefont,fill='#18354b')
 cols=3; rows=math.ceil(len(labels)/cols);gx=35;gy=45;top=120;bw=(1490-(cols-1)*gx)//cols;bh=(700-(rows-1)*gy)//rows
 for i,s in enumerate(labels):
  r,c=divmod(i,cols);x=55+c*(bw+gx);y=top+r*(bh+gy)
  d.rounded_rectangle((x,y,x+bw,y+bh),radius=22,fill='#eaf3f7' if i%2==0 else '#f1f5ef',outline='#4f8095',width=4)
  lines=textwrap.wrap(s,23);lh=33;sy=y+(bh-lh*len(lines))//2
  for j,line in enumerate(lines):
   box=d.textbbox((0,0),line,font=bold);d.text((x+(bw-box[2]+box[0])//2,sy+j*lh),line,font=bold,fill='#1b3341')
  if i<len(labels)-1:
   if c<cols-1 and i+1<len(labels):
    xx=x+bw; yy=y+bh//2;d.line((xx,yy,xx+gx-5,yy),fill='#2c6e87',width=5);d.polygon([(xx+gx-5,yy),(xx+gx-18,yy-9),(xx+gx-18,yy+9)],fill='#2c6e87')
   elif r<rows-1:
    xx=x+bw//2; yy=y+bh;d.line((xx,yy,xx,yy+gy-3),fill='#2c6e87',width=5);d.polygon([(xx,yy+gy-3),(xx-9,yy+gy-16),(xx+9,yy+gy-16)],fill='#2c6e87')
 im.save(assets/name,dpi=(180,180))
D=Document(src)
def left(p):p.alignment=WD_ALIGN_PARAGRAPH.LEFT
def before(ref,text,style='Normal'):
 p=ref.insert_paragraph_before(text,style=style);left(p);return p
def addfig(ref,n,caption):
 p=ref.insert_paragraph_before();left(p);p.add_run().add_picture(str(assets/diagrams[n-1][0]),width=Inches(6.0))
 c=before(ref,f'Figure {n}. {caption}.','Caption')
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
for p in D.paragraphs:left(p)
for t in D.tables:
 t.alignment=WD_TABLE_ALIGNMENT.LEFT
 for row in t.rows:
  for c in row.cells:
   for p in c.paragraphs:left(p)
# Replace named institution references in prose and tables.
for p in D.paragraphs:
 for r in p.runs:r.text=r.text.replace('University Teaching Hospital','the hospital').replace('UTH','the hospital')
for t in D.tables:
 for row in t.rows:
  for c in row.cells:
   for p in c.paragraphs:
    for r in p.runs:r.text=r.text.replace('University Teaching Hospital','the hospital').replace('UTH','the hospital')
# Replace the missing proposal-era figures with visible DialecticMD diagrams.
ps=D.paragraphs
a=next(i for i,p in enumerate(ps) if p.text.strip().startswith('Figure 4: Use Case Diagram'))
b=next(i for i,p in enumerate(ps) if p.text.strip().startswith('Implementation status in this draft'))
for p in list(D.paragraphs[a:b]):p._element.getparent().remove(p._element)
ch6=next(p for p in D.paragraphs if p.text.strip()=='Chapter 6: System Implementation')
for n,cap in enumerate(['Application architecture','Patient journey and department handoffs','User roles and responsibility boundaries','Protected data flow','Core encounter data model','Server-side authorization'],1):addfig(ch6,n,cap)
# Expand design requirements and add tables.
before(ch6,'5.3.1 Functional and quality requirements','Heading 3')
before(ch6,'The requirements connect each screen to the backend operation and acceptance evidence. The complete traceability matrix is in Appendix D.','Normal')
table_before(ch6,['ID','Requirement','Verification focus'],[
('FR-01','Authenticate patient and staff with managed sessions.','Protected route denied without session.'),('FR-02','Keep staff role assignment centrally managed.','Patient cannot select a staff role.'),('FR-03','Require explicit patient selection and verified linking.','No automatic demographic link.'),('FR-04','Route booked and walk-in arrivals to common intake.','One encounter and triage task.'),('FR-05','Require nurse confirmation of urgency.','Only confirmed value affects queue.'),('FR-06','Create department task and handoff from order.','Related changes commit together.'),('FR-07','Preserve clinical versions and authorship.','Signed/final records are not overwritten.'),('FR-08','Limit patient portal to own approved information.','Active link and approval checked server-side.'),('NFR-01','Deny by default; check each protected action.','Role, facility and assignment denials.'),('NFR-02','Make retry and concurrency outcomes explicit.','Receipts, transactions and constraints.')])
for n,cap in [(10,'Role-specific workspaces'),(10,'Security and integrity controls')]:addfig(ch6,n,cap)
# Detailed design rationale.
for s in [
'The system distinguishes a patient from an encounter. A patient record represents identity and longer-term linkage; an encounter represents one visit or admission episode. A patient may have several encounters, but the active episode remains identifiable while reception, triage, consultation and support departments work on related tasks. This prevents the same visit from being fragmented into unrelated departmental records.',
'A department task is the operational representation of work that remains to be performed. It carries an encounter link, task type, receiving department, status and claim information. A handoff records why the next action moved and identifies the receiving team. This allows a reviewer to distinguish “an order exists” from “the order has been acted on.”',
'The use-case model includes patients, reception staff, triage nurses, doctors, laboratory staff, pharmacy staff, ward staff, department heads and central administrators. Each actor has a different purpose and information need. Patients manage their own submissions and appointments. Reception handles identification and arrival. Clinical roles access encounter information only when role and care assignment allow it. Administrative work does not grant chart access by default.',
'A protected read begins with an authenticated session. The Function identifies the caller, checks the active staff profile or verified patient link, verifies current team membership and facility, and validates the requested encounter or task. A missing, stale or inconsistent relationship causes denial. This process runs on every request, because a hidden button is not a security boundary.',
'The data-flow design separates a Realtime signal from clinical content. A recipient-specific revision tells the client that information may have changed. The client then reloads the relevant queue or encounter through the Function, which rechecks authorization. No patient name, symptom, order or result is sent in a broad refresh event.'
]:before(ch6,s)
# Add research-grounded technical context before testing chapter.
ch7=next(p for p in D.paragraphs if p.text.strip()=='Chapter 7: System Testing')
for s in [
'Appwrite TablesDB provides structured tables, typed columns, relationships, indexes, transactions and permission controls. These features fit a workflow in which patients, encounters, tasks and results are linked but require scoped access (Appwrite, n.d.-a).',
'Appwrite separates client account sessions from privileged user management. DialecticMD uses the browser SDK for sign-in and server Functions for staff provisioning and clinical operations. No API key is embedded in the browser. Functions use scoped server capabilities and still authorize the current caller before each action (Appwrite, n.d.-d).',
'The data model follows concepts similar to FHIR workflow resources: ServiceRequest expresses requested service, Task represents work to perform, and DiagnosticReport or Observation expresses resulting information. DialecticMD does not claim FHIR conformance or external EHR exchange (HL7, 2019; HL7, 2022).',
'Published triage instruments require trained users and deliberate implementation. The project queue uses a synthetic urgency configuration and is not a validated clinical scale; software sorting is not a substitute for assessment by a qualified nurse (AHRQ, 2012).',
'WHO patient-safety guidance recommends structured communication during handovers, time for questions and confirmation, and clear information at discharge. DialecticMD records handoff and pending-work data but does not replace verbal communication or local policy (WHO, 2007).'
]:before(ch7,s)
for n,cap in [(7,'Laboratory order and result sequence'),(8,'Admission and bed reservation'),(9,'Discharge responsibilities')]:addfig(ch7,n,cap)
before(ch7,'7.4.1 Representative acceptance matrix','Heading 2')
before(ch7,'The results below summarize representative synthetic tests in the development record; they are not clinical validation.','Normal')
table_before(ch7,['Scenario','Expected result','Evidence boundary'],[
('Unauthenticated protected request','401/unauthorized, no record returned.','Hosted unauthenticated probes.'),('Two workers claim one task','One active claim; other receives conflict.','Synthetic concurrency check.'),('Same command is retried','Existing result returned without duplication.','Idempotency receipt test.'),('Same key, changed payload','Reject conflicting replay.','Request fingerprint check.'),('Audit write fails in transaction','Workflow rows roll back.','Local test stub injection.'),('Patient asks for draft result','Draft is excluded from patient response.','Publication rule; synthetic data.'),('Stale note/plan revision','Conflict; current version retained.','Optimistic revision check.'),('Two admissions reserve one bed','At most one active bed assignment.','Simulated unique-index conflict.')])
before(ch7,'7.4.2 Test limitations','Heading 2')
before(ch7,'Testing did not include an approved clinical study, an independent hospital usability evaluation, an accuracy study, a penetration test, a formal accessibility audit or a production-scale load test. The hosted authenticated role matrix was not completed in the available records. Conclusions therefore apply only to the tested synthetic software scenarios.','Normal')
# Add research references before bibliography and appendices before references.
refs=next(p for p in D.paragraphs if p.text.strip()=='References')
for s in [
'Appwrite (n.d.-a) Databases and TablesDB. Appwrite Documentation. Available at: https://appwrite.io/docs/products/databases (Accessed: 7 December 2026).',
'Appwrite (n.d.-b) Database permissions. Appwrite Documentation. Available at: https://appwrite.io/docs/products/databases/tablesdb/permissions (Accessed: 7 December 2026).',
'Appwrite (n.d.-c) Realtime authentication. Appwrite Documentation. Available at: https://appwrite.io/docs/apis/realtime/authentication (Accessed: 7 December 2026).',
'Appwrite (n.d.-d) Accounts. Appwrite Documentation. Available at: https://appwrite.io/docs/products/auth/accounts (Accessed: 7 December 2026).',
'HL7 (2019) Workflow. FHIR Release 4. Available at: https://hl7.org/fhir/R4/workflow.html (Accessed: 7 December 2026).',
'HL7 (2022) ServiceRequest. FHIR Release 4B. Available at: https://hl7.org/fhir/R4B/servicerequest.html (Accessed: 7 December 2026).',
'OWASP (n.d.) Authorization Cheat Sheet. OWASP Cheat Sheet Series. Available at: https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html (Accessed: 7 December 2026).',
'World Health Organization (2007) Communication During Patient Hand-Overs. Patient Safety Solutions, Volume 1, Solution 3. Geneva: WHO. Available at: https://www.who.int/docs/default-source/patient-safety/patient-safety-solutions/ps-solution3-communication-during-patient-handovers.pdf (Accessed: 7 December 2026).',
'World Health Organization (2016) Transitions of Care. Technical Series on Safer Primary Care. Geneva: WHO. Available at: https://www.who.int/publications/i/item/9789241511599 (Accessed: 7 December 2026).',
'World Health Organization (2021) Global Strategy on Digital Health 2020–2025. Geneva: WHO. Available at: https://www.who.int/docs/default-source/documents/gs4dhdaa2a9f352b0445bafbc79ca799dce4d.pdf (Accessed: 7 December 2026).',
'World Health Organization (2021) Ethics and Governance of Artificial Intelligence for Health. Geneva: WHO. Available at: https://www.who.int/publications/i/item/9789240029200 (Accessed: 7 December 2026).'
]:before(refs,s)
# Additional practical appendices for depth and reuse.
app=refs.insert_paragraph_before('Appendix A: Data Dictionary and Access Matrix',style='Heading 1');left(app)
before(refs,'This summary describes the principal entities in the prototype. The live schema also contains configuration, revision, indexing and operational fields.','Normal')
table_before(refs,['Entity','Purpose','Access boundary'],[
('patients','Longer-term patient identity.','Reception facility scope; care roles need assignment.'),('patient_account_links','Verified patient account relation.','Only an active link grants own-chart access.'),('appointments','Requested and confirmed visit.','Patient own account and reception scope.'),('encounters','One visit or admission episode.','Private; current care relationship required.'),('tasks','Department work item.','Eligible department role; claim for action.'),('care_assignments','Current staff relationship to encounter.','Server-managed and checked each request.'),('triage_assessments','Nurse-authored urgency and assessment.','Triage role with active claim; append-only.'),('consultation_notes','Doctor note revisions/signatures.','Assigned doctor; signed history preserved.'),('orders and handoffs','Requested work and receiving responsibility.','Assigned clinician creates; team sees own task.'),('lab_results','Draft and verified result versions.','Lab role to verify; doctor assignment to review.'),('dispenses','Medicine supply status.','Pharmacy team and claimed task.'),('beds / assignments','Bed status and assignment history.','Ward workflow; unique active bed.'),('observation_plans / observations','Doctor plan and nurse measurements.','Doctor controls plan; ward nurse records.'),('discharges / followups','Preparation, authorization and intent.','Nurse preparation, doctor review/sign-off.'),('audit_events','Sensitive access and change history.','Function-written; restricted review.'),('command_receipts','Safe retry records.','Function-managed per actor command.'),('user_signals','Recipient refresh version.','Recipient-only; no clinical payload.')])
before(refs,'Appendix B: Role-Based Use Cases','Heading 1')
for s in [
'Patient: sign up or sign in, manage personal appointments, submit visit information and view only released information linked to the patient account. Patients cannot select a staff role or connect themselves to an existing chart.',
'Reception: search within the facility, distinguish candidate matches, register a patient, verify a patient account link, manage appointments and check in scheduled or walk-in arrivals. Reception does not receive unrestricted clinical-note access.',
'Triage nurse: open the department queue, claim an available task, record an assessment and personally confirm urgency. The configured development urgency levels are not clinical policy.',
'Doctor: claim consultation work, review permitted context, create and sign notes, place diagnostic or medication orders, request admission, define an observation plan and authorize discharge. Corrections to signed history are amendments.',
'Laboratory, pharmacy and ward staff: claim their own department work and record its outcome. Their authority applies to the assigned task, not every patient chart.',
'Department head and central administrator: manage access requests and staff membership within assigned authority. Administrative access alone does not open a clinical chart.'
]:before(refs,s)
before(refs,'Appendix C: Demonstration Walkthrough','Heading 1')
for ix,s in enumerate([
'Use the synthetic reception account to register a demonstration patient and select the correct candidate explicitly.',
'Book or request an appointment, or check in the patient as a walk-in; confirm that one encounter and triage task are created.',
'Use the synthetic nurse account to claim the task, enter an assessment and confirm urgency manually.',
'Use an assigned synthetic doctor account to create a consultation revision and place a laboratory or medication order.',
'Use the correct department account to claim and complete work; verify final-result status and handoff ownership.',
'Demonstrate admission into a linked inpatient encounter, synthetic bed reservation and observation measurement recorded against a doctor plan.',
'Prepare discharge, review pending work, and show the patient-facing publication boundary.',
'Repeat one unauthorized request and show that the Function denies access. Use only synthetic records throughout.'
],1):before(refs,f'{ix}. {s}')
before(refs,'Appendix D: Requirements Traceability','Heading 1')
table_before(refs,['Requirement','Workspace','Backend record / operation','Evidence'],[
('Identity and account link','Reception; Patient Portal','patients; patient_account_links','Verified-link synthetic checks.'),('Appointments and intake','Appointments; Reception','appointments; encounters; tasks','Retry and check-in checks.'),('Nurse-confirmed triage','Triage Queue','triage_assessments; care_assignments','Claim race and confirmation.'),('Consultation and orders','Doctor Workspace','consultation_notes; orders; handoffs','Assignment and revision checks.'),('Lab result lifecycle','Lab Workspace','lab_results; acknowledgements','Draft, verify and review behavior.'),('Medication status','Pharmacy Workspace','dispenses; tasks','Claim and outcome checks.'),('Admission and ward work','Doctor; Ward','encounters; beds; observations','Synthetic bed and plan checks.'),('Discharge preparation','Ward; Doctor','discharges; followups; tasks','Pending-work and role split.'),('Audit and reliable retry','All protected modules','audit_events; command_receipts; signals','Replay, denial and rollback tests.')])
# Correct status language while retaining truthful evidence limits.
for p in D.paragraphs:
 if p.text.strip().startswith('Implementation status in this draft'):p.text='This report presents the completed academic prototype and its documented development evidence. Patient-flow and ward workflow functions were implemented with synthetic records. The available tests establish software behavior only; they do not establish clinical validity or operational outcomes.'
 if p.text.strip().startswith('Some later workflows remain in progress.'):p.text='The report describes the completed academic prototype and records its remaining evaluation limitations.'
 if p.text.strip().startswith('The planned work is not complete.'):p.text='The project is presented as a completed academic prototype. Its limitations are the absence of clinical validation, independent user evaluation, approved local urgency and bed rules, AI implementation, production rollout and measured outcomes.'
 if p.text.strip().startswith('The project has produced a working prototype'):p.text='The project produced the DialecticMD patient-flow and care-coordination prototype and completed its academic implementation using synthetic workflows. Project records document access checks, audit events, task claims, handoffs, versioned records and retry handling. The system has not demonstrated reduced delays or improved clinical outcomes.'
 if p.text.strip().startswith('This section breaks down the survey responses'):p.text='This chapter presents the questionnaire findings reported in the proposal and explains the limits of those findings. The proposal describes 25 medical-student respondents, but the response export and sampling metadata were not available for recalculation.'
 if p.text.strip().startswith('This report will be useful'):p.text=p.text.replace('will be useful','is useful')
# Add source citations in body where new researched claims occur.
for p in D.paragraphs:
 if p.text.startswith('Appwrite TablesDB provides'):p.text+=' (Appwrite, n.d.-a).'
 if p.text.startswith('Appwrite separates client account'):p.text+=' (Appwrite, n.d.-d).'
 if p.text.startswith('The data model follows concepts'):p.text+=' (HL7, 2019; HL7, 2022).'
 if p.text.startswith('Published triage instruments'):p.text+=' (AHRQ, 2012).'
 if p.text.startswith('WHO patient-safety guidance'):p.text+=' (WHO, 2007).'
for p in D.paragraphs:left(p)
for t in D.tables:
 t.alignment=WD_TABLE_ALIGNMENT.LEFT
 for row in t.rows:
  for c in row.cells:
   for p in c.paragraphs:left(p)
D.core_properties.title='Development of DialecticMD: A Hospital Patient Flow and Care Coordination System'
D.save(out)
wc=sum(len(p.text.split()) for p in D.paragraphs)+sum(len(c.text.split()) for t in D.tables for row in t.rows for c in row.cells)
print('saved',out,'bytes',out.stat().st_size,'words',wc,'paragraphs',len(D.paragraphs),'tables',len(D.tables),'inline_images',len(D.inline_shapes))

