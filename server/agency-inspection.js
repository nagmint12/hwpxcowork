const list = value => Array.isArray(value) ? value.filter(Boolean) : [];
const short = (value, max = 100) => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : '';
const words = values => values.filter(Boolean).join(' · ');
const kinds = new Map([['form', '양식'], ['example', '작성 사례'], ['mixed', '양식과 작성 사례']]);
const time = s => typeof s === 'string' && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : null;

export function learningEvidence(m, regions, examples) {
  const roles = new Map();
  const styles = list(m.styles);
  for (const region of regions) {
    for (const l of region.levels) {
      const item = roles.get(l.role) || { role: l.role, count: 0, regions: new Set() };
      item.count += l.count;
      item.regions.add(region.n);
      roles.set(l.role, item);
    }
  }
  const repeated = [...roles.values()].filter(r => r.count > 1).sort((a, b) => b.count - a.count)
    .slice(0, 5).map(r => ({ role: r.role, count: r.count, regions: r.regions.size }));
  const fonts = [...new Set(styles.map(s => short(s.font, 60)).filter(Boolean))];
  const sizes = styles.map(s => s.sizePt).filter(n => Number.isFinite(n) && n > 0);
  return {
    learnedAt: time(m.source?.learnedAt), savedAt: time(m.savedAt),
    examples: examples.length, named: regions.filter(r => r.named).length,
    automatic: regions.filter(r => !r.named).length, repeated,
    fonts: fonts.slice(0, 5), fontCount: fonts.length, sizeRange: sizes.length ? [Math.min(...sizes), Math.max(...sizes)] : null,
  };
}

function comparable({ manifest: m, regions, name, instructions, paper, numbering }) {
  const rows = new Map();
  const put = (group, key, value) => {
    if (!key || !value) return;
    const id = group + '\0' + key;
    const row = rows.get(id) || { group, key, values: [] };
    row.values.push(value);
    rows.set(id, row);
  };
  put('서식', '이름', short(name));
  put('서식', '용지', paper);
  put('서식', '쪽 번호', numbering);
  for (const x of list(m.examples)) put('학습 자료', '예시 ' + Number(x.n), words([
    short(x.label), ...['paragraphs','tables','pictures'].map((k, i) => Number.isInteger(x.stats?.[k]) ? ['문단 ', '표 ', '그림 '][i] + x.stats[k] : ''),
  ]) || '예시 있음');
  for (const r of regions) {
    const shape = r.levels.map(l => l.level + '수준 ' + l.role + ' ' + l.count + '회').join(', ');
    put('영역', r.name, words([r.n + '번째', r.from + ' ~ ' + r.to, r.named ? '학습한 이름' : '자동 구분',
      r.start === 'page' && '새 쪽', r.start === 'section' && '새 구역', r.optional && '생략 가능',
      r.repeat && '반복 가능', r.varies && '주제별 조정', r.note, shape]));
  }
  for (const s of list(m.styles)) put('역할', short(s.name, 120), words(['예시 ' + (Number(s.example) || 1),
    short(s.from, 40), short(s.font), Number(s.sizePt) > 0 && Number(s.sizePt) + 'pt', s.bold === true && '굵게']));
  for (const [key, label] of [['slots', '입력 자리'], ['tables', '표'], ['images', '그림'], ['skeletons', '뼈대']]) {
    for (const x of list(m[key])) put(label, short(typeof x === 'string' ? x : x.name), words([
      '예시 ' + (Number(x.example) || 1), short(x.at || x.from, 50), short(x.to, 50), x.type === 'date' && '날짜',
      short(x.summary || x.use, 200),
    ]));
  }
  const basis = m.frame?.basis;
  put('학습 메모', '자료 유형', kinds.get(basis?.kind));
  put('학습 메모', '관찰 근거', short(basis?.observed, 500));
  put('학습 메모', '활용 제안', short(basis?.suggested, 500));
  const guide = String(instructions || '').split('## 예시 자료(서버가 적음)')[0].trim();
  return { rows, guide };
}

export function compareLearning(previous, latest) {
  const a = comparable(previous);
  const b = comparable(latest);
  const changes = [];
  const concise = s => s.length <= 500 ? s : s.slice(0, 499) + '…';
  for (const id of new Set([...a.rows.keys(), ...b.rows.keys()])) {
    const old = a.rows.get(id);
    const now = b.rows.get(id);
    const before = old?.values.join(' / ') || '';
    const after = now?.values.join(' / ') || '';
    if (before === after) continue;
    const { group, key } = now || old;
    changes.push({ group, key, before: concise(before), after: concise(after) });
  }
  return { previous: previous.version, latest: latest.version, changes, instructionsChanged: a.guide !== b.guide };
}
