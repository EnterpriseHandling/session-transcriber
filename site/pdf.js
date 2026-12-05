// Builds the branded transcript PDF on this device. Nothing is uploaded: the PDF library
// and fonts are part of the app, and the finished file goes straight to the Downloads folder.

import { clock } from './transcript.js';

const A4 = [595.28, 841.89];
const MARGIN = 56;
const BOTTOM = 70;
const HEX = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const C = {
  teal: '#1f4b55', sage: '#9cc2b6', cream: '#f6f3ec', ink: '#1b2a2f', muted: '#5b6d72', line: '#dde6e3',
  // One soft colour per person: [bar and name, text]
  people: [['#1f4b55', '#1c3f47'], ['#7a5570', '#54394d'], ['#7d6a35', '#564a26']],
};

let libs = null;
async function load() {
  if (libs) return libs;
  // Both libraries are self-contained classic builds: they register themselves as
  // globalThis.PDFLib and globalThis.fontkit.
  const [, , regular, semibold, title, mark] = await Promise.all([
    import('./vendor/pdf-lib.min.js'),
    import('./vendor/fontkit.umd.min.js'),
    fetch('fonts/pdf/Inter-Regular.ttf').then((r) => r.arrayBuffer()),
    fetch('fonts/pdf/Inter-SemiBold.ttf').then((r) => r.arrayBuffer()),
    fetch('pdf-title.json').then((r) => r.json()), // the heading, pre-drawn as shapes
    fetch('mark.svg').then((r) => r.text()),
  ]);
  libs = { pdfLib: globalThis.PDFLib, fontkit: globalThis.fontkit, regular, semibold, title, monogram: (mark.match(/<path d="([^"]+)"/) || [])[1] || '' };
  return libs;
}

function wrap(text, font, size, width) {
  const lines = [];
  let line = '';
  const fits = (s) => font.widthOfTextAtSize(s, size) <= width;
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while (!fits(word)) { // a single very long "word": break it
      let cut = word.length - 1;
      while (cut > 1 && !fits(word.slice(0, cut))) cut--;
      if (line) { lines.push(line); line = ''; }
      lines.push(word.slice(0, cut));
      word = word.slice(cut);
    }
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) line = next;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * @param {{lines:{time:number,person:number,name:string,text:string}[], labelled:boolean, names:string[],
 *          showTimes:boolean, recording:string, footerName:string}} data
 * @returns {Promise<Uint8Array>}
 */
export async function makePdf(data) {
  const { pdfLib, fontkit, regular, semibold, title, monogram } = await load();
  const { PDFDocument, rgb } = pdfLib;
  const col = (hex) => rgb(...HEX(hex));

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  // Whole fonts are embedded: the library's space-saving "subset" option drops letters with this font.
  const fReg = await doc.embedFont(regular);
  const fBold = await doc.embedFont(semibold);

  const footer = data.footerName ? `${clean(data.footerName)} – private and confidential` : 'Private and confidential';
  const made = new Date();
  doc.setTitle('Session transcript');
  doc.setSubject('Private and confidential');
  if (data.footerName) doc.setAuthor(clean(data.footerName));
  doc.setCreator('Session Transcriber');
  doc.setProducer('Session Transcriber');
  doc.setCreationDate(made);

  const width = A4[0] - 2 * MARGIN;
  let page = doc.addPage(A4);
  let y = A4[1] - MARGIN;
  const newPage = () => { page = doc.addPage(A4); y = A4[1] - MARGIN; };
  const need = (h) => { if (y - h < BOTTOM) newPage(); };

  // ----- heading -----
  const R = 22;
  const cx = MARGIN + R;
  const cy = y - R;
  page.drawCircle({ x: cx, y: cy, size: R, color: col(C.teal) });
  page.drawCircle({ x: cx, y: cy, size: R * (49 / 58), borderColor: col(C.sage), borderWidth: 0.7 });
  if (monogram) page.drawSvgPath(monogram, { x: cx - R * (60 / 58), y: cy + R * (60 / 58), scale: R / 58, color: col(C.cream) });
  page.drawSvgPath(title.d, { x: MARGIN + 2 * R + 14 - title.left * 0.21, y: y - 20, scale: 0.21, color: col(C.teal) }); // 21 pt
  page.drawText('PRIVATE AND CONFIDENTIAL', { x: MARGIN + 2 * R + 14, y: y - 36, size: 7.5, font: fBold, color: col(C.muted), characterSpacing: 1.2 });
  y -= 2 * R + 16;

  const meta = [
    ['Recording', clean(data.recording) || 'Not stated'],
    ['Transcribed', made.toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })],
  ];
  if (data.labelled) meta.push(['In the room', data.names.map(clean).join(', ')]);
  for (const [label, value] of meta) {
    page.drawText(label, { x: MARGIN, y, size: 8.5, font: fBold, color: col(C.muted) });
    const rows = wrap(value, fReg, 8.5, width - 70);
    rows.forEach((row, i) => page.drawText(row, { x: MARGIN + 70, y: y - i * 12, size: 8.5, font: fReg, color: col(C.ink) }));
    y -= 12 * rows.length + 1;
  }
  y -= 6;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + width, y }, thickness: 0.8, color: col(C.sage) });
  y -= 22;

  // ----- transcript -----
  const SIZE = 10.5;
  const LEAD = 15.5;
  for (const line of data.lines) {
    const text = clean(line.text);
    if (!text) continue;
    if (data.labelled) {
      const [bar, ink] = C.people[line.person % C.people.length];
      const x = MARGIN + 12;
      const rows = wrap(text, fReg, SIZE, width - 12);
      need(14 + LEAD * Math.min(rows.length, 2));
      let top = y + 9;
      const drawBar = (from, to) => page.drawRectangle({ x: MARGIN, y: to, width: 2.2, height: from - to, color: col(bar) });
      const name = clean(line.name);
      page.drawText(name, { x, y, size: 9, font: fBold, color: col(bar) });
      if (data.showTimes) page.drawText(clock(line.time), { x: x + fBold.widthOfTextAtSize(name, 9) + 8, y, size: 8, font: fReg, color: col(C.muted) });
      y -= 14;
      for (const row of rows) {
        if (y < BOTTOM) { drawBar(top, y + LEAD - 4); newPage(); top = y + 9; }
        page.drawText(row, { x, y, size: SIZE, font: fReg, color: col(ink) });
        y -= LEAD;
      }
      drawBar(top, y + LEAD - 4);
      y -= 7;
    } else {
      const indent = data.showTimes ? 42 : 0;
      const rows = wrap(text, fReg, SIZE, width - indent);
      need(LEAD);
      if (data.showTimes) page.drawText(clock(line.time), { x: MARGIN, y: y + 0.8, size: 8, font: fReg, color: col(C.muted) });
      for (const row of rows) {
        if (y < BOTTOM) newPage();
        page.drawText(row, { x: MARGIN + indent, y, size: SIZE, font: fReg, color: col(C.ink) });
        y -= LEAD;
      }
      y -= 4;
    }
  }

  need(34);
  y -= 6;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + width, y }, thickness: 0.5, color: col(C.line) });
  y -= 14;
  const note = 'Transcribed by machine on the device holding the recording; nothing was uploaded. Checked and corrected by hand where needed.';
  wrap(note, fReg, 8, width).forEach((row, i) => page.drawText(row, { x: MARGIN, y: y - i * 11, size: 8, font: fReg, color: col(C.muted) }));

  // ----- footer on every page -----
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: MARGIN, y: 46 }, end: { x: MARGIN + width, y: 46 }, thickness: 0.5, color: col(C.line) });
    p.drawText(footer, { x: MARGIN, y: 32, size: 8, font: fBold, color: col(C.teal) });
    const count = `Page ${i + 1} of ${pages.length}`;
    p.drawText(count, { x: MARGIN + width - fReg.widthOfTextAtSize(count, 8), y: 32, size: 8, font: fReg, color: col(C.muted) });
  });

  return doc.save();
}

