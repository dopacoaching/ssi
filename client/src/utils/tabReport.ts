import type { TabLogView, TabOverview, TabStudentRow } from '../hooks/useTabs';
import { fmtReportDate } from './libraryExport';

type Status = 'Collected' | 'Not returned' | 'Overdue' | 'Earlier tablet out' | 'Not issued' | 'Day scholar' | 'No tablet';

// Status on the report's own day. `category` is not used here: it reflects any tablet still out
// now, which on a past date could be one issued on a later day.
function statusOn(r: TabStudentRow, date: string): Status {
  if (r.dayLog) return r.dayLog.status === 'COLLECTED' ? 'Collected' : r.dayLog.overdue ? 'Overdue' : 'Not returned';
  if (r.openLog && r.openLog.date < date) return 'Earlier tablet out';
  if (r.isDayScholar) return 'Day scholar';
  if (r.noTablet) return 'No tablet';
  return 'Not issued';
}

const istDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

// "09:05 am, Name"; the date is added when it is not the report's day (e.g. returned the next morning).
function stamp(iso: string | null, by: { name: string } | null, date: string): string {
  if (!iso) return '';
  const time = new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
  const day = istDay(iso);
  return `${day !== date ? `${fmtReportDate(day)} ` : ''}${time}${by?.name ? `\n${by.name}` : ''}`;
}

interface Options {
  batchName?: string;
  /** YYYY-MM-DD; leave empty to print a blank line to be filled in by hand. */
  verificationDate?: string;
}

/** Daily tablet monitoring report: one section per campus, each with its own principal verification block. */
export async function exportTabMonitoringPDF(data: TabOverview, { batchName, verificationDate }: Options = {}) {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const { date } = data;
  const generated = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  const sections = [
    ...data.scope.campuses.map((c) => ({ name: c.name, cutoff: c.tabCutoffTime, rows: data.students.filter((s) => s.campusId === c.id) })),
    {
      name: 'No campus', cutoff: '21:00',
      rows: data.students.filter((s) => !data.scope.campuses.some((c) => c.id === s.campusId)),
    },
  ].filter((s) => s.rows.length > 0);

  sections.forEach((section, i) => {
    if (i > 0) doc.addPage();
    const rows = section.rows.map((r) => ({ r, status: statusOn(r, date) }));
    const count = (...s: Status[]) => rows.filter((x) => s.includes(x.status)).length;

    doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(15, 23, 42);
    doc.text('Tablet Monitoring Report', 14, 17);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(71, 85, 105);
    doc.text(`Date: ${fmtReportDate(date)}`, 14, 24);
    doc.text(`Campus: ${section.name}`, 14, 29);
    doc.text(`Batch: ${batchName || 'All batches'}`, 14, 34);
    doc.text(`Return cutoff: ${section.cutoff}`, 196, 24, { align: 'right' });
    doc.text(`Generated: ${generated}`, 196, 29, { align: 'right' });

    const summary: [string, number][] = [
      ['Students', rows.length],
      ['Issued', count('Collected', 'Not returned', 'Overdue')],
      ['Collected', count('Collected')],
      ['Not returned', count('Not returned', 'Overdue')],
      ['Earlier tablet out', count('Earlier tablet out')],
      ['Not issued', count('Not issued')],
      ['Day scholars', count('Day scholar')],
      ['No tablet', count('No tablet')],
    ];
    autoTable(doc, {
      startY: 39,
      head: [summary.map(([label]) => label)],
      body: [summary.map(([, n]) => String(n))],
      theme: 'grid',
      headStyles: { fillColor: [241, 245, 249], textColor: [71, 85, 105], fontSize: 7.5, halign: 'center' },
      bodyStyles: { fontSize: 11, fontStyle: 'bold', halign: 'center', textColor: [15, 23, 42] },
      margin: { left: 14, right: 14 },
    });

    autoTable(doc, {
      startY: (doc as any).lastAutoTable.finalY + 5,
      head: [['#', 'Reg No.', 'Student', 'Batch', 'Status', 'Issued', 'Collected']],
      body: rows.map(({ r, status }, n) => {
        const log: TabLogView | null = r.dayLog ?? (status === 'Earlier tablet out' ? r.openLog : null);
        return [
          n + 1, r.regNumber, r.fullName, r.batchName, status,
          log ? stamp(log.issuedAt, log.issuedBy, date) : '',
          log ? stamp(log.collectedAt, log.collectedBy, date) : '',
        ];
      }),
      rowPageBreak: 'avoid',
      headStyles: { fillColor: [15, 23, 42], fontSize: 8.5 },
      bodyStyles: { fontSize: 8, textColor: [30, 41, 59], valign: 'middle' },
      columnStyles: { 0: { cellWidth: 9, halign: 'center' }, 1: { cellWidth: 23 }, 3: { cellWidth: 26 }, 4: { cellWidth: 24 }, 5: { cellWidth: 31 }, 6: { cellWidth: 31 } },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      margin: { left: 14, right: 14, bottom: 18 },
      didParseCell: (c) => {
        if (c.section === 'body' && c.column.index === 4 && (c.cell.raw === 'Overdue' || c.cell.raw === 'Earlier tablet out')) {
          c.cell.styles.textColor = [185, 28, 28];
          c.cell.styles.fontStyle = 'bold';
        }
      },
    });

    // Principal verification — kept whole, on a new page if it does not fit under the table.
    const blockH = 46;
    let y = (doc as any).lastAutoTable.finalY + 8;
    if (y + blockH > 280) { doc.addPage(); y = 20; }
    doc.setDrawColor(148, 163, 184); doc.setLineWidth(0.3);
    doc.rect(14, y, 182, blockH);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(15, 23, 42);
    doc.text('Principal Verification', 19, y + 8);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(51, 65, 85);
    // Repeated here so a signature page printed on its own still says what was verified.
    doc.text(`${section.name}, ${fmtReportDate(date)}`, 191, y + 8, { align: 'right' });
    doc.text('Principal name:', 19, y + 22);
    doc.line(48, y + 23, 100, y + 23);
    doc.text('Verification date:', 19, y + 36);
    if (verificationDate) doc.text(fmtReportDate(verificationDate), 50, y + 36);
    doc.line(48, y + 37, 100, y + 37);
    doc.line(114, y + 37, 190, y + 37); // open space above this line is for the signature
    doc.text("Principal's signature", 152, y + 42, { align: 'center' });
  });

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(148, 163, 184);
    doc.text(`Tablet Monitoring Report, ${fmtReportDate(date)}`, 14, 290);
    doc.text(`Page ${p} of ${pages}`, 196, 290, { align: 'right' });
  }

  doc.save(`tablet-monitoring-${date}.pdf`);
}
