// PPT 편집기 화면(genoffice/slides/)에 더하는 것 — build-personal.mjs 가 화면 다리(hwpx-preload.js) 뒤에 붙인다.
// 저장하지 않은 수정의 안내(한 줄에 하나): 되살린 것은 [버리기]로 저장된 판에 돌아가고, 되살리지 않은 것(그 뒤 문서가 바뀜·다른 탭의 수정)은 파일로 받거나 버린다 — 지금 고치는 글은 건드리지 않는다.
// PC 에 있는데 이름만으로는 그려지지 않는 글꼴을 서비스 워커와 같은 이름으로 부른다(office-pc-fonts.js) — 첫 장을 그리기 전에 끝낸다
window.__hwpxPagesFonts = list => Promise.all((list || []).map(({ family, source, weight }) => { const face = new FontFace(family, source, { weight }); document.fonts.add(face); return face.load().catch(() => document.fonts.delete(face)); }));
window.__hwpxPagesRecovered = ({ copy, at, stale, changed }) => {
  const doc = encodeURIComponent(new URLSearchParams(location.search).get('doc') || ''), base = '/api/office/' + doc + '/app/recovery/' + encodeURIComponent(copy);
  let box = document.getElementById('hwpx-app-recovered');
  if (!box) { box = document.createElement('div'); box.id = 'hwpx-app-recovered'; box.setAttribute('role', 'status'); document.body.append(box); }
  const row = document.createElement('div'), text = document.createElement('span'), when = at ? new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  text.textContent = !stale ? `저장하지 않은 수정(${when})을 되살렸습니다.` : changed ? `저장하지 않은 수정(${when})이 남아 있습니다. 그 뒤 문서가 바뀌어 되살리지 않았습니다.` : `다른 탭에서 저장하지 않은 수정(${when})이 남아 있습니다.`;
  const close = () => { row.remove(); if (!box.children.length) box.remove(); };
  const button = (label, run) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = () => Promise.resolve(run()).catch(error => { text.textContent = error.message; }); return b; };
  row.append(text);
  if (stale) row.append(button('파일로 받기', async () => {
    const answer = await fetch(base); if (!answer.ok) throw new Error('파일을 받지 못했습니다. 다시 시도해 주세요.');
    const link = document.createElement('a'); link.href = URL.createObjectURL(await answer.blob()); link.download = decodeURIComponent(/filename\*=UTF-8''([^;]+)/i.exec(answer.headers.get('content-disposition') || '')?.[1] || '저장 안 한 수정.pptx');
    link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }));
  row.append(button('버리기', async () => { const answer = await fetch(base + '/discard' + (stale ? '' : '?own=1'), { method: 'POST' }); if (!answer.ok) throw new Error((await answer.json().catch(() => ({}))).message || '버리지 못했습니다. 다시 시도해 주세요.'); if (stale) close(); else location.reload(); }), button('닫기', close));
  box.append(row);
};
