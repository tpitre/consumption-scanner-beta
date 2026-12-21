// Runs in the same offline page as review.js. Only the private file carries individual answers.
{
  const key = document.querySelector('meta[name="dsconsume-report-key"]').content;
  const survey = ['reviewer', 'effort', 'support', 'outcome'];
  const status = byId('worksheetStatus');
  const fileInput = byId('worksheetFile');
  const sampled = new Set([...sample, ...tokenSample]);
  const started = (a) => Boolean(a.correct || a.action || a.note);
  function row(id, index) {
    const finding = items[id];
    const { correct, action, note } = answers[id];
    return {
      position: index + 1,
      group: group(finding),
      file: finding.file,
      line: finding.line,
      column: finding.column,
      correct: correct ?? null,
      action: action ?? null,
      note: note ?? '',
    };
  }

  function worksheet() {
    return {
      privateWorksheet: 1,
      scannerVersion: scan.scannerVersion,
      reportKey: key,
      ...Object.fromEntries(survey.map((name) => [name, byId(name).value])),
      componentSample: sample.map(row),
      tokenSample: tokenSample.map(row),
      // Position outside the draws is one-based in the original findings array.
      other: answers.flatMap((a, id) => (!sampled.has(id) && started(a) ? [row(id, id)] : [])),
    };
  }

  function parseWorksheet(bytes) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const saved = JSON.parse(text);
    // JSON.parse keeps only the last value of a repeated field. Check keys
    // in the validated input, decoding escapes before comparing names.
    const objects = [];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '{') objects.push(new Set());
      else if (text[i] === '}') objects.pop();
      else if (text[i] === '"') {
        const start = i;
        while (text[++i] !== '"') {
          if (text[i] === '\\') i++;
        }
        let next = i + 1;
        while (/\s/.test(text[next] ?? '')) next++;
        if (text[next] !== ':') continue;
        const keys = objects.at(-1);
        const name = JSON.parse(text.slice(start, i + 1));
        if (keys.has(name)) throw Error('Repeated field');
        keys.add(name);
      }
    }
    return saved;
  }

  function requireFields(value, fields) {
    if (Object.keys(value).length !== fields.length || fields.some((k) => !Object.hasOwn(value, k)))
      throw Error('Unexpected worksheet fields');
  }

  function readRows(saved) {
    requireFields(saved, [
      'privateWorksheet',
      'scannerVersion',
      'reportKey',
      ...survey,
      'componentSample',
      'tokenSample',
      'other',
    ]);
    if (
      saved.privateWorksheet !== 1 ||
      saved.scannerVersion !== scan.scannerVersion ||
      saved.reportKey !== key
    )
      throw Error('Wrong report');
    for (const name of survey) {
      if (![...byId(name).options].some((o) => o.value === saved[name]))
        throw Error('Invalid selection');
    }
    const next = new Map();
    const correct = [null, 'yes', 'no', 'unsure'];
    const actions = [null, 'change', 'gap', 'keep', 'investigate', 'noise'];
    function check(entry, id, index) {
      if (!Number.isSafeInteger(id) || !items[id] || next.has(id)) throw Error('Invalid position');
      const expected = row(id, index);
      requireFields(entry, Object.keys(expected));
      for (const name of ['position', 'group', 'file', 'line', 'column']) {
        if (entry[name] !== expected[name]) throw Error('Wrong finding');
      }
      if (
        !correct.includes(entry.correct) ||
        !actions.includes(entry.action) ||
        typeof entry.note !== 'string' ||
        entry.note.length > byId('privateNote').maxLength
      ) {
        throw Error('Invalid answer');
      }
      next.set(id, { correct: entry.correct, action: entry.action, note: entry.note });
    }
    for (const [rows, ids] of [
      [saved.componentSample, sample],
      [saved.tokenSample, tokenSample],
    ]) {
      if (!Array.isArray(rows) || rows.length !== ids.length) throw Error('Incomplete sample');
      rows.forEach((entry, index) => check(entry, ids[index], index));
    }
    if (!Array.isArray(saved.other)) throw Error('Missing answers');
    for (const entry of saved.other) {
      if (!started(entry)) throw Error('Empty answer outside the sample');
      check(entry, entry.position - 1, entry.position - 1);
    }
    return next;
  }

  byId('saveWorksheet').onclick = () => {
    lockReviewer();
    const saved = worksheet();
    downloadJSON('dsconsume-private-worksheet.json', JSON.stringify(saved, null, 2));
    status.textContent =
      'Check your downloads for dsconsume-private-worksheet.json. Keep it private. Save again after any edits.';
  };
  byId('restoreWorksheet').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    if (!file) return;
    fileInput.value = '';
    let saved, next;
    try {
      saved = parseWorksheet(await file.arrayBuffer());
      next = readRows(saved);
    } catch {
      status.textContent =
        'Cannot restore. Keep this file and try an intact private worksheet from this exact review. Check for invalid UTF-8, repeated fields or unexpected data. Aggregate feedback cannot restore answers.';
      return;
    }
    if (answers.some(started) || survey.some((name) => byId(name).value !== 'unknown')) {
      status.textContent =
        'Cannot restore over existing work. Open this review in a fresh tab first.';
      return;
    }
    // Apply only after checking every row. Recompute all aggregate counts from these answers.
    for (const [id, answer] of next) answers[id] = answer;
    for (const name of survey) byId(name).value = saved[name];
    lockReviewer();

    // Finish the draws in order, then resume any work started outside either draw.
    // Untouched findings outside the draws are optional.
    const draws = ['sample', 'tokenSample'].filter((name) => queues[name]);
    const pendingDraw = draws.find((name) => queues[name].some((id) => !complete(id)));
    const pending = pendingDraw
      ? queues[pendingDraw].findIndex((id) => !complete(id))
      : order.findIndex((id) => started(answers[id]) && !complete(id));
    picker.value = pendingDraw ?? (pending >= 0 ? 'all' : (draws[0] ?? 'all'));
    changeQueue();
    if (pending >= 0) show(pending);
    status.textContent =
      'Restored ' +
      order.filter(complete).length +
      ' of ' +
      order.length +
      ' findings with both answers. Check your reviewer type and source record before using the totals.';
  };
}
