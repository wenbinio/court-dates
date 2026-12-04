'use strict';
// The judicial officer's desk: check what the system pulled from each
// direction, confirm or correct every field, then publish.

(() => {
  const { esc, short, year, time12, clock, getJson, postJson } = CD;
  const main = document.getElementById('main');
  const embedded = new URLSearchParams(location.search).get('frame') === '1';
  if (embedded) document.getElementById('top').hidden = true;

  let view = null;
  let editing = null;   // { dir, key }
  let changing = null;  // event id
  let adding = false;
  let draft = { caseId: 'civil', docTitle: 'Written order', docDate: '', text: '' };
  let auditOpen = false;
  let errors = {};      // direction or event id -> message
  let notice = '';
  const notesDraft = new Map(); // direction id -> { notes, submissionIds } as typed
  let sched = null;             // the open date picker

  const EXAMPLES = [
    { label: 'A step due by a named date', caseId: 'civil', docTitle: 'Written order',
      text: 'The Claimant is to file and serve its list of documents by 18 December 2026.' },
    { label: 'A short period (6 days or less)', caseId: 'civil', docTitle: 'Written order',
      text: 'The Defendant shall file its reply within 5 days of this order.' },
    { label: 'Two directions in one hearing', caseId: 'family', docTitle: 'Hearing transcript',
      text: 'Court: The hearing is fixed for 20 January 2027 at 10 am. The Applicant shall file a reply affidavit within 14 days of this order.' },
    { label: 'A hearing vacated', caseId: 'criminal', docTitle: 'Hearing transcript',
      text: 'Court: The mention fixed for 16 December 2026 is vacated.' },
    { label: 'A last day that lands on a holiday', caseId: 'civil', docTitle: 'Written order',
      text: 'The Claimant shall file its affidavit of evidence-in-chief within 18 days of this order.' },
    { label: 'Words the patterns do not know', caseId: 'civil', docTitle: 'Written order',
      text: 'Parties are to write in with their positions shortly.' },
  ];

  if (CD.channel) CD.channel.addEventListener('message', (ev) => { if (ev.data === 'reset') load(); });

  function editor(d, f) {
    const v = f.value;
    let inputs;
    if (f.key === 'period') {
      const unit = (v && v.unit) || 'days';
      const opt = (val, text) => '<option value="' + val + '"' + (unit === val ? ' selected' : '') + '>' + text + '</option>';
      inputs = '<input type="number" min="1" max="365" data-in="amount" aria-label="Number" class="narrow" value="' + esc((v && v.amount) || '') + '">' +
        '<select data-in="unit" aria-label="Unit">' + opt('working_days', 'working days') + opt('days', 'days') + opt('weeks', 'weeks') + '</select>';
    } else if (f.key === 'from') {
      const kind = (v && v.kind) || 'document_date';
      const sel = (k) => (kind === k ? ' selected' : '');
      inputs = '<select data-in="kind" aria-label="Runs from">' +
        '<option value="document_date"' + sel('document_date') + '>Date of this ' + (d.docTitle === 'Written order' ? 'order' : 'hearing') + '</option>' +
        '<option value="service"' + sel('service') + '>Service of this order</option>' +
        '<option value="date"' + sel('date') + '>Another date (enter it)</option></select>' +
        '<input type="date" data-in="fromDate" aria-label="The date it runs from" value="' + esc((v && v.date) || '') + '">';
    } else if (f.key === 'date' || f.key === 'oldDate') {
      inputs = d.type === 'refix' && f.key === 'date'
        ? '<label>Previous date <input type="date" required data-in="oldDate" value="' + esc(d.oldDate || '') + '"></label>' +
          '<label>New date <input type="date" required data-in="value" value="' + esc(v || '') + '"></label>'
        : '<input type="date" required data-in="value" aria-label="' + esc(f.label) + '" value="' + esc(v || '') + '">';
    } else if (f.key === 'time') {
      inputs = '<input type="time" required data-in="value" aria-label="Time" value="' + esc(v || '') + '">';
    } else if (f.key === 'event' && d.hearingTypes) {
      const choices = d.hearingTypes.some(([title]) => title === v) ? d.hearingTypes : [[v, v || 'Choose a hearing type'], ...d.hearingTypes];
      inputs = '<select required data-in="value" aria-label="Hearing type">' + choices.map(([title, full]) =>
        '<option value="' + esc(title) + '"' + (v === title ? ' selected' : '') + '>' + esc(full) + '</option>').join('') + '</select>';
    } else {
      inputs = '<input type="text" required data-in="value" maxlength="' + (f.key === 'venue' ? 120 : 80) + '" aria-label="' +
        esc(f.label) + '" value="' + esc(v || '') + '" class="wide">';
    }
    return '<form class="editor" data-save="' + esc(d.id) + '" data-key="' + esc(f.key) + '">' + inputs +
      '<button class="btn primary" type="submit">Save</button><button class="btn" type="button" data-cancel="1">Cancel</button></form>';
  }

  const icons = {
    flag: '<path d="M4 21V3m0 1h15l-4 5.5 4 5.5H4"/>',
    person: '<circle cx="12" cy="7" r="4"/><path d="M4 16c0-1.1.9-2 2-2h12a2 2 0 0 1 2 2c0 3-3.6 5-8 5s-8-2-8-5Z"/>',
    people: '<circle cx="9" cy="7" r="3.5"/><circle cx="18" cy="8.5" r="2.5"/><path d="M2 16a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2c0 3-3 5-7 5s-7-2-7-5Zm16-2h2a2 2 0 0 1 2 2c0 2.4-2 4-5 4.4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6h4"/>',
    calendar: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 8h16m-12 4h.1m3.9 0h.1m3.9 0h.1m-8.1 4h.1m3.9 0h.1" stroke-width="2"/>',
    venue: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none"/>',
    edit: '<path d="m14.5 5.5 4 4M4 20l4.6-1.1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z"/>',
    info: '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="M12 11v6m0-10v.2" stroke="white" stroke-width="2"/>',
    link: '<path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6m-5-8h6v6m0-6-9 9"/>',
    up: '<path d="m5 15 7-7 7 7"/>',
    down: '<path d="m5 9 7 7 7-7"/>',
    check: '<path d="m5 12 4.5 4.5L19 7"/>',
    warn: '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="M12 6.5v7m0 3.5v.2" stroke="white" stroke-width="2.2"/>',
    left: '<path d="m15 5-7 7 7 7"/>',
    right: '<path d="m9 5 7 7-7 7"/>',
  };
  const fieldIcons = { event: 'flag', party: 'person', period: 'clock', from: 'calendar',
    date: 'calendar', oldDate: 'calendar', time: 'clock', venue: 'venue' };
  const calendarMonths = new Map();

  function icon(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' + icons[name] + '</svg>';
  }

  function fieldRow(d, f) {
    const isEditing = editing && editing.dir === d.id && editing.key === f.key;
    const name = esc(f.label);
    const key = ' data-key="' + esc(f.key) + '"';
    const valueId = 'value-' + esc(d.id) + '-' + esc(f.key);
    const original = d.type === 'refix' && f.key === 'date' && d.oldDate
      ? '<span class="confirm-field-label">Previously ' + esc(fullDate(d.oldDate)) + '</span>' : '';
    return '<div class="confirm-field">' + icon(f.label === 'Hearing' ? 'people' : fieldIcons[f.key]) +
      '<span class="confirm-field-text" id="' + valueId + '"><span>' + esc(f.display || 'Enter ' + f.label.toLowerCase()) + '</span>' +
      '<span class="confirm-field-label">' + name + '</span>' + original + '</span>' +
      '<label class="confirm-check"><input type="checkbox" data-confirm="' + esc(d.id) + '"' + key +
      ' aria-label="Confirm ' + name + '" aria-describedby="' + valueId + '"' +
      (f.confirmed ? ' checked' : '') + (f.canConfirm ? '' : ' disabled') + '>' +
      icon('check') + '</label>' +
      '<button class="btn confirm-edit" type="button" data-edit="' + esc(d.id) + '"' + key +
      ' aria-label="Edit ' + name + '">' + icon('edit') + '</button>' +
      (isEditing ? editor(d, f) : '') + '</div>';
  }

  function sourceText(d) {
    if (d.docTitle !== 'Hearing transcript') return '<div class="confirm-source">' + CD.marked(d.text, d.spans) + '</div>';
    let offset = 0;
    const lines = d.text.split('\n').map((line) => {
      const speaker = /^[^:.!?]{1,48}:\s*/.exec(line)?.[0] || '';
      const start = offset + speaker.length;
      const end = offset + line.length;
      const spans = d.spans.filter(([a, b]) => a < end && b > start)
        .map(([a, b]) => [Math.max(0, a - start), Math.min(end, b) - start]);
      offset = end + 1;
      return '<p' + (spans.length ? ' class="matched-line"' : '') + '>' +
        (speaker ? '<b>' + esc(speaker.trim()) + '</b> ' : '') + CD.marked(line.slice(speaker.length), spans) + '</p>';
    });
    return '<div class="confirm-source transcript">' + lines.join('') + '</div>';
  }

  function monthOf(d) {
    const saved = calendarMonths.get(d.id);
    return saved?.due === d.preview.due ? saved.month : d.preview.due.slice(0, 7);
  }

  function fullDate(iso) {
    return CD.DOW_LONG[CD.dow(iso)] + ' ' + CD.dayNum(iso) + ' ' + CD.MON_LONG[+iso.slice(5, 7) - 1] + ' ' + year(iso);
  }

  function deadlineMonth(d) {
    const p = d.preview;
    const month = monthOf(d);
    const first = month + '-01';
    const start = CD.addDays(first, -CD.dow(first));
    const length = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
    const weeks = Math.ceil((CD.dow(first) + length) / 7);
    const kinds = new Map((p.steps || []).map((step) => [step.date, step]));
    const cells = Array.from({ length: weeks * 7 }, (_, i) => {
      const date = CD.addDays(start, i);
      if (date.startsWith('+')) return '<span></span>';
      const step = kinds.get(date);
      const state = date === p.due ? 'due' : step?.kind;
      const meanings = { due: 'due', start: p.startLabel, skipped: step?.reason, counted: 'Day ' + step?.n };
      const title = fullDate(date) + (meanings[state] ? ' \u00b7 ' + meanings[state] : '');
      return '<span class="confirm-day ' + (date.startsWith(month) ? '' : 'outside ') + (state || '') +
        '" title="' + esc(title) + '"><span aria-hidden="true">' + CD.dayNum(date) + '</span>' +
        '<span class="confirm-sr">' + esc(title) + '</span></span>';
    });
    const name = CD.MON_LONG[+month.slice(5) - 1] + ' ' + month.slice(0, 4);
    const move = (dir, by, label, disabled) => '<button class="confirm-month-arrow" type="button" data-month="' + esc(d.id) +
      '" data-by="' + by + '" aria-label="' + label + '"' + (disabled ? ' disabled' : '') + '>' + icon(dir) + '</button>';
    return '<div class="confirm-month"><div class="confirm-month-head"><b>' + esc(name) + '</b><span>' +
      move('up', -1, 'Previous month', month === '0100-01') + move('down', 1, 'Next month', month === '9999-12') +
      '</span></div><div class="confirm-month-grid" role="group" aria-label="' + esc(name) + '">' +
      CD.DOW.map((day) => '<b aria-hidden="true">' + day.slice(0, 2) + '</b>').join('') + cells.join('') + '</div></div>';
  }

  function hearingClock(time) {
    return time12(time).replace(/^(\d+) /, '$1:00 ').toUpperCase();
  }

  function roomSchedule(d, h) {
    if (!h.start) return '';
    const at = Number(h.start.slice(0, 2));
    const previousHour = h.roomSchedule.some((slot) => Number(slot.start.slice(0, 2)) === at - 1);
    const from = previousHour ? at - 1 : Math.min(at, 21);
    const slots = [...h.roomSchedule, { start: h.start, hearingType: d.caseName, current: true }]
      .sort((a, b) => a.start.localeCompare(b.start));
    const hours = Array.from({ length: 3 }, (_, i) => {
      const hour = from + i;
      const hourTime = String(hour).padStart(2, '0') + ':00';
      const renderSlot = (slot) => '<div class="confirm-booking' + (slot.current ? ' current" aria-current="true' : '') +
        '">' + esc(hearingClock(slot.start) + ' \u00b7 ' + slot.hearingType.replace(/^Criminal - /, '')) + '</div>';
      const inHour = slots.filter((slot) => Number(slot.start.slice(0, 2)) === hour);
      const half = (late) => '<div class="confirm-half">' + inHour.filter((slot) => (+slot.start.slice(3) >= 30) === late)
        .map(renderSlot).join('') + '</div>';
      return '<div class="confirm-hour"><span aria-hidden="true">' + time12(hourTime).toUpperCase() +
        '</span><div>' + half(false) + half(true) + '</div></div>';
    });
    return '<div class="confirm-schedule" role="group" aria-label="Room schedule">' + hours.join('') + '</div>';
  }

  function hearingPanel(d, h) {
    const accused = d.parties.find((party) => party.role === 'Accused');
    const representation = (party) => [party.role, party.name +
      (party.representation === 'Self-Representation' ? ' (Self-Representation)' : ', represented by ' + party.representation)];
    const rows = accused
      ? [['Charge', d.chargeNumber], ['Offence', d.offence], representation(accused), ['Attending', h.attending || 'Unspecified']]
      : d.parties.map(representation);
    const warnings = h.warnings || [];
    return '<div class="confirm-panel"><p class="confirm-caption">' + esc(h.hearingType) + '</p>' +
      '<p class="confirm-date">' + esc(short(d.preview.due) + (h.start ? ', ' + hearingClock(h.start) : '')) + '</p>' +
      '<p class="confirm-location">' + esc(h.venueShort + ' \u00b7 ' + h.judicialOfficer) + '</p>' +
      (warnings.length ? '<div class="confirm-warn">' + icon('warn') + '<div>' +
        warnings.map((w) => '<p>' + esc(w) + '.</p>').join('') +
        '<button class="confirm-link" type="button" data-schedule="' + esc(d.id) + '">Find another time</button></div></div>' : '') +
      roomSchedule(d, h) + '<dl class="confirm-people">' + rows.map(([key, value]) =>
        '<dt>' + esc(key) + '</dt><dd>' + esc(value) + '</dd>').join('') + '</dl>' +
      (!d.preview.ok ? '<p class="error">' + esc(d.preview.reason) + '</p>' : '') + '</div>';
  }

  function result(d) {
    const p = d.preview;
    if (p.hearing) return hearingPanel(d, p.hearing);
    if (!p.ok) return '<div class="confirm-panel"><p class="error">' + esc(p.reason) + '</p></div>';
    if (p.pending) return '<div class="confirm-panel"><p class="confirm-caption">Due</p><p class="confirm-date">Date pending</p>' +
      '<p class="confirm-location">' + esc(p.text) + '</p></div>';
    if (p.vacate) {
      return '<div class="confirm-panel"><p class="confirm-caption">Vacate ' + esc(d.fields[0].value) +
        '</p><p class="confirm-date">' + esc(p.dueLong) + '</p></div>';
    }
    return '<div class="confirm-panel"><p class="confirm-caption">Due</p><p class="confirm-date">' + esc(p.dueLong) + '</p>' +
      deadlineMonth(d) +
      (p.warnings || []).map((w) => '<p class="error">' + esc(w) + '</p>').join('') +
      (p.sourceUrl ? '<a href="' + esc(p.sourceUrl) + '" target="_blank" rel="noopener">' + icon('link') +
        esc(p.citation) + '</a>' : '') + '</div>';
  }

  function notesOf(d) {
    return notesDraft.get(d.id) || { notes: d.notes || '', submissionIds: (d.submissionIds || []).slice() };
  }

  function countText(notes) {
    return [...notes].length.toLocaleString('en-SG') + ' / 1,000';
  }

  function filedOn(iso) {
    return CD.dayNum(iso) + ' ' + CD.MON[+iso.slice(5, 7) - 1] + ' ' + year(iso);
  }

  // Free text and filed submissions the parties see with the date.
  function notesCard(d) {
    const n = notesOf(d);
    const id = esc(d.id);
    const docs = d.availableSubmissions || [];
    return '<div class="confirm-notes"><label class="confirm-notes-label" for="notes-' + id + '">Notes for parties' +
      ' <span>Optional</span></label>' +
      '<textarea id="notes-' + id + '" data-notes="' + id + '" maxlength="1000" rows="3" aria-describedby="count-' + id + '">' +
      esc(n.notes) + '</textarea><p class="confirm-count" id="count-' + id + '">' + countText(n.notes) + '</p>' +
      (docs.length ? '<fieldset class="confirm-subs"><legend>Relevant submissions</legend>' + docs.map((doc) =>
        '<label class="confirm-sub"><span class="confirm-check"><input type="checkbox" data-sub="' + id + '" value="' +
        esc(doc.id) + '"' + (n.submissionIds.includes(doc.id) ? ' checked' : '') + '>' + icon('check') + '</span>' +
        '<span class="confirm-field-text"><span>' + esc(doc.title) + '</span><span class="confirm-field-label">Filed ' +
        esc(filedOn(doc.filedOn)) + '</span></span></label>').join('') + '</fieldset>' : '') + '</div>';
  }

  function directionCard(d) {
    const id = esc(d.id);
    const canConfirm = d.fields.some((f) => !f.confirmed && f.canConfirm);
    const clash = (d.preview.hearing?.warnings || []).length > 0;
    return '<article class="confirm-card" aria-labelledby="heading-' + id + '">' +
      '<div class="confirm-content"><h3 id="heading-' + id + '">' + esc(d.caseName) + '</h3>' +
      '<p class="confirm-caption">' + esc([d.caseNumber, d.areaLabel, d.docTitle + ', ' + fullDate(d.docDate)].join(' \u00b7 ')) + '</p>' +
      sourceText(d) +
      '<div class="confirm-columns"><div><p class="confirm-info">' + icon('info') + 'Confirm the below fields.</p>' +
      d.fields.map((f) => fieldRow(d, f)).join('') + notesCard(d) + '</div>' + result(d) + '</div>' +
      (errors[d.id] ? '<p class="error" role="alert">' + esc(errors[d.id]) + '</p>' : '') + '</div>' +
      '<footer class="confirm-actions"><button class="btn primary" type="button" data-publish="' + id + '"' +
      (d.allConfirmed && d.preview.ok ? '' : ' disabled') + '>' + (clash ? 'Publish anyway' : 'Publish to parties') + '</button>' +
      '<button class="btn" type="button" data-confirm-all="' + id + '"' + (canConfirm ? '' : ' disabled') + '>Confirm all</button>' +
      '<button class="btn" type="button" data-dismiss="' + id + '">Dismiss</button></footer></article>';
  }

  function addForm() {
    if (!adding) {
      return '<div class="inline"><button class="btn" type="button" data-adding="1">Add a direction</button>' +
        (notice ? '<span class="small ok" role="status">' + esc(notice) + '</span>' : '') + '</div>';
    }
    const opt = (val, text, cur) => '<option value="' + esc(val) + '"' + (cur === val ? ' selected' : '') + '>' + esc(text) + '</option>';
    return '<form class="dir add" data-add="1"><div class="dir-head"><b>Add a direction</b><span class="muted">Type or paste the words. The same patterns read them.</span></div>' +
      '<div class="dir-body">' +
      '<div class="inline"><label>Example <select data-in="example"><option value="">Choose one</option>' +
      EXAMPLES.map((x, i) => '<option value="' + i + '">' + esc(x.label) + '</option>').join('') + '</select></label></div>' +
      '<div class="inline"><label>Case <select data-in="caseId">' + view.cases.map((c) => opt(c.id, c.name + ' (' + c.areaLabel + ')', draft.caseId)).join('') + '</select></label>' +
      '<label>From a <select data-in="docTitle">' + opt('Written order', 'written order', draft.docTitle) + opt('Hearing transcript', 'hearing transcript', draft.docTitle) + '</select></label>' +
      '<label>Dated <input type="date" data-in="docDate" value="' + esc(draft.docDate || view.demoToday) + '"></label></div>' +
      '<label class="block">Words of the direction<textarea data-in="text" rows="3" maxlength="600" required>' + esc(draft.text) + '</textarea></label>' +
      '<div class="inline"><button class="btn primary" type="submit">Read direction</button><button class="btn" type="button" data-cancel="1">Cancel</button>' +
      (errors.add ? '<span class="error" role="alert">' + esc(errors.add) + '</span>' : '') + '</div></div></form>';
  }

  function recordRow(e) {
    const refYear = year(view.demoToday);
    const vacated = e.status === 'vacated';
    let when;
    let action;
    if (e.awaiting) {
      when = '<td colspan="2">Date pending (' + esc(e.awaiting.periodText) + ' after service)</td>';
      action = '<form class="inline" data-trigger="' + esc(e.id) + '"><input type="date" aria-label="Date of service" value="' + esc(view.demoToday) + '">' +
        '<button class="btn primary" type="submit">Record service</button></form>';
    } else {
      when = '<td>' + esc(short(e.date, refYear)) + '</td><td>' + (e.start ? esc(time12(e.start)) : 'All day') + '</td>';
      if (vacated) {
        action = '<span class="pill down">Vacated</span>';
      } else if (changing === e.id) {
        action = '<form class="inline" data-change="' + esc(e.id) + '"><input type="date" aria-label="New date" value="' + esc(e.date) + '">' +
          (e.kind === 'hearing' ? '<input type="time" aria-label="New time" value="' + esc(e.start || '') + '">' : '') +
          '<button class="btn primary" type="submit">Publish change</button><button class="btn" type="button" data-cancel="1">Cancel</button></form>';
      } else {
        action = '<span class="inline"><button class="btn" type="button" data-changing="' + esc(e.id) + '" aria-label="Change ' + esc(e.title) + '">Change</button>' +
          (e.kind === 'hearing' ? '<button class="btn" type="button" data-vacate="' + esc(e.id) + '" aria-label="Vacate ' + esc(e.title) + '">Vacate</button>' : '') + '</span>';
      }
    }
    return '<tr' + (vacated ? ' class="struck-row"' : '') + '>' + when + '<td>' + esc(e.title) +
      (e.venue ? '<br><span class="small muted">' + esc(e.venue) + '</span>' : '') +
      '</td><td>' + esc(e.caseName) + ' <span class="muted">· ' + esc(e.areaLabel) + '</span></td><td>' + action +
      (errors[e.id] ? ' <span class="error" role="alert">' + esc(errors[e.id]) + '</span>' : '') + '</td></tr>';
  }

  function auditTable() {
    return '<details' + (auditOpen ? ' open' : '') + ' id="audit"><summary>Audit trail (' + view.audit.length + ')</summary>' +
      '<p class="small muted gap">Every reading, confirmation, edit and publication, newest first. <a href="' + esc(CD.api) + '/audit.csv">Download (CSV)</a></p>' +
      '<div class="scroll"><table><thead><tr><th>Time</th><th>Who</th><th>Action</th><th>Detail</th></tr></thead><tbody>' +
      view.audit.map((a) => '<tr><td>' + clock(a.at, true) + '</td><td>' + esc(a.actor) + '</td><td>' + esc(a.action) + '</td><td>' + esc(a.detail) + '</td></tr>').join('') +
      '</tbody></table></div></details>';
  }

  // ---------- Date calculator ----------
  let calcOpen = false;
  let calc = null;
  let calcOut = '';

  function calcBlock() {
    if (!calc) calc = { area: 'civil', start: view.demoToday, amount: '14', unit: 'days' };
    const opt = (val, text, cur) => '<option value="' + val + '"' + (cur === val ? ' selected' : '') + '>' + text + '</option>';
    return '<details id="calc"' + (calcOpen ? ' open' : '') + '><summary>Date calculator</summary>' +
      '<p class="small muted gap">Count any period under a practice area\'s rule. Nothing here goes on the court record.</p>' +
      '<form class="inline gap" data-calc="1">' +
      '<label>Rule <select data-calc-in="area">' + opt('civil', 'Civil', calc.area) + opt('family', 'Family', calc.area) + opt('criminal', 'Criminal', calc.area) + '</select></label>' +
      '<label>From <input type="date" data-calc-in="start" value="' + esc(calc.start) + '"></label>' +
      '<label>Count <input type="number" min="1" max="365" class="narrow" data-calc-in="amount" value="' + esc(calc.amount) + '"></label>' +
      '<select data-calc-in="unit" aria-label="Unit">' + opt('working_days', 'working days', calc.unit) + opt('days', 'days', calc.unit) + opt('weeks', 'weeks', calc.unit) + '</select>' +
      '<button class="btn primary" type="submit">Count</button></form>' +
      '<div class="result gap" id="calcOut" aria-live="polite">' + calcOut + '</div></details>';
  }

  async function runCalc() {
    const q = new URLSearchParams(calc).toString();
    try {
      const r = await fetch(CD.api + '/count?' + q, { cache: 'no-store' });
      const p = await r.json();
      if (!r.ok) throw new Error(p.error || 'Could not count that.');
      calcOut = '<p class="due">' + esc(p.dueLong) + '</p>' + CD.tiles(p) +
        '<p class="small muted">' + esc(p.periodText) + ' from ' + esc(short(calc.start)) + '. ' + esc(CD.skippedText(p)) + '</p>' +
        '<ul>' + p.basis.map((b) => '<li>' + esc(b) + '</li>').join('') + '</ul>' +
        (p.warnings || []).map((w) => '<p class="error">' + esc(w) + '</p>').join('') +
        '<p class="small"><a href="' + esc(p.sourceUrl) + '" target="_blank" rel="noopener">' + esc(p.citation) + '</a></p>';
    } catch (e) {
      calcOut = '<p class="error">' + esc(e.message) + '</p>';
    }
    const out = document.getElementById('calcOut');
    if (out) out.innerHTML = calcOut;
  }

  function render() {
    if (!embedded) document.getElementById('demoTag').textContent = 'Demo. Not a court system. Demo date: ' + view.demoTodayLong + '.';
    const keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset : {};
    const events = view.events.slice().sort((x, y) => (x.date || '9999').localeCompare(y.date || '9999'));
    main.innerHTML =
      '<section><h2 class="h">Directions to confirm (' + view.directions.length + ')</h2>' +
      (view.directions.length
        ? '<div class="stack">' + view.directions.map(directionCard).join('') + '</div>'
        : '<p class="muted">Nothing waiting. Every direction has been confirmed and published.</p>') +
      '<div class="gap">' + addForm() + '</div></section>' +
      '<section><h2 class="h">On the court record</h2><div class="scroll"><table>' +
      '<thead><tr><th>Date</th><th>Time</th><th>Event</th><th>Case</th><th>Action</th></tr></thead><tbody>' +
      events.map(recordRow).join('') + '</tbody></table></div></section>' +
      '<section>' + calcBlock() + '</section>' +
      '<section>' + auditTable() + '</section>';
    // Put the keyboard where the person is working: an open editor first,
    // otherwise back on the row they just confirmed or edited.
    const editorField = main.querySelector('.editor input, .editor select, form[data-change] input');
    const want = focusAfter || (keep.confirm ? { attr: 'confirm', dir: keep.confirm, key: keep.key } :
      keep.edit ? { dir: keep.edit, key: keep.key } : null);
    focusAfter = null;
    if (editorField) editorField.focus();
    else if (want) {
      const again = main.querySelector('[data-' + (want.attr || 'edit') + '="' + want.dir + '"][data-key="' + want.key + '"]');
      if (again) again.focus();
    } else if (keep.month) {
      const nav = main.querySelector('[data-month="' + keep.month + '"][data-by="' + keep.by + '"]:not(:disabled)');
      (nav || main.querySelector('[data-month="' + keep.month + '"]:not(:disabled)'))?.focus();
    } else if (keep.notes) {
      const box = document.getElementById('notes-' + keep.notes);
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    } else if (keep.confirmAll) {
      const publish = main.querySelector('[data-publish="' + keep.confirmAll + '"]:not(:disabled)');
      (publish || main.querySelector('[data-edit="' + keep.confirmAll + '"]'))?.focus();
    }
  }

  // After saving or cancelling an edit, the keyboard goes back to that field's Edit button.
  let focusAfter = null;
  let busy = false;

  async function act(id, fn, after) {
    if (busy) return;
    busy = true;
    main.setAttribute('aria-busy', 'true');
    delete errors[id];
    notice = '';
    try {
      view = await fn();
      editing = null;
      changing = null;
      if (after) after(view);
    } catch (e) {
      errors[id] = e.message;
    }
    busy = false;
    main.removeAttribute('aria-busy');
    render();
  }

  // Notes save quietly in the background; publishing sends them again anyway.
  async function saveNotes(id) {
    const n = notesDraft.get(id);
    if (!n) return;
    try {
      const fresh = (await postJson('/judge/directions/' + id + '/notes', n)).directions.find((x) => x.id === id);
      const mine = view.directions.find((x) => x.id === id);
      if (fresh && mine) Object.assign(mine, { notes: fresh.notes, submissionIds: fresh.submissionIds });
    } catch (e) {
      errors[id] = e.message;
      render();
    }
  }

  main.addEventListener('change', (ev) => {
    const { confirm, key, notes, sub } = ev.target.dataset;
    if (notes) { saveNotes(notes); return; }
    if (sub) {
      const d = view.directions.find((x) => x.id === sub);
      const ids = [...main.querySelectorAll('[data-sub="' + sub + '"]:checked')].map((box) => box.value);
      notesDraft.set(sub, { notes: notesOf(d).notes, submissionIds: ids });
      saveNotes(sub);
      return;
    }
    if (!confirm) return;
    if (busy) { ev.target.checked = !ev.target.checked; return; }
    const confirmed = ev.target.checked;
    focusAfter = { attr: 'confirm', dir: confirm, key };
    main.querySelector('[data-publish="' + confirm + '"]').disabled = true;
    act(confirm, () => postJson('/judge/directions/' + confirm + '/confirm', { key, confirmed }));
  });

  main.addEventListener('click', (ev) => {
    const t = ev.target.closest('button');
    if (!t || busy) return;
    const ds = t.dataset;
    if (ds.month) {
      const d = view.directions.find((direction) => direction.id === ds.month);
      const month = CD.addDays(monthOf(d) + '-01', Number(ds.by) < 0 ? -1 : 32).slice(0, 7);
      calendarMonths.set(d.id, { due: d.preview.due, month });
      render();
    } else if (ds.confirmAll) act(ds.confirmAll, () => postJson('/judge/directions/' + ds.confirmAll + '/confirm-all'));
    else if (ds.dismiss) act(ds.dismiss, () => postJson('/judge/directions/' + ds.dismiss + '/dismiss'));
    else if (ds.schedule) openSchedule(ds.schedule, { dir: ds.schedule, key: 'date' });
    else if (ds.edit) {
      const d = view.directions.find((x) => x.id === ds.edit);
      const picks = d?.preview.hearing && (ds.key === 'time' || (ds.key === 'date' && d.type !== 'refix'));
      if (picks) openSchedule(d.id, { dir: d.id, key: ds.key });
      else { editing = { dir: ds.edit, key: ds.key }; render(); }
    }
    else if (ds.cancel) { focusAfter = editing; editing = null; changing = null; adding = false; delete errors.add; render(); }
    else if (ds.publish) {
      const d = view.directions.find((x) => x.id === ds.publish);
      act(ds.publish, () => postJson('/judge/directions/' + ds.publish + '/publish', notesOf(d)), () => notesDraft.delete(ds.publish));
    }
    else if (ds.changing) { changing = ds.changing; render(); }
    else if (ds.vacate) act(ds.vacate, () => postJson('/judge/events/' + ds.vacate + '/vacate'));
    else if (ds.adding) {
      adding = true;
      notice = '';
      render();
      const first = main.querySelector('form[data-add] select');
      if (first) first.focus();
    }
  });

  // Escape closes an open editor, as it would a dialog.
  main.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || (!editing && !changing)) return;
    focusAfter = editing;
    editing = null;
    changing = null;
    render();
  });

  main.addEventListener('toggle', (ev) => {
    if (ev.target.id === 'audit') auditOpen = ev.target.open;
    if (ev.target.id === 'calc') { calcOpen = ev.target.open; if (calcOpen && !calcOut) runCalc(); }
  }, true);

  // Keep what is typed in the add form across redraws, and fill it from an example.
  main.addEventListener('input', (ev) => {
    if (ev.target.dataset.calcIn) { calc[ev.target.dataset.calcIn] = ev.target.value; return; }
    const notesFor = ev.target.dataset.notes;
    if (notesFor) {
      const d = view.directions.find((x) => x.id === notesFor);
      notesDraft.set(notesFor, { notes: ev.target.value, submissionIds: notesOf(d).submissionIds });
      document.getElementById('count-' + notesFor).textContent = countText(ev.target.value);
      return;
    }
    const form = ev.target.closest('form[data-add]');
    if (!form) return;
    const name = ev.target.dataset.in;
    if (name === 'example') {
      const x = EXAMPLES[+ev.target.value];
      if (x) { draft = { caseId: x.caseId, docTitle: x.docTitle, docDate: view.demoToday, text: x.text }; delete errors.add; render(); }
      return;
    }
    if (name) draft[name] = ev.target.value;
  });

  main.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (busy) return;
    const form = ev.target;
    const val = (name) => { const el = form.querySelector('[data-in="' + name + '"]'); return el ? el.value : undefined; };
    if (form.dataset.calc) { runCalc(); return; }
    if (form.dataset.save) {
      const key = form.dataset.key;
      let value;
      if (key === 'period') value = { amount: Number(val('amount')), unit: val('unit') };
      else if (key === 'from') value = { kind: val('kind'), date: val('fromDate') };
      else if (val('oldDate') !== undefined) value = { date: val('value'), oldDate: val('oldDate') };
      else value = val('value');
      focusAfter = { dir: form.dataset.save, key };
      act(form.dataset.save, () => postJson('/judge/directions/' + form.dataset.save + '/field', { key, value }));
    } else if (form.dataset.trigger) {
      act(form.dataset.trigger, () => postJson('/judge/events/' + form.dataset.trigger + '/trigger', { date: form.querySelector('input').value }));
    } else if (form.dataset.change) {
      const inputs = form.querySelectorAll('input');
      act(form.dataset.change, () => postJson('/judge/events/' + form.dataset.change + '/change', { date: inputs[0].value, time: inputs[1] ? inputs[1].value : '' }));
    } else if (form.dataset.add) {
      draft = { caseId: val('caseId'), docTitle: val('docTitle'), docDate: val('docDate'), text: val('text') };
      act('add', () => postJson('/judge/directions', draft), (v) => {
        adding = false;
        notice = v.added === 1 ? '1 direction read. Check it above.' : v.added + ' directions read. Check them above.';
        draft = { caseId: draft.caseId, docTitle: draft.docTitle, docDate: '', text: '' };
      });
    }
  });

  // ---------- Date picker for hearings ----------
  // Shows the month, then one day: the courtroom, the judicial officer and
  // counsel, each as busy or free. Busy is all anyone sees; never why.
  // A clash is a warning only: the officer can still use the time.
  const picker = document.createElement('dialog');
  picker.className = 'sched';
  picker.setAttribute('aria-labelledby', 'schedTitle');
  document.body.append(picker);
  const DAY_START = 8 * 60 + 30;
  const DAY_END = 17 * 60;
  const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const pct = (m) => ((Math.min(Math.max(m, DAY_START), DAY_END) - DAY_START) / (DAY_END - DAY_START) * 100).toFixed(3) + '%';
  const monthStart = (iso) => iso.slice(0, 7) + '-01';

  function busyOn(row, date) {
    const out = [];
    for (const slot of row.slots) {
      const from = slot.start.slice(0, 10);
      const to = slot.end.slice(0, 10);
      if (from > date || to < date) continue;
      const a = from < date ? 0 : mins(slot.start.slice(11, 16));
      const b = to > date ? 24 * 60 : mins(slot.end.slice(11, 16));
      if (b > a) out.push([a, b]);
    }
    return out;
  }

  function busyRows(date, t) {
    return sched.data.rows.filter((row) => busyOn(row, date).some(([a, b]) => a < t + sched.dur && b > t));
  }

  function courtDay(date) {
    const day = sched.data.days.find((x) => x.date === date);
    return day && !day.unavailable;
  }

  function inCourtHours(t) {
    return sched.data.courtHours.some(([a, b]) => mins(a) <= t && t + sched.dur <= mins(b));
  }

  function nextFree() {
    const from = mins(sched.time);
    for (const day of sched.data.days) {
      if (day.date < sched.date || day.unavailable) continue;
      for (const [a, b] of sched.data.courtHours) {
        for (let t = Math.ceil(mins(a) / 15) * 15; t + sched.dur <= mins(b); t += 15) {
          if (day.date === sched.date && t <= from) continue;
          if (!busyRows(day.date, t).length) return { date: day.date, time: hhmm(t) };
        }
      }
    }
    return null;
  }

  const rowName = (row) => row.label.split(' \u00b7 ')[0];
  const dayTitle = (iso) => CD.DOW_LONG[CD.dow(iso)] + ' ' + CD.dayNum(iso) + ' ' + CD.MON_LONG[+iso.slice(5, 7) - 1];
  const slotText = (date, time) => short(date, year(view.demoToday)) + ', ' + hearingClock(time);

  function pickerMonth() {
    const month = sched.month;
    const first = month + '-01';
    const start = CD.addDays(first, -CD.dow(first));
    const length = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
    const weeks = Math.ceil((CD.dow(first) + length) / 7);
    const days = new Map((sched.data?.days || []).map((x) => [x.date, x]));
    const cells = Array.from({ length: weeks * 7 }, (_, i) => {
      const date = CD.addDays(start, i);
      if (!date.startsWith(month)) return '<span class="sched-day outside" aria-hidden="true">' + CD.dayNum(date) + '</span>';
      const info = days.get(date) || {};
      const weekend = CD.dow(date) === 0 || CD.dow(date) === 6;
      const cls = ['sched-day', date === view.demoToday && 'today', date === sched.date && 'chosen',
        info.unavailable && (weekend ? 'weekend' : 'off'), info.mostlyBooked && 'full'].filter(Boolean).join(' ');
      const label = fullDate(date) + (info.unavailable ? ', not available' : info.mostlyBooked ? ', mostly booked' : '');
      return '<button type="button" class="' + cls + '" data-sday="' + date + '" aria-label="' + esc(label) + '"' +
        (date === sched.date ? ' aria-pressed="true"' : '') + (info.unavailable ? ' disabled' : '') + '>' + CD.dayNum(date) + '</button>';
    });
    const name = CD.MON_LONG[+month.slice(5) - 1] + ' ' + month.slice(0, 4);
    return '<div class="sched-month"><div class="sched-month-head"><b>' + esc(name) + '</b><span>' +
      '<button type="button" class="sched-arrow" data-smonth="-1" aria-label="Previous month">' + icon('up') + '</button>' +
      '<button type="button" class="sched-arrow" data-smonth="1" aria-label="Next month">' + icon('down') + '</button></span></div>' +
      '<div class="sched-month-grid" role="group" aria-label="' + esc(name) + '">' +
      CD.DOW.map((day) => '<b aria-hidden="true">' + day.slice(0, 2) + '</b>').join('') + cells.join('') + '</div></div>';
  }

  function pickerDay() {
    const date = sched.date;
    const t = mins(sched.time);
    const hours = [];
    for (let m = Math.ceil(DAY_START / 60) * 60; m < DAY_END; m += 60) hours.push(m);
    const hourLabel = (m) => { const h = m / 60; return h === 12 ? '12 PM' : h === 9 ? '9 AM' : String(h > 12 ? h - 12 : h); };
    const breaks = [];
    const sitting = sched.data.courtHours.map(([a, b]) => [mins(a), mins(b)]);
    sitting.forEach(([, end], i) => { if (sitting[i + 1]) breaks.push([end, sitting[i + 1][0]]); });
    const rows = sched.data.rows.map((row) => {
      const busy = busyOn(row, date);
      const [name, ...rest] = row.label.split(' \u00b7 ');
      const said = busy.length ? 'busy ' + busy.map(([a, b]) => a === 0 && b === 1440 ? 'all day'
        : hearingClock(hhmm(a)) + ' to ' + hearingClock(hhmm(Math.min(b, 1439)))).join(', ') : 'free';
      return '<div class="sched-name"><span>' + esc(name) + '</span>' + (rest.length ? '<small>' + esc(rest.join(' \u00b7 ')) + '</small>' : '') + '</div>' +
        '<div class="sched-track" data-strack="1" role="img" aria-label="' + esc(name + ': ' + said) + '">' +
        busy.filter(([a, b]) => b > DAY_START && a < DAY_END).map(([a, b]) =>
          '<i style="left:' + pct(a) + ';right:calc(100% - ' + pct(b) + ')"></i>').join('') + '</div>';
    });
    const n = sched.data.rows.length;
    const clash = busyRows(date, t);
    const warnings = [];
    if (!courtDay(date)) warnings.push('Not a court day.');
    else if (!inCourtHours(t)) warnings.push('Outside court hours.');
    clash.forEach((row) => warnings.push(row.kind === 'room' ? rowName(row) + ' is booked at this time.' : rowName(row) + ' is busy at this time.'));
    const free = warnings.length ? nextFree() : null;
    return '<div class="sched-day-head"><b>' + esc(dayTitle(date)) + '</b><span>' +
      '<button type="button" class="sched-arrow" data-sstep="-1" aria-label="Previous day">' + icon('left') + '</button>' +
      '<button type="button" class="sched-arrow" data-sstep="1" aria-label="Next day">' + icon('right') + '</button></span></div>' +
      '<div class="sched-grid" style="--rows:' + n + '">' +
      '<div class="sched-bg" aria-hidden="true">' + hours.map((m) => '<span style="left:' + pct(m) + '"><b>' + hourLabel(m) + '</b></span>').join('') +
      breaks.map(([a, b]) => '<em style="left:' + pct(a) + ';right:calc(100% - ' + pct(b) + ')"></em>').join('') + '</div>' +
      '<span></span><span></span>' + rows.join('') +
      '<div class="sched-now' + (clash.length ? ' clash' : '') + '" aria-hidden="true" style="left:' + pct(t) +
      ';right:calc(100% - ' + pct(t + sched.dur) + ')"></div></div>' +
      '<div class="sched-times"><label class="confirm-sr" for="schedTime">Start time</label>' +
      '<input id="schedTime" type="time" step="900" min="08:00" max="18:00" value="' + esc(sched.time) + '" data-stime="1">' +
      '<span>to ' + esc(hearingClock(hhmm(t + sched.dur))) + '</span></div>' +
      (warnings.length ? '<div class="confirm-warn sched-warn" role="status">' + icon('warn') + '<div>' +
        warnings.map((w) => '<p>' + esc(w) + '</p>').join('') + '</div></div>' : '') +
      (free ? '<p class="sched-free">Next time everyone is free: <button type="button" class="confirm-link" data-snext="' +
        free.date + 'T' + free.time + '">' + esc(slotText(free.date, free.time)) + '</button></p>' : '');
  }

  function renderPicker() {
    const keep = picker.contains(document.activeElement) ? Object.assign({}, document.activeElement.dataset) : {};
    const body = !sched.data ? '<p class="sched-loading" role="status">Loading calendars.</p>'
      : '<div class="sched-body">' + pickerMonth() + '<div class="sched-right">' + pickerDay() + '</div></div>';
    picker.innerHTML = '<form method="dialog" class="sched-form"><div class="sched-content">' +
      '<h2 id="schedTitle">' + esc(sched.title) + '</h2><p class="sched-caption">' + esc(sched.caption) + '</p>' + body +
      (sched.error ? '<p class="error" role="alert">' + esc(sched.error) + '</p>' : '') + '</div>' +
      '<footer class="sched-foot"><button class="btn primary" type="button" data-suse="1"' + (sched.data && !sched.busy ? '' : ' disabled') + '>Use ' +
      esc(slotText(sched.date, sched.time)) + '</button><button class="btn" value="cancel">Cancel</button></footer></form>';
    const [name] = Object.keys(keep);
    const again = name && picker.querySelector('[data-' + name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()) + '="' + keep[name] + '"]');
    (again || picker.querySelector('[aria-pressed="true"]'))?.focus();
  }

  async function loadPicker(date) {
    const from = monthStart(date);
    if (sched.data && date >= sched.data.from && date <= sched.data.to) return;
    const to = CD.addDays(from, 61);
    sched.data = null;
    renderPicker();
    try {
      const data = await getJson('/judge/directions/' + sched.id + '/scheduling?from=' + from + '&to=' + to);
      if (!sched) return;
      sched.data = Object.assign(data, { from, to });
    } catch (e) {
      if (!sched) return;
      sched.error = 'Could not load the calendars.';
      sched.data = { from, to, days: [], rows: [], courtHours: [] };
    }
    renderPicker();
  }

  function openSchedule(id, returnTo) {
    const d = view.directions.find((x) => x.id === id);
    const h = d?.preview.hearing;
    if (!h) return;
    const field = (key) => d.fields.find((f) => f.key === key)?.value;
    const date = field('date') || d.preview.due || view.demoToday;
    const time = field('time') || h.start || '09:30';
    const dur = h.start && h.end ? Math.max(mins(h.end) - mins(h.start), 5) : 30;
    sched = { id, date, time, dur, month: date.slice(0, 7), data: null, returnTo,
      title: h.hearingType.replace(/^[A-Za-z]+ - /, ''), caption: [d.caseName, d.caseNumber, h.venueShort].join(' \u00b7 ') };
    renderPicker();
    picker.showModal();
    loadPicker(date);
  }

  function choose(date, time) {
    sched.date = date;
    if (time) sched.time = time;
    sched.month = date.slice(0, 7);
    if (sched.data && date >= sched.data.from && date <= sched.data.to) renderPicker();
    else loadPicker(date);
  }

  picker.addEventListener('click', async (ev) => {
    if (!sched) return;
    const track = ev.target.closest('[data-strack]');
    if (track) {
      const box = track.getBoundingClientRect();
      const at = DAY_START + (ev.clientX - box.left) / box.width * (DAY_END - DAY_START);
      choose(sched.date, hhmm(Math.min(Math.max(Math.floor(at / 15) * 15, DAY_START), DAY_END - sched.dur)));
      return;
    }
    const t = ev.target.closest('button');
    if (!t) return;
    const ds = t.dataset;
    if (ds.sday) choose(ds.sday);
    else if (ds.smonth) {
      sched.month = CD.addDays(sched.month + '-01', Number(ds.smonth) < 0 ? -1 : 32).slice(0, 7);
      if (sched.data && sched.month + '-01' >= sched.data.from && sched.month + '-28' <= sched.data.to) renderPicker();
      else loadPicker(sched.month + '-01');
    } else if (ds.sstep) choose(CD.addDays(sched.date, Number(ds.sstep)));
    else if (ds.snext) choose(ds.snext.slice(0, 10), ds.snext.slice(11));
    else if (ds.suse) {
      sched.busy = true;
      sched.error = '';
      renderPicker();
      try {
        view = await postJson('/judge/directions/' + sched.id + '/schedule', { date: sched.date, time: sched.time });
        focusAfter = sched.returnTo;
        picker.close();
        render();
      } catch (e) {
        sched.busy = false;
        sched.error = e.message;
        renderPicker();
      }
    }
  });

  picker.addEventListener('change', (ev) => {
    if (ev.target.dataset.stime && /^\d\d:\d\d$/.test(ev.target.value)) choose(sched.date, ev.target.value);
  });

  picker.addEventListener('close', () => {
    const back = sched?.returnTo;
    sched = null;
    if (back) main.querySelector('[data-edit="' + back.dir + '"][data-key="' + back.key + '"]')?.focus();
  });

  async function load() {
    try { view = await getJson('/judge'); notesDraft.clear(); errors = {}; editing = null; changing = null; adding = false; notice = ''; render(); }
    catch (e) { main.innerHTML = '<p class="error">Could not load the court record.</p>'; }
  }
  load();
})();
