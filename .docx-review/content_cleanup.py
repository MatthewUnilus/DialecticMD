from pathlib import Path
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
R=Path(r'C:\Users\matth\OneDrive\Desktop\bitlinux');F=R/'DialecticMD_FYP_Documentation_Expanded_Draft.docx';D=Document(F)
def rep(start,text):
 p=next(x for x in D.paragraphs if x.text.strip().lstrip(chr(0x2022)+' ').startswith(start));p.text=text;p.alignment=WD_ALIGN_PARAGRAPH.LEFT
rep('The project is titled Development of DialecticMD','The project is titled Development of DialecticMD, a Hospital Patient Flow and Care Coordination System. DialecticMD is a role-based web application that connects patient arrival, clinical assessment, department work, admission and discharge preparation.')
rep('DialecticMD supports authorised staff','DialecticMD supports authorized staff and patients through defined workflow stages. Staff record and review information within role and care-assignment boundaries, while tasks and handoffs identify the next responsible team. Clinical decisions remain with qualified health workers. The completed academic prototype was evaluated with synthetic records and was not clinically validated.')
rep('The report will also be useful','The report also serves future developers by documenting the problem, system design, research method, implementation, evaluation and limitations.')
rep('The main objective is to develop','The main objective was to design, implement and evaluate DialecticMD as a secure role-based prototype supporting patient and work movement from registration through discharge preparation.')
rep('The system does not diagnose illness','The system does not diagnose illness, prescribe treatment, replace clinical judgment or make final clinical decisions. It is a completed academic prototype evaluated with synthetic development data and was not approved for live patient care. AI features, complete patient-facing discharge publication and production deployment were outside the implemented release.')
rep('The intended benefits are improved visibility','The expected benefits were improved visibility of patient flow, clearer ownership of department tasks, consistent audit records and controlled access to information. These benefits were design objectives; the project did not measure them in a live care environment.')
rep('It will reduce time spent','The prototype orders the triage queue by nurse-confirmed urgency and configured timing. It demonstrates structured queue visibility; it does not establish a reduction in waiting time.')
rep('It will improve documentation','The system captures a nurse-authored assessment and confirmed urgency in structured records, alongside a timestamp and responsible user. The project did not compare this documentation with a paper baseline.')
rep('It will support reporting','Structured workflow records provide a basis for future operational reporting after governance and retention rules are defined. Aggregate reporting is outside the verified build.')
rep('The triage queue can sort patients','The triage queue sorts work by nurse-confirmed urgency using a synthetic development configuration that requires local clinical validation.')
rep('It will improve confidence','A visible queue, task owner and recorded assessment may help staff understand how work is progressing. Staff confidence was not measured.')
rep('It will improve patient trust','The portal separates patient-owned information from internal clinical drafts and provides approved information when available. Patient trust was not measured.')
rep('It will promote learning','The workflow makes handoffs and task states visible for demonstration and training. It is not a clinical training or decision authority.')
rep('Emergency-department crowding has been identified internationally','Emergency-department crowding has been associated with delays across input, throughput and output processes (Morley et al., 2018). DialecticMD addresses the information-coordination portion of this problem by linking encounters, department tasks and handoffs; it does not address staffing or physical capacity.')
rep('A second challenge is that medical emergencies','Medical emergencies may not be obvious at first contact. Patients may describe symptoms incompletely or in everyday language. DialecticMD records a patient submission separately from a nurse assessment, but it does not infer urgency from text or replace clinical judgment.')
rep('These problems can occur during','These conditions become harder to manage when staff lack a shared digital view of new arrivals and assigned work.')
rep('Research provides a basis for considering','Structured triage instruments show how consistent assessment frameworks can group urgency, but their use requires trained staff and implementation suited to the local context (AHRQ, 2012). Research on AI also emphasizes careful evaluation, oversight and monitoring; the current DialecticMD build does not implement an AI model.')
rep('The literature supports careful use of structured workflows','The literature supports structured workflows and careful oversight of decision support. DialecticMD implements manual nurse-confirmed urgency; AI support is outside the completed build.')
rep('The remaining project challenges include','The principal project limitations are the absence of local workflow validation, independent user evaluation, clinical testing, approved urgency and bed rules, complete follow-up messaging and production deployment.')
rep('Data quality will be a major challenge','Data quality remains a limitation because symptom and measurement records depend on accurate staff entry. Validation rules reduce formatting errors but cannot establish the clinical truth of submitted information.')
rep('Local clinical language will create','The implemented V1 uses English text entry only and does not include natural-language processing, translation or voice input. Local terminology and multilingual support require separate design and evaluation.')
rep('Privacy and confidentiality will need','Privacy and confidentiality require access controls, data minimization, secure storage and a defined retention policy. The prototype implements server-side access checks and private development tables, but has not undergone an independent security or privacy assessment.')
rep('Workflow integration will be difficult','Workflow fit remains untested with representative hospital staff. The role-specific interface was developed from the project specification and needs usability evaluation before operational use.')
rep('User adoption will also be a challenge','Staff adoption was not studied. Any future decision-support extension must present suggestions as drafts and preserve clinician authority.')
rep('Patients move through linked encounters','Patients move through linked encounters and department tasks. The application records care stage and responsible work. The verified build includes discharge preparation; full follow-up scheduling and patient-facing discharge publication are outside the documented acceptance.')
rep('Several existing tools were reviewed','Several existing tools and frameworks informed the literature review. Symptom-assessment products use structured questions to organize patient-reported information. Clinical decision-support products demonstrate possible staff-facing prompts. Vendor descriptions were used to identify design patterns, not as independent evidence of safety or effectiveness.')
rep('The reviewed systems had several advantages','Research and published system descriptions identify possible benefits of structured digital intake: more consistent questions, clearer documentation and prompts for relevant information. These benefits depend on appropriate clinical governance and local testing, and were not measured in DialecticMD.')
rep('A major weakness found in the literature','A major risk in clinical algorithms is that the target, features or training data can encode unequal treatment. Obermeyer et al. (2019) demonstrated this problem in a population-health algorithm. DialecticMD therefore does not use an unvalidated model to set urgency.')
rep('The proposed system was addressed to','The system is intended for patients, reception staff, triage nurses, doctors, laboratory staff, pharmacy staff, ward staff, department heads and central administrators. Each role has a defined workspace and a limited information need.')
rep('Domain research focused on emergency triage','Domain research covered patient flow, emergency triage, handoffs and the responsibilities of reception, nursing, doctors, laboratories, pharmacy and ward teams. WHO guidance identifies communication during handovers and the transfer of key information at discharge as patient-safety concerns (WHO, 2007).')
rep('Technical research focused on NLP','Technical research covered web application design, structured data, authorization, workflow transactions, realtime refresh and software quality. The implementation uses React, TypeScript, Vite, Astryx components and Appwrite. No NLP or external health-record integration was implemented.')
rep('The literature review examined emergency triage','The literature review examined emergency triage, hospital crowding, handoffs, digital health, interoperability, access control, software quality and the governance requirements for clinical AI. The review supports a human-controlled workflow prototype; it does not establish the effectiveness of DialecticMD.')
rep('An Agile development methodology was selected','The project used an incremental, slice-based development method. Each slice connected a user action to its screen, data model, server authorization, audit behavior and focused acceptance checks before dependent workflows were added.')
# Normalize residual “will” claims in existing challenge/benefit paragraphs without changing citations.
for p in D.paragraphs:
 if p.text.startswith('The report will also'):p.text=p.text.replace('will also','also')
 if p.text.startswith('The system architecture uses'):pass
 if 'local the hospital' in p.text:p.text=p.text.replace('local the hospital','local hospital')
 if 'will ' in p.text and p.text.startswith(('The main challenge','These conditions','A digital','The system will','The design will')):
  p.text=p.text.replace('will not always appear','may not appear').replace('will be useful','is useful')
 p.alignment=WD_ALIGN_PARAGRAPH.LEFT
for t in D.tables:
 t.alignment=WD_TABLE_ALIGNMENT.LEFT
 for row in t.rows:
  for c in row.cells:
   for p in c.paragraphs:p.alignment=WD_ALIGN_PARAGRAPH.LEFT
D.save(F)
words=sum(len(p.text.split()) for p in D.paragraphs)+sum(len(c.text.split()) for t in D.tables for row in t.rows for c in row.cells)
print('saved',F,'words',words,'images',len(D.inline_shapes))

