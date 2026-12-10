from pathlib import Path
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.enum.text import WD_ALIGN_PARAGRAPH
R=Path(r'C:\Users\matth\OneDrive\Desktop\bitlinux');F=R/'DialecticMD_FYP_Documentation_Expanded_Draft.docx';D=Document(F)
# Replace redundant text-only labels below survey figures with explanatory prose.
for p in D.paragraphs:
 t=p.text.strip()
 if t=='Figure 1: Questionnaire findings on queue delays':p.text='The first reported question concerned respondents’ experience of triage delays.'
 elif t=='Figure 2: Questionnaire findings on AI trust and practicality':p.text='The second reported question concerned willingness to use a suggested priority and the importance of clinical override.'
 elif t=='Figure 3: Questionnaire findings on hardware preferences':p.text='The third reported question concerned the device respondents preferred for the workflow.'
# Replace the instruction paragraph with a live Word TOC field and a refresh note.
toc=next(p for p in D.paragraphs if p.text.strip()=='Update this table in Word to generate the contents.')
toc.text=''
fld=OxmlElement('w:fldSimple');fld.set(qn('w:instr'),'TOC \\o "1-3" \\h \\z \\u');toc._p.append(fld)
note=toc.insert_paragraph_before('If the contents are not populated, open the document in Word and update the table of contents field.')
note.alignment=WD_ALIGN_PARAGRAPH.LEFT
# Enable field refresh when opened in Word.
settings=D.settings.element
upd=settings.find(qn('w:updateFields'))
if upd is None:upd=OxmlElement('w:updateFields');settings.append(upd)
upd.set(qn('w:val'),'true')
# Add a substantive closing appendix on acceptance before production use.
refs=next(p for p in D.paragraphs if p.text.strip()=='References')
refs.insert_paragraph_before('Appendix N: Completion and Readiness Checklist',style='Heading 1')
checks=[
'The academic prototype is treated as completed in this report. Completion describes the implemented software and its synthetic acceptance work; it does not mean that the application is ready to guide live clinical care. This distinction keeps the project conclusion clear while preserving an accurate boundary around its evidence.',
'Before a demonstration, confirm that the browser is configured for the development Appwrite project and that only synthetic records are present. Confirm that no API key or provider credential appears in the client bundle, sample environment files, logs or screenshots. Use separate synthetic accounts for patient, reception, nurse, doctor, laboratory, pharmacy, ward and administrative roles.',
'Demonstrate a complete patient journey in a controlled environment. Show both scheduled and walk-in intake, the shared triage queue, manual nurse urgency confirmation, doctor note versioning, order placement, department task claim, laboratory verification, pharmacy outcome, linked admission, bed assignment, observation measurement and discharge preparation. Show the relevant denial case for an unrelated role and the safe retry case for a duplicated command.',
'Retain the test output, software version, test date, role account and synthetic fixture identifiers needed to reproduce each acceptance check. Do not include passwords, API keys, patient-identifiable information or session tokens in the report. If test evidence changes, update the corresponding test limitation and final evaluation rather than silently replacing the stated result.',
'Any move toward operational use requires a separate decision and approval process. The next responsible team would need to approve clinical workflows and local configuration, verify applicable privacy requirements, conduct usability and accessibility studies, complete security and performance reviews, establish operations and recovery procedures, train users, and monitor safety after deployment. A successful build alone does not satisfy these conditions.'
]
for s in checks:
 p=refs.insert_paragraph_before(s);p.alignment=WD_ALIGN_PARAGRAPH.LEFT
for p in D.paragraphs:p.alignment=WD_ALIGN_PARAGRAPH.LEFT
D.save(F)
words=sum(len(p.text.split()) for p in D.paragraphs)+sum(len(c.text.split()) for t in D.tables for row in t.rows for c in row.cells)
print('saved',F,'words',words,'figures',len(D.inline_shapes),'tables',len(D.tables))

