// The college form: the transcript laid out in rows, each with a commentary box beside it,
// like the CSK Recorded Skills Transcript.
//
// It is a live view over the Transcript: a row is just "the line it starts at" plus the
// commentary. Correct a line here or in step 3 and both stay in step.
//
// Rows to start with: one per Helper reply, with what the Helpee said before it (the
// commentary is about the Helper's choices). "New row here" and "Join with row above"
// change that.

const PROMPT = 'Why did I say or do this?\nWhat was I thinking/feeling?\nHow did it help/hinder the helping session?';

const joinText = (a, b) => [a, b].map((s) => (s || '').trim()).filter(Boolean).join('\n\n');

export class CollegeForm {
  constructor({ root, transcript, onChange = () => {}, onPlay = () => {} }) {
    this.root = root;
    this.t = transcript;
    this.onChange = onChange;
    this.onPlay = onPlay;
    this.meta = []; // [{ start: turn id, comment }] in order
    this.on = false;
    this.sig = '';
  }

  get active() { return this.on; }

  /** First layout: a new row after each Helper line (the first name in "Who's in the room?"). */
  generate() {
    const turns = this.t.turns;
    this.meta = [];
    turns.forEach((turn, i) => {
      const prev = turns[i - 1];
      if (i === 0 || !this.t.labelled || (prev.person === 0 && turn.person !== 0)) this.meta.push({ start: turn.id, comment: '' });
    });
    this.on = true;
    this.sig = '';
  }

  clear() { this.meta = []; this.on = false; this.sig = ''; this.root.textContent = ''; }

  data() { this.normalise(); return { meta: this.meta.map((r) => ({ ...r })) }; }

  load(data) { this.meta = (data?.meta || []).map((r) => ({ start: r.start, comment: r.comment || '' })); this.on = true; this.sig = ''; }

  find(start) { return this.meta.find((r) => r.start === start); }

  /** Keep rows matching the transcript after lines are split, joined or undone. Commentary is never dropped. */
  normalise() {
    const turns = this.t.turns;
    if (!turns.length) return;
    const pos = new Map(turns.map((t, i) => [t.id, i]));
    const kept = [];
    let orphan = '';
    for (const r of this.meta) {
      if (pos.has(r.start)) kept.push(r); // the same objects, so boxes on screen stay linked
      else if (kept.length) kept[kept.length - 1].comment = joinText(kept[kept.length - 1].comment, r.comment);
      else orphan = joinText(orphan, r.comment);
    }
    kept.sort((a, b) => pos.get(a.start) - pos.get(b.start));
    if (!kept.length) kept.push({ start: turns[0].id, comment: '' });
    kept[0].start = turns[0].id; // the first line always starts the first row
    kept[0].comment = joinText(orphan, kept[0].comment);
    this.meta = kept;
  }

  rows() {
    this.normalise();
    const starts = new Map(this.meta.map((r) => [r.start, r]));
    const out = [];
    for (const turn of this.t.turns) {
      const r = starts.get(turn.id);
      if (r || !out.length) out.push({ meta: r || this.meta[0], turns: [] });
      out[out.length - 1].turns.push(turn);
    }
    return out;
  }

  /** Size every commentary box to its text (after the page is shown). */
  regrow() { this.root.querySelectorAll('textarea').forEach(grow); }

  get counts() {
    const rows = this.rows();
    return { rows: rows.length, done: rows.filter((r) => r.meta.comment.trim()).length };
  }

  /** Rows ready for the PDF: [{ lines: [{ person, name, text }], comment }] */
  exportRows() {
    return this.rows().map((r) => ({
      lines: r.turns
        .map((t) => ({ person: t.person, name: this.t.labelled ? this.t.names[t.person] : '', text: t.text.replace(/\s+/g, ' ').trim() }))
        .filter((l) => l.text),
      comment: r.meta.comment.trim(),
    })).filter((r) => r.lines.length || r.comment);
  }

  // ---------- changing rows ----------

  splitAt(turnId) {
    this.normalise();
    if (this.meta.some((r) => r.start === turnId)) return;
    this.meta.push({ start: turnId, comment: '' });
    this.after(`c${turnId}`);
  }

  joinUp(start) {
    this.normalise();
    const i = this.meta.findIndex((r) => r.start === start);
    if (i <= 0) return;
    const prev = this.meta[i - 1];
    prev.comment = joinText(prev.comment, this.meta[i].comment);
    this.meta.splice(i, 1);
    this.after(`c${prev.start}`);
  }

  after(focusKey) {
    this.sig = '';
    this.refresh();
    const el = this.root.querySelector(`[data-key="${focusKey}"]`);
    if (el) { el.focus(); el.scrollIntoView({ block: 'nearest' }); }
    this.onChange();
  }

  // ---------- drawing ----------

