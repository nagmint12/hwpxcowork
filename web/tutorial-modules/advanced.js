// 기능별 튜토리얼 단계. 실행기와 코스 구성은 이 파일 밖에서 관리합니다.
import { ADVANCED_TASKS } from '../tutorial-advanced-tasks.js';
import { requestControl } from '../tutorial-targets.js';
import { typeTutorialPrompt } from '../tutorial-motion.js';
import { stepHelpers, el, tutorialExampleAction } from './common.js';

let advancedKey = null; let advancedKeyLoading = null;
function loadAdvancedKey() {
  if (advancedKey || advancedKeyLoading) return advancedKeyLoading;
  advancedKeyLoading = fetch('/tutorial-assets/ai-advanced-key.json').then((r) => (r.ok ? r.json() : null)).then((k) => { advancedKey = k; return k; }).catch(() => null);
  return advancedKeyLoading;
}

export function buildAdvanced(env, tasks = ADVANCED_TASKS) {
  const { d, s, ctx, focusIn, rectOf, pad, q, frameRect, selectFor, locate } = env;
  const { finish, intro } = stepHelpers(env);
  if (!env.describe) loadAdvancedKey();
  const titleOf = (task) => task.target.table || task.target.figure || task.target.para || '문서 전체';
  const reqOf = (rid) => (rid != null ? (s.requests || []).find((r) => r.rid === rid) : null);
  const ridOf = (task) => ctx[`rid${task.id}`];
  const newRequest = (task) => reqOf(ridOf(task))
    || (!env.moduleKey && [...(s.requests || [])].reverse().find(r => r.tutorialStep === task.id))
    || (ctx[`before${task.id}`] && [...(s.requests || [])].reverse().find((r) => r.tutorialStep === task.id && !ctx[`before${task.id}`].includes(r.rid)));
  const finished = (task) => ['done', 'failed', 'cancelled'].includes(reqOf(ridOf(task))?.status);
  const propsOf = (task) => (s.proposals || []).filter((p) => p.rid === ridOf(task));
  const pendingOf = (task) => propsOf(task).filter(p => p.status === 'pending' && !d.proposalDone?.(p));
  const completed = task => reqOf(ridOf(task))?.status === 'done' && propsOf(task).length > 0 && propsOf(task).every(p => p.status === 'applied' || (p.status === 'pending' && d.proposalDone?.(p)));
  const showRequest = (rid) => { const r = reqOf(rid); if (!r) return; s.tab = 'ai'; s.activeRid = r.rid; s.active = { kind: 'request', id: String(r.rid) }; s.panelPing = (Number(s.panelPing) || 0) + 1; };
  const sendButton = () => q('.composer-win .cmp-send');
  const attachmentsOf = (task) => (task.attach || []).flatMap((part) => (s.attachments || []).filter((a) => String(a.name || '').toLowerCase().includes(String(part).toLowerCase())).map((a) => a.aid)).filter((aid, k, all) => all.indexOf(aid) === k);
  const attachNames = (task) => (task.attach || []).flatMap((part) => (s.attachments || []).filter((a) => String(a.name || '').toLowerCase().includes(String(part).toLowerCase())).map((a) => a.name));
  const chips = () => q('.composer-win .cmp-chips');
  async function targetOf(task) {
    if (task.target.doc) return { scope: 'document', display: '문서 전체', refs: [] };
    const target = await selectFor(titleOf(task));
    if (!target) throw new Error(`‘${titleOf(task)}’을(를) 문서에서 찾지 못했습니다`);
    return target;
  }
  let typing = null;
  async function typePrompt(task, stepTitle, instant = false) {
    const ticket = env.stepIdentity?.();
    const composer = s.composer; const me = typing = {};
    try {
      await typeTutorialPrompt({ composer, text: task.prompt,
        current: () => (!env.stepIdentity || env.stepIdentity() === ticket) && typing === me && s.composer === composer && env.isCurrentStep?.(stepTitle) !== false,
        reduced: instant || env.motionReduced || (() => false) });
    } finally { if (typing === me) typing = null; }
  }
  async function openTask(task, stepTitle, instant = false, { awaitTyping = true } = {}) {
    const ticket = env.stepIdentity?.();
    if (s.composer?.tutorialStep === task.id || newRequest(task)) return;
    const t = await targetOf(task);
    if ((env.stepIdentity && env.stepIdentity() !== ticket) || env.isCurrentStep?.(stepTitle) === false || s.composer?.tutorialStep === task.id) return;
    d.openComposer(t, 'instruct', { instruction: '', tutorialStep: task.id, attachments: attachmentsOf(task) });
    const run = typePrompt(task, stepTitle, instant);
    if (awaitTyping) await run;
    else run.catch(() => {});
  }
  const keyLines = (task) => {
    const k = advancedKey; if (!k) return null;
    if (task.id === 'S3') return ['심어 둔 오탈자', ...k.typos.map((t) => `${t.wrong} → ${t.right}`)];
    if (task.id === 'S4') return ['심어 둔 오류', ...k.mismatches.map((m) => `${m.where}: ${m.text} → ${m.right}(${m.table})`), ...k.overclaims.map((o) => `「${o.text}」 — ${o.why}`)];
    return null;
  };
  const keyBox = (task) => (root) => {
    const lines = finished(task) ? keyLines(task) : null; if (!lines) return;
    const box = el('details', null, 'tour-practice'); box.append(el('summary', `정답 보기 — ${lines[0]}`));
    const ul = el('ul'); for (const line of lines.slice(1)) ul.append(el('li', line)); box.append(ul); root.append(box);
  };
  const steps = [];
  tasks.forEach((task, n) => {
    const name = `${n + 1}. ${task.title}`; const askTitle = `${name} — AI에게 요청`;
    const askIndex = steps.length + 1;
    const lead = () => { const names = attachNames(task); return [task.why, names.length ? `첨부: ${names.map((x) => `「${x}」`).join(' ')}` : ''].filter(Boolean).join(' '); };
    const askText = (line) => (lead() ? `${lead()}\n${line}` : line);
    steps.push({ title: askTitle, press: '보내기', pressHidden: () => !!typing,
      text: () => askText(!s.composer ? '아래 [대신 예시 작성하기]를 누르면 요청 창을 열고 예시를 입력합니다.' : typing ? (task.attach ? 'AI에게 보낼 요청을 입력하고 있습니다… 금빛 테두리가 함께 보낼 첨부입니다.' : 'AI에게 보낼 요청을 입력하고 있습니다…') : '요청을 다 적었습니다. 초록 테두리의 [보내기]를 누르세요.'),
      enter: () => {
        ctx[`before${task.id}`] ||= (s.requests || []).map((r) => r.rid);
        if (!task.target.doc) { const at = locate(titleOf(task)); if (at) focusIn(d, at, { quiet: true }); }
        // 타이핑 연출 중에도 안내 카드의 이전/다시 하기 버튼이 잠기지 않도록 창만 연 뒤 타이핑은 비동기로 이어간다.
        return openTask(task, askTitle, false, { awaitTyping: false }).catch(() => { /* [대신 예시 작성하기]로 다시 */ });
      },
      leave: () => { try { d.closeWindow?.('composer'); } catch { /* 이미 닫힘 */ } },
      ring: () => (typing ? (task.attach ? pad(rectOf(chips()), 4) : pad(rectOf(q('.composer-win .cmp-instr')), 4)) : pad(rectOf(sendButton()), 4)), open: () => rectOf(q('.composer-win')) || frameRect(),
      motion: () => {
        if (s.composer?.phase !== 'edit') return null;
        const targetEl = typing ? q('.composer-win .cmp-instr') : sendButton();
        return targetEl ? { rect: rectOf(targetEl), mode: typing ? 'typing' : 'click', ...(typing ? {} : { press: '보내기' }) } : null;
      },
      action: tutorialExampleAction(task.prompt, () => s.composer?.tutorialStep === task.id ? typePrompt(task, askTitle, false) : openTask(task, askTitle, false)),
      until: () => { const r = newRequest(task); if (r) ctx[`rid${task.id}`] = r.rid; return !!r && !s.sending; },
      lost: () => !newRequest(task) && !task.target.doc && !locate(titleOf(task)) ? askIndex : null });
    steps.push({ title: `${name} — 결과 반영`, press: '남은 제안 반영', wait: true, idle: () => finished(task),
      reviewApplied: () => propsOf(task),
      reviewWait: () => {
        if (!pendingOf(task).length) return false;
        const applied = propsOf(task).filter((p) => p.status === 'applied').length; const now = Date.now();
        if (ctx[`applied${task.id}`] !== applied) { ctx[`applied${task.id}`] = applied; ctx[`appliedAt${task.id}`] = now; }
        return now - (ctx[`appliedAt${task.id}`] || 0) < 3000;
      },
      text: () => {
        const r = reqOf(ridOf(task));
        if (!r || !finished(task)) return 'AI에게 보내고 답변을 기다리는 중입니다…';
        if (r.status !== 'done') return `답변을 넣지 못했습니다${r.error ? `: ${r.error}` : ''}. [다시 요청]을 누르거나 [다시 하기]로 요청부터 다시 하세요.`;
        const what = [propsOf(task).length ? `제안 ${propsOf(task).length}건` : '', (r.comments || []).length ? `메모 ${r.comments.length}건` : ''].filter(Boolean).join(' · ') || '결과';
        if (pendingOf(task).length && propsOf(task).some((p) => p.status === 'applied')) return `남은 제안 ${pendingOf(task).length}건을 반영해 주세요. 반영할 수 없으면 [다시 하기]로 결과를 되돌리세요.`;
        return pendingOf(task).length
          ? `AI가 ${what}을 남겼습니다. ${task.look} 초록 테두리의 [남은 ${pendingOf(task).length}건 반영]을 누르면 바뀐 본문으로 이동해 보여 줍니다.`
          : `AI가 ${what}을 남겼습니다. ${task.look}`;
      },
      enter: () => { try { d.closeWindow('composer'); } catch { /* 이미 닫힘 */ } showRequest(ridOf(task)); },
      ring: () => pad(rectOf(requestControl(document, ridOf(task))), 4) || pad(rectOf(q(`.result[data-rid="${ridOf(task)}"]`)), 2),
      click: () => requestControl(document, ridOf(task)),
      open: () => rectOf(q('.panel')),
      reveal: () => requestControl(document, ridOf(task)),
      motion: () => { const el = requestControl(document, ridOf(task)); return el ? { rect: rectOf(el), mode: 'click', press: '남은 제안 반영' } : null; },
      ...(['S3', 'S4'].includes(task.id) ? { example: keyBox(task) } : {}),
      until: () => completed(task),
      lost: () => {
        const r = reqOf(ridOf(task));
        if (!r || (r.status === 'done' && !propsOf(task).length)) return askIndex;
        if (propsOf(task).some(p => ['rejected', 'undone'].includes(p.status))) return askIndex + 1;
        return null;
      },
      action: { label: '다시 요청', show: () => ['failed', 'cancelled'].includes(reqOf(ridOf(task))?.status), run: () => d.retryRequest(reqOf(ridOf(task))) } });
  });
  steps.unshift(intro(`AI 활용 심화 — 선택한 AI 작업 ${tasks.length}가지`, `가상의 분석 보고서에서 ${tasks.map((t) => t.title).join(' → ')} 순서로 AI에게 맡깁니다. 화면 속 가상 커서와 타이핑 예시를 보고 [보내기]와 [모두 반영]을 직접 누르세요. 가상 커서는 클릭 위치만 보여 주며, 반영하면 바뀐 본문으로 이동합니다. 답변은 미리 준비한 예시라 AI 연결이나 사용료가 필요 없습니다. 수치는 모두 연습용 가상 자료입니다.`));
  steps.push({ ...finish, text: '선택한 AI 작업을 맡기고 반영해 보았습니다. 완료하면 연습 문서와 요청·제안·메모 기록을 내 문서함에 보관합니다.' });
  return steps;
}
