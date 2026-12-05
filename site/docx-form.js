// Builds the Assessor Feedback Form as a Word document, on this device (docx library,
// bundled with the app). Same layout as the PDF, but the assessor can type their
// feedback straight into the Tutor feedback column.

let lib = null;
const load = async () => (lib ||= await import('./vendor/docx.mjs'));

// Landscape A4 in twentieths of a point (DXA). docx swaps width/height for landscape.
const A4 = { width: 11906, height: 16838 };
const MARGIN = 794; // about 1.4 cm, like the PDF
const CONTENT = A4.height - 2 * MARGIN; // usable width across the landscape page
export const COLUMNS = [0.38, 0.32, 0.30]; // Transcript, Candidate commentary, Tutor feedback

const clean = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').replace(/[ \t]+/g, ' ').trim();

/**
 * @param {{title:string, candidate:string, tutor:string,
 *          rows:{lines:{person:number,name:string,text:string}[], comment:string}[]}} data
 * @returns {Promise<Blob>}
 */
export async function makeFormDocx(data) {
  const {
    Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType,
    PageOrientation, BorderStyle, Footer, PageNumber, Tab, TabStopType, VerticalAlign,
  } = await load();

  const widths = [Math.round(CONTENT * COLUMNS[0]), Math.round(CONTENT * COLUMNS[1])];
  widths.push(CONTENT - widths[0] - widths[1]);
  const SIZE = 21; // half-points: 10.5 pt
  const cellMargins = { top: 100, bottom: 100, left: 140, right: 140 };
  const line = { style: BorderStyle.SINGLE, size: 6, color: '222222' };
  const faint = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' };

  const cell = (children, i, extra = {}) => new TableCell({
    children: children.length ? children : [new Paragraph('')],
    width: { size: widths[i], type: WidthType.DXA },
    margins: cellMargins,
    ...extra,
  });

  const head = new TableRow({
    tableHeader: true, // repeats at the top of every page
    cantSplit: true,
    children: [
      cell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Transcript', bold: true, size: 28 })] })], 0, { verticalAlign: VerticalAlign.TOP }),
      cell([
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 80 }, children: [new TextRun({ text: 'Candidate Commentary. Ask yourself;', bold: true, size: 26 })] }),
        ...['Why did I say or do this', 'What was I thinking/feeling', 'How did it help/hinder the helping session?']
          .map((t) => new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: t, size: 19 })] })),
      ], 1),
      cell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Tutor feedback', bold: true, size: 26 })] })], 2),
    ],
  });

  const body = data.rows.map((row) => new TableRow({
    children: [
      cell(row.lines.map((l) => new Paragraph({
        spacing: { after: 120 },
        children: [
          ...(l.name ? [new TextRun({ text: `${clean(l.name)}:`, bold: true, underline: {} }), new TextRun(' ')] : []),
          new TextRun(clean(l.text)),
        ],
      })), 0),
      cell(String(row.comment || '').split(/\n+/).map(clean).filter(Boolean)
        .map((p) => new Paragraph({ spacing: { after: 120 }, children: [new TextRun(p)] })), 1),
      cell([], 2),
    ],
  }));

  const table = new Table({
    width: { size: CONTENT, type: WidthType.DXA },
    columnWidths: widths,
    borders: { top: line, bottom: line, left: line, right: line, insideVertical: line, insideHorizontal: faint },
    rows: [head, ...body],
  });

  const title = clean(data.title) || 'Recorded Skills Transcript';
  const footer = new Footer({
    children: [new Paragraph({
      tabStops: [{ type: TabStopType.RIGHT, position: CONTENT }],
      children: [
        new TextRun({ children: [PageNumber.CURRENT], size: 20 }),
        new TextRun({ children: [new Tab(), 'Private and confidential'], size: 15, color: '6B6B6B' }),
      ],
    })],
  });

  const doc = new Document({
    creator: clean(data.candidate) || 'Session Transcriber',
    title,
    subject: 'Private and confidential',
    styles: { default: { document: { run: { font: 'Arial', size: SIZE } } } },
    sections: [{
      properties: {
        page: {
          size: { width: A4.width, height: A4.height, orientation: PageOrientation.LANDSCAPE },
          margin: { top: 680, bottom: 680, left: MARGIN, right: MARGIN, footer: 360 },
        },
      },
      footers: { default: footer },
      children: [
        new Paragraph({ spacing: { after: 120 }, children: [new TextRun({ text: title, bold: true, size: 40 })] }),
        new Paragraph({ children: [new TextRun(`NAME OF CANDIDATE:  ${clean(data.candidate)}`)] }),
        new Paragraph({ children: [new TextRun(`TUTOR:  ${clean(data.tutor)}`)] }),
        new Paragraph({ spacing: { after: 240 }, children: [new TextRun(`DATE:  ${clean(data.date || '')}`)] }),
        table,
      ],
    }],
  });
  return Packer.toBlob(doc);
}