  /** Bring the screen up to date. Only redraws everything when the rows themselves changed. */
  refresh() {
    if (!this.active) return;
    const rows = this.rows();
    const sig = `${this.t.labelled}|${this.t.names.join('/')}|` + rows.map((r) => `${r.meta.start}:${r.turns.map((t) => `${t.id}.${t.person}`).join(',')}`).join(';');
    if (sig === this.sig) {
      for (const span of this.root.querySelectorAll('.ftext')) {
        if (span === document.activeElement) continue;
        const turn = this.t.turns.find((t) => t.id === Number(span.dataset.turn));
        if (turn && span.textContent !== turn.text) span.textContent = turn.text;
      }
      return;
    }
    this.sig = sig;

    // Keep the cursor where it was across a redraw.
    const active = document.activeElement;
    let keep = null;
    if (active && this.root.contains(active) && active.dataset.key) {
      keep = { key: active.dataset.key, a: active.selectionStart, b: active.selectionEnd, scroll: this.root.scrollTop };
    }

    this.root.textContent = '';
    const head = document.createElement('div');
    head.className = 'frow fhead';
    head.innerHTML = '<div>Transcript</div><div>Your commentary</div>';
    this.root.append(head);
    rows.forEach((row, i) => this.root.append(this.buildRow(row, i)));
    this.root.querySelectorAll('textarea').forEach(grow);

    if (keep) {
      const el = this.root.querySelector(`[data-key="${keep.key}"]`);
      if (el) {
        el.focus({ preventScroll: true });
        if (el.tagName === 'TEXTAREA' && keep.a != null) el.setSelectionRange(keep.a, keep.b);
        this.root.scrollTop = keep.scroll;
      }
    }
  }

  buildRow(row, index) {
    const wrap = document.createElement('div');
    wrap.className = 'frow';
    wrap.dataset.start = row.meta.start;

    const left = document.createElement('div');
    left.className = 'fcell ft';
    row.turns.forEach((turn, j) => {
      if (j > 0) {
        const split = document.createElement('button');
        split.type = 'button';
        split.className = 'fsplit';
        split.textContent = 'New row here';
        split.title = 'Start a new row (with its own commentary box) at the next line';
        split.addEventListener('click', () => this.splitAt(turn.id));
        left.append(split);
      }
      left.append(this.buildLine(turn));
    });

    const right = document.createElement('div');
    right.className = 'fcell fc';
    if (index > 0) {
      const join = document.createElement('button');
      join.type = 'button';
      join.className = 'fjoin';
      join.textContent = '↑ Join with row above';
      join.title = 'Merge this row into the one above. Any commentary is kept.';
      join.addEventListener('click', () => this.joinUp(row.meta.start));
      right.append(join);
    }
    const box = document.createElement('textarea');
    box.dataset.key = `c${row.meta.start}`;
    box.placeholder = PROMPT;
    box.value = row.meta.comment;
    box.rows = 3;
    box.spellcheck = true;
    box.setAttribute('aria-label', `Commentary for row ${index + 1}`);
    const start = row.meta.start;
    box.addEventListener('input', () => {
      const meta = this.find(start);
      if (meta) meta.comment = box.value;
      grow(box);
      this.onChange();
    });
    right.append(box);

    wrap.append(left, right);
    return wrap;
  }

  buildLine(turn) {
    const line = document.createElement('div');
    line.className = `fline${this.t.labelled ? ` sp-${turn.person}` : ''}`;
    line.dataset.turn = turn.id;

    const time = document.createElement('button');
    time.type = 'button';
    time.className = 'ftime';
    time.textContent = '▶';
    time.title = 'Play the recording from here';
    time.setAttribute('aria-label', 'Play the recording from this line');
    time.addEventListener('click', () => this.onPlay(turn.t));
    line.append(time);

    if (this.t.labelled) {
      const who = document.createElement('span');
      who.className = 'fwho';
      who.textContent = `${this.t.names[turn.person]}:`;
      line.append(who, ' ');
    }

    const text = document.createElement('span');
    text.className = 'ftext';
    text.dataset.turn = turn.id;
    text.dataset.key = `t${turn.id}`;
    text.contentEditable = 'plaintext-only';
    if (text.contentEditable !== 'plaintext-only') text.contentEditable = 'true';
    text.setAttribute('role', 'textbox');
    text.setAttribute('aria-label', 'Transcript line');
    text.spellcheck = true;
    text.textContent = turn.text;
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); return; }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) { e.preventDefault(); this.t.undo(); }
      else if ((key === 'z' && e.shiftKey) || key === 'y') { e.preventDefault(); this.t.redo(); }
    });
    text.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') e.preventDefault();
    });
    text.addEventListener('input', () => this.t.editFromForm(turn.id, text.textContent.replace(/\n+/g, ' ')));
    line.append(text);
    return line;
  }
}

function grow(box) {
  if (!box.offsetParent) return; // hidden (on the other page): sized when shown
  box.style.height = 'auto';
  box.style.height = `${Math.max(box.scrollHeight + 2, 64)}px`;
}