// ======================================================================
// College form: landscape A4 laid out like the CSK Recorded Skills Transcript.
// Three columns (Transcript, Candidate commentary, Tutor feedback). The tutor column
// is left blank. Plain black text so it prints and photocopies cleanly.
// ======================================================================

const A4L = [841.89, 595.28];
const F = { left: 40, right: 40, top: 34, tableBottom: 92 };
const INK = '#111111';

function dataUrlBytes(url) {
  const b64 = String(url).split(',')[1] || '';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Like wrap(), but the first line is shorter (it follows a "Helper:" label). */
function wrapAfter(text, font, size, width, firstIndent) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  let room = width - firstIndent;
  const fits = (s) => font.widthOfTextAtSize(s, size) <= room;
  for (let word of words) {
    while (!fits(word) && word.length > 1) { // a very long "word": break it
      let cut = word.length - 1;
      while (cut > 1 && !fits(word.slice(0, cut))) cut--;
      if (line) { lines.push(line); line = ''; room = width; continue; }
      lines.push(word.slice(0, cut));
      room = width;
      word = word.slice(cut);
    }
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) line = next;
    else { lines.push(line); line = word; room = width; }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

/**
 * @param {{title:string, candidate:string, tutor:string, logo?:string, footerPicture?:string,
 *          rows:{lines:{person:number,name:string,text:string}[], comment:string}[]}} data
 * @returns {Promise<Uint8Array>}
 */
export async function makeFormPdf(data) {
  const { pdfLib, fontkit, regular, semibold } = await load();
  const { PDFDocument, rgb } = pdfLib;
  const col = (hex) => rgb(...HEX(hex));
  const ink = col(INK);
  const rule = col('#222222');

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const fReg = await doc.embedFont(regular);
  const fBold = await doc.embedFont(semibold);
  doc.setTitle(clean(data.title) || 'Recorded Skills Transcript');
  doc.setSubject('Private and confidential');
  if (data.candidate) doc.setAuthor(clean(data.candidate));
  doc.setCreator('Session Transcriber');
  doc.setProducer('Session Transcriber');
  doc.setCreationDate(new Date());

  const embedPic = async (url) => {
    if (!url) return null;
    try { return url.startsWith('data:image/jpeg') ? await doc.embedJpg(dataUrlBytes(url)) : await doc.embedPng(dataUrlBytes(url)); }
    catch (_) { return null; }
  };
  const logo = await embedPic(data.logo);
  const footPic = await embedPic(data.footerPicture);

  const [W, H] = A4L;
  const tableW = W - F.left - F.right;
  const colW = [tableW * 0.38, tableW * 0.32]; // the rest (30%) is the Tutor feedback column; matches docx-form.js
  colW.push(tableW - colW[0] - colW[1]);
  const colX = [F.left, F.left + colW[0], F.left + colW[0] + colW[1], F.left + tableW];
  const PAD = 8;

  const centred = (page, text, font, size, x0, w, y) => {
    page.drawText(text, { x: x0 + (w - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color: ink });
  };

  const pages = []; // [{ page, top }] where top is the top edge of the table on that page
  let page;
  let y;
  let fresh = true; // nothing drawn yet below the headings on this page

  // Column headings, repeated at the top of the table on every page.
  const drawHead = (top) => {
    const B = 13;
    let yy = top - 20;
    centred(page, 'Transcript', fBold, B + 1, colX[0], colW[0], yy);
    const headLines = wrap('Candidate Commentary. Ask yourself;', fBold, B, colW[1] - 2 * PAD);
    headLines.forEach((t, i) => centred(page, t, fBold, B, colX[1], colW[1], yy - i * 16));
    const prompts = ['Why did I say or do this', 'What was I thinking/feeling', 'How did it help/hinder the helping session?'];
    let py = yy - headLines.length * 16 - 6;
    for (const p of prompts) { centred(page, p, fReg, 9.5, colX[1], colW[1], py); py -= 12; }
    wrap('Tutor feedback', fBold, B, colW[2] - 2 * PAD).forEach((t, i) => centred(page, t, fBold, B, colX[2], colW[2], yy - i * 16));
    const bottom = py - 4;
    page.drawLine({ start: { x: colX[0], y: bottom }, end: { x: colX[3], y: bottom }, thickness: 0.8, color: rule });
    return bottom;
  };

  const newPage = (first) => {
    page = doc.addPage(A4L);
    let top = H - F.top;
    if (first) {
      // Title block, page 1 only (as on the college's form).
      let logoBottom = H;
      if (logo) {
        const s = Math.min(130 / logo.width, 66 / logo.height);
        const w = logo.width * s;
        const h = logo.height * s;
        page.drawImage(logo, { x: W - F.right - w, y: H - 26 - h, width: w, height: h });
        logoBottom = H - 26 - h;
      }
      const textW = tableW - (logo ? 150 : 0);
      const titleSize = 20;
      const titleLines = wrap(clean(data.title) || 'Recorded Skills Transcript', fBold, titleSize, textW);
      let ty = H - F.top - titleSize;
      for (const t of titleLines) { page.drawText(t, { x: F.left, y: ty, size: titleSize, font: fBold, color: ink }); ty -= titleSize + 4; }
      ty += 4;
      const meta = [['NAME OF CANDIDATE:', clean(data.candidate)], ['TUTOR:', clean(data.tutor)], ['DATE:', clean(data.date || '')]];
      for (const [label, value] of meta) {
        ty -= 14;
        page.drawText(label, { x: F.left, y: ty, size: 10.5, font: fReg, color: ink });
        if (value) page.drawText(value, { x: F.left + fReg.widthOfTextAtSize(label, 10.5) + 6, y: ty, size: 10.5, font: fReg, color: ink });
      }
      top = Math.min(ty - 26, logoBottom - 14);
    }
    pages.push({ page, top });
    y = drawHead(top) - PAD - 10.5;
    fresh = true;
  };

  // ----- body -----
  const SIZE = 10.5;
  const LEAD = 14.5;
  const ROW_GAP = LEAD * 1.1; // space between rows
  const TURN_GAP = LEAD * 0.6; // space between speakers inside a row
  const minY = F.tableBottom + PAD;

  newPage(true);
  const textW0 = colW[0] - 2 * PAD;
  const textW1 = colW[1] - 2 * PAD;

  data.rows.forEach((row, ri) => {
    // Lay out both cells as lists of lines; each line knows the space it needs above it.
    const left = [];
    row.lines.forEach((l, li) => {
      const text = clean(l.text);
      const name = clean(l.name);
      const label = name ? `${name}:` : '';
      const indent = label ? fBold.widthOfTextAtSize(label, SIZE) + fReg.widthOfTextAtSize(' ', SIZE) : 0;
      wrapAfter(text, fReg, SIZE, textW0, indent).forEach((t, i) => {
        left.push({ gap: i === 0 && li > 0 ? TURN_GAP : 0, label: i === 0 ? label : '', indent: i === 0 ? indent : 0, text: t });
      });
    });
    const right = [];
    String(row.comment || '').split(/\n\s*\n|\n/).map(clean).filter(Boolean).forEach((para, pi) => {
      wrap(para, fReg, SIZE, textW1).forEach((t, i) => right.push({ gap: i === 0 && pi > 0 ? TURN_GAP * 0.6 : 0, text: t }));
    });

    if (ri > 0 && !fresh) y -= ROW_GAP;
    // Do not start a row in the last couple of lines of a page.
    if (y - LEAD < minY) newPage(false);

    // Each column flows on its own from the top of the row. "o" is how far below the
    // row's first line each line sits.
    const items = [];
    for (const [list, x] of [[left, colX[0] + PAD], [right, colX[1] + PAD]]) {
      let o = 0;
      list.forEach((item, i) => {
        if (i > 0) o += LEAD + item.gap;
        items.push({ ...item, x, o });
      });
    }
    let rest = items;
    let base = 0;
    while (rest.length) {
      const room = y - minY;
      const now = rest.filter((it) => it.o - base <= room);
      for (const it of now) {
        const yy = y - (it.o - base);
        if (it.label) {
          page.drawText(it.label, { x: it.x, y: yy, size: SIZE, font: fBold, color: ink });
          page.drawLine({ start: { x: it.x, y: yy - 1.6 }, end: { x: it.x + fBold.widthOfTextAtSize(it.label, SIZE), y: yy - 1.6 }, thickness: 0.6, color: ink });
        }
        if (it.text) page.drawText(it.text, { x: it.x + (it.indent || 0), y: yy, size: SIZE, font: fReg, color: ink });
      }
      fresh = fresh && !now.length;
      const later = rest.filter((it) => it.o - base > room);
      if (!later.length) {
        y -= Math.max(0, ...rest.map((it) => it.o - base)) + LEAD;
        break;
      }
      newPage(false);
      base = Math.min(...later.map((it) => it.o));
      rest = later;
    }
    y += LEAD - SIZE; // leave y at the bottom of the last line
  });

  // ----- table lines and footer on every page -----
  pages.forEach(({ page: p, top }, i) => {
    const bottom = F.tableBottom;
    p.drawRectangle({ x: colX[0], y: bottom, width: tableW, height: top - bottom, borderColor: rule, borderWidth: 0.8 });
    for (const x of [colX[1], colX[2]]) p.drawLine({ start: { x, y: top }, end: { x, y: bottom }, thickness: 0.8, color: rule });
    p.drawText(String(i + 1), { x: F.left + 14, y: 46, size: 10, font: fReg, color: ink });
    if (footPic) {
      const s = Math.min(240 / footPic.width, 46 / footPic.height);
      const w = footPic.width * s;
      const h = footPic.height * s;
      p.drawImage(footPic, { x: (W - w) / 2, y: 58 - h / 2 - 6, width: w, height: h });
    }
    const conf = 'Private and confidential';
    p.drawText(conf, { x: W - F.right - fReg.widthOfTextAtSize(conf, 7.5), y: 46, size: 7.5, font: fReg, color: col('#6b6b6b') });
  });

  return doc.save();
}
