// The Incident Logs download: an A4 landscape PDF table of the logs shown on the page.
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';

export interface IncidentLogPdfRow {
  id: string;
  type: string;
  reporter: string;
  phone: string;
  reported: string;
  location: string;
  responder: string;
  status: string;
}

const MARGIN = 12;

/** The built-in PDF font covers Latin letters only (ñ included); emoji would print as garbage. */
function printable(value: string): string {
  return value
    .normalize('NFC')
    .replace(/[^\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]+/g, ' ')
    .trim();
}

export function buildIncidentLogsPdf(
  rows: IncidentLogPdfRow[],
  details: { generated: string; filters: string }
): jsPDF {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  pdf.setProperties({ title: 'SAFE Incident Logs' });

  pdf.setFont('helvetica', 'normal').setFontSize(9).setTextColor(71, 85, 105);
  pdf.text('University of Science and Technology of Southern Philippines, Cagayan de Oro', MARGIN, 14);
  pdf.setFont('helvetica', 'bold').setFontSize(16).setTextColor(15, 23, 42);
  pdf.text('SAFE Incident Logs', MARGIN, 21);
  pdf.setFont('helvetica', 'normal').setFontSize(9).setTextColor(71, 85, 105);
  const summary = pdf.splitTextToSize(
    printable(
      `${rows.length} ${rows.length === 1 ? 'incident' : 'incidents'}. ${details.filters} Generated ${details.generated}.`
    ),
    pdf.internal.pageSize.getWidth() - MARGIN * 2
  ) as string[];
  pdf.text(summary, MARGIN, 27);

  autoTable(pdf, {
    startY: 27 + summary.length * 4,
    margin: { left: MARGIN, right: MARGIN, top: MARGIN, bottom: 16 },
    head: [['ID', 'Type', 'Reporter', 'Phone', 'Reported', 'Building & Floor', 'Assigned Responder', 'Status']],
    body: rows.map((row) =>
      [row.id, row.type, row.reporter, row.phone, row.reported, row.location, row.responder, row.status].map(printable)
    ),
    rowPageBreak: 'avoid',
    styles: { font: 'helvetica', fontSize: 8, cellPadding: 1.8, textColor: [30, 41, 59], overflow: 'linebreak' },
    headStyles: { fillColor: [32, 27, 80], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [245, 247, 250] },
    columnStyles: {
      0: { cellWidth: 16 },
      1: { cellWidth: 36 },
      2: { cellWidth: 38 },
      3: { cellWidth: 32 },
      4: { cellWidth: 40 },
      6: { cellWidth: 38 },
      7: { cellWidth: 22 },
    },
  });

  const pages = pdf.getNumberOfPages();
  const right = pdf.internal.pageSize.getWidth() - MARGIN;
  const bottom = pdf.internal.pageSize.getHeight() - 8;
  pdf.setFont('helvetica', 'normal').setFontSize(8).setTextColor(71, 85, 105);
  for (let page = 1; page <= pages; page += 1) {
    pdf.setPage(page);
    pdf.text(`Page ${page} of ${pages}`, right, bottom, { align: 'right' });
  }
  return pdf;
}
