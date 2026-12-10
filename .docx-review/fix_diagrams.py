from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
from docx import Document
from docx.shared import Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
import textwrap, math
R=Path(r'C:\Users\matth\OneDrive\Desktop\bitlinux'); A=R/'.docx-review'/'dialecticmd-figures'
try:f=ImageFont.truetype(r'C:\Windows\Fonts\arial.ttf',25);b=ImageFont.truetype(r'C:\Windows\Fonts\arialbd.ttf',27);tf=ImageFont.truetype(r'C:\Windows\Fonts\arialbd.ttf',42)
except:f=b=tf=ImageFont.load_default()
items={
'01.png':('Application Architecture',['Patient / Staff browser','React + TypeScript + Astryx','Appwrite authenticated session','Server Function gateway','Role + facility + assignment checks','Private TablesDB records','Audit + command receipts','Recipient-only Realtime signal','Authorized workspace'],True),
'02.png':('Patient Journey and Handoffs',['Appointment or walk-in','Reception identification + check-in','Nurse assessment + confirmed urgency','Doctor consultation + orders','Laboratory work and verified result','Pharmacy claim and supply outcome','Ward admission and observations','Discharge review and doctor sign-off','Approved patient instructions'],False),
'03.png':('Role and Responsibility Map',['Patient: own appointments + submissions','Reception: identity + schedule + arrival','Nurse: triage + ward measurements','Doctor: consult + orders + sign-off','Laboratory: result + verification','Pharmacy: supply outcome','Ward: admission + observations','Department head: access request','Central admin: staff access'],False),
'04.png':('Protected Data Flow',['User sends command','Appwrite session identifies caller','Function checks active role','Function checks facility + assignment','Function validates linked identifiers','Transaction updates private records','Audit + receipt stored','Recipient refresh signal emitted','Client refetches authorized data'],True),
'05.png':('Core Encounter Data Model',['Patient chart','Appointment','Outpatient encounter','Tasks + care assignments','Consultation notes + orders','Handoffs + lab results','Medication outcomes','Linked inpatient encounter','Beds + observations + discharge'],False),
'06.png':('Authorization Decision Path',['Authenticated session','Active profile or patient link','Current facility status','Current team role','Encounter or task assignment','Action allowed for this role?','Allow audited operation','Return minimal authorized data','Otherwise deny'],True),
'07.png':('Laboratory Order and Result Sequence',['Doctor places order','Function validates context','Order + task + handoff commit','Lab worker claims task','Result saved as draft','Verifier finalizes result','Doctor opens final result','Acknowledgement recorded','Care team refreshes'],True),
'08.png':('Admission and Bed Reservation',['Doctor orders admission','Linked inpatient encounter created','Ward task + handoff created','Ward worker claims task','Suitable bed checked','Available: reserve transactionally','Conflict: remain awaiting bed','Move requires reason','Audit + refresh signal'],False),
'09.png':('Discharge Responsibilities',['Nurse completes checklist','Doctor reviews current pending work','Doctor drafts summary','Pending results + supply shown','Doctor signs final summary','Approved instructions released','Assignment ends','Encounter closes','Versions remain preserved'],True),
'10.png':('Security and Integrity Controls',['Appwrite session','Teams membership','Private row-secured tables','Function-side authorization','Assignment validation','Transaction boundary','Idempotency receipt','Append-only clinical versions','No browser secret key'],False)}
for name,(title,labels,sequence) in items.items():
 im=Image.new('RGB',(1800,1000),'white');d=ImageDraw.Draw(im);d.text((60,35),title,font=tf,fill='#18354b')
 cols=3;rows=math.ceil(len(labels)/cols);gx,gy=48,55;top=145;bw=(1680-(cols-1)*gx)//cols;bh=(790-(rows-1)*gy)//rows;boxes=[]
 for i,s in enumerate(labels):
  rr=i//cols;step=i%cols;c=step if rr%2==0 else cols-1-step;x=60+c*(bw+gx);y=top+rr*(bh+gy)
  boxes.append((x,y,x+bw,y+bh))
  d.rounded_rectangle(boxes[-1],radius=22,fill='#eaf3f7' if i%2==0 else '#f1f5ef',outline='#4f8095',width=4)
  lines=textwrap.wrap(s,25);lh=34;sy=y+(bh-lh*len(lines))//2
  for j,line in enumerate(lines):
   bb=d.textbbox((0,0),line,font=b);d.text((x+(bw-bb[2]+bb[0])//2,sy+j*lh),line,font=b,fill='#1b3341')
 if sequence:
  for i in range(len(boxes)-1):
   x1,y1,x2,y2=boxes[i];a1,b1,a2,b2=boxes[i+1]
   if y1==b1:
    if x1<a1: start=(x2,(y1+y2)//2); end=(a1,(b1+b2)//2); direction=1
    else: start=(x1,(y1+y2)//2);end=(a2,(b1+b2)//2);direction=-1
    d.line((*start,*end),fill='#2c6e87',width=5)
    ex,ey=end;d.polygon([(ex,ey),(ex-14*direction,ey-10),(ex-14*direction,ey+10)],fill='#2c6e87')
   else:
    start=((x1+x2)//2,y2);end=((a1+a2)//2,b1);d.line((*start,*end),fill='#2c6e87',width=5)
    ex,ey=end;d.polygon([(ex,ey),(ex-10,ey-14),(ex+10,ey-14)],fill='#2c6e87')
 im.save(A/name,dpi=(180,180))
# Update the report figures after the text edits have finished.
F=R/'DialecticMD_FYP_Documentation_Expanded_Draft.docx';doc=Document(F)
for p in list(doc.paragraphs):
 if p._p.xpath('.//w:drawing'):p._p.getparent().remove(p._p)
files=['survey1.png','survey2.png','survey3.png','01.png','02.png','03.png','04.png','05.png','06.png','screen-map.png','10.png','07.png','08.png','09.png']
for n,name in enumerate(files,1):
 cap=next(x for x in doc.paragraphs if x.text.strip().startswith(f'Figure {n}.'))
 p=doc.add_paragraph();p.add_run().add_picture(str(A/name),width=Inches(6));p.alignment=WD_ALIGN_PARAGRAPH.LEFT;cap._p.addprevious(p._p)
doc.save(F);print('embedded',len(doc.inline_shapes),'figures')

