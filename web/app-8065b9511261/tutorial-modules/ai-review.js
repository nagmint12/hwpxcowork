// 기능별 튜토리얼 단계. 실행기와 코스 구성은 이 파일 밖에서 관리합니다.
import { proposalControl } from '../tutorial-targets.js';
import { stepHelpers } from './common.js';

export function buildAiReview(env) {
  const { d, s, focusIn, rectOf, pad, q, inFrame, phraseRect } = env;
  const { finish, intro, top } = stepHelpers(env);
  const exampleInstruction = '조사 시기·인원·응답률은 그대로 두고, 이 문단 전체를 간결한 보고서 문체로 다듬어 줘';
  const aLead = () => { const p = sample('A'); return p ? [...String(p.text).replace(/^예시 문단 A\s*[—–-]\s*/, '')].slice(0, 14).join('') : null; };
  const aPicked = () => env.toolbarShown?.() && (env.selHas?.('본 조사') || env.selHas?.('예시 문단 A'));
  const sample = letter => (s.paragraphs || []).find(p => new RegExp(`^예시 문단 ${letter}\\s*[—–-]\\s*`).test(String(p.text || '')));
  const done = () => (s.requests || []).find(r => r.example && r.status === 'done');
  const sampleTarget = target => { const p = sample('A'); return !!p && !!target && target.ref === p.ref && (!target.endRef || target.endRef === p.ref) && !!String(target.text || '').trim(); };
  const proposals = () => (s.proposals || []).filter(p => p.rid === done()?.rid).sort((a, b) => a.pid - b.pid);
  const proposal = index => proposals()[index];

  const reviewStart = 4;
  const undone = () => proposal(0)?.status === 'undone';
  const applied = () => proposal(0)?.status === 'applied' || undone();
  // 거절을 먼저 하거나 되돌리기를 먼저 끝낸 결과를 인정합니다.
  // 모두 반영으로 거절할 제안이 없어졌을 때만 두 제안이 있던 지점으로 복구합니다.
  const firstLost = () => !['pending', 'applied', 'undone'].includes(proposal(0)?.status) || !['pending', 'rejected'].includes(proposal(1)?.status) ? reviewStart : null;
  const rejectLost = firstLost;
  const undoLost = firstLost;
  const showRequest = request => { if (!request) return; s.tab = 'ai'; s.activeRid = request.rid; s.active = { kind: 'request', id: String(request.rid) }; s.panelPing = (Number(s.panelPing) || 0) + 1; };
  const control = (index, action) => proposalControl(document, proposal(index)?.pid, action, done()?.rid);
  const showControl = (index, action) => {
    showRequest(done()); let cancelled = false; let timer; let tries = 0;
    const locateControl = () => {
      if (cancelled || ++tries > 30) return;
      const button = control(index, action); const r = button?.getBoundingClientRect();
      if (!button || r.left >= innerWidth || r.right <= 0) { timer = setTimeout(locateControl, 80); return; }
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    timer = setTimeout(locateControl, 0); return () => { cancelled = true; clearTimeout(timer); };
  };
  const openSampleComposer = () => {
    const p = sample('A');
    if (p && d.openComposer) d.openComposer({ ref: p.ref, endRef: p.ref, start: 0, end: [...String(p.text || '')].length, refs: [p.ref], text: p.text }, 'instruct', { instruction: '' });
  };
  const lockComposer = () => { if (s.composer && !s.composer.tutorialPreview) s.composer.tutorialPreview = true; };
  return [
    intro('AI 작업 맡기기 — 결과를 판단하는 연습', '완료·대기·실패한 요청과 제안·메모 예시를 미리 준비했습니다. 이 예시를 반영·거절·되돌리는 동안 실제 유료 AI 요청은 보내지 않습니다.'),
    { title: '글을 골라 요청 준비하기', press: () => (aPicked() ? 'AI에게 맡기기' : null),
      text: () => (aPicked() ? '초록 테두리의 [AI에게 맡기기]를 누르세요. 요청에는 원하는 결과를 구체적으로 적고, 자료가 있으면 첨부합니다.' : `4장 ‘예시 문단 A’의 본문을 ${env.dragHow || '끌어'} 고르거나 아래 [예시 문단 바로 선택하기]를 누르세요.`),
      enter: () => { const p = sample('A'); if (p) focusIn(d, { ref: p.ref }, { quiet: true }); },
      ring: () => (aPicked() ? pad(inFrame(env.toolbarBtn('instruct')), 4) : phraseRect(aLead() || '예시 문단 A')),
      action: { label: '예시 문단 바로 선택하기', show: () => !aPicked() && !(s.composer?.kind === 'instruct' && sampleTarget(s.composer.target)), run: async () => { await env.selectFor?.(aLead() || '예시 문단 A'); if (!env.toolbarShown?.()) openSampleComposer(); } },
      until: () => s.composer?.kind === 'instruct' && sampleTarget(s.composer.target), lost: () => !sample('A') ? 1 : null },
    // 이 모듈은 AI 계약 'prepared'(web/tutorial-definition.js) — 요청을 보내지 않는다. 요청 창은 보여 주기만 하고 [보내기]를 잠근다(tutorialPreview,
    // web/ui.js canSend). 지시를 대신 쳐 넣거나 가상 커서로 창을 누르는 연출을 하지 않는다 — 실제로 보내는 단계처럼 보인다(2026-11-24 사용자 지적).
    { title: '요청·자료·보낼 곳 확인',
      text: `요청 창에는 지시(예: 「${exampleInstruction}」), 첨부, 보낼 곳이 있습니다. 실제 작업에서는 [보내기]가 내 AI 연결로 요청을 보냅니다. 이 연습은 미리 준비한 결과만 보므로 요청을 보내지 않습니다 — [보내기]는 잠겨 있습니다. [준비된 결과 보기]를 누르세요.`,
      enter: () => {
        if (!s.composer) openSampleComposer();
        lockComposer();
      },
      // 학습자가 창을 닫았다 다시 열어도 잠그도록 그릴 때마다 확인한다(이미 잠겼으면 아무것도 바꾸지 않는다)
      ring: top('.composer-win'), open: () => { lockComposer(); return rectOf(q('.composer-win')); }, next: '준비된 결과 보기', motionMode: 'none',
      leave: () => d.closeWindow('composer') },
    { title: '완료된 요청과 제안', text: '완료된 요청에는 원문·수정문·이유가 있는 제안이 있습니다. 요청이 완료되어도 본문에 자동으로 들어간 것은 아닙니다. 사람이 반영 여부를 정합니다.', enter: () => showRequest(done()), ring: top('.panel'), next: '제안 반영 연습' },
    { title: '제안 하나 반영하기', press: '반영', text: '첫 번째 예시 제안의 초록 테두리 [반영]을 직접 누르세요.', enter: () => showControl(0, 'apply'),
      lost: firstLost,
      lostText: '[남은 n건 반영] 등으로 거절해 볼 제안이 없어졌어요. 두 제안이 대기 중이던 상태로 돌아가 이어서 할 수 있습니다.',
      reviewApplied: () => [proposal(0)].filter(Boolean),
      ring: () => pad(rectOf(control(0, 'apply')), 4), open: () => pad(rectOf(control(0, 'apply')?.closest('[data-pid]')), 6), click: () => control(0, 'apply'), until: () => !firstLost() && applied() },
    { title: '마음에 들지 않는 제안 거절', press: '거절', text: '이번에는 두 번째 예시 제안의 초록 테두리 [거절]을 직접 누르세요. 해당 제안의 원문은 그대로 남고 검토 기록에 판단이 남습니다.', enter: () => showControl(1, 'reject'),
      lost: rejectLost,
      ring: () => pad(rectOf(control(1, 'reject')), 4), open: () => pad(rectOf(control(1, 'reject')?.closest('[data-pid]')), 6), click: () => control(1, 'reject'), until: () => !rejectLost() && proposal(1)?.status === 'rejected' },
    { title: '반영한 제안 되돌리기', press: '되돌리기', text: '방금 반영한 첫 제안의 초록 테두리 [되돌리기]를 직접 누르세요. 다른 편집과 겹친 경우에는 현재 문서 상태를 확인해야 하므로 되돌림이 보류될 수 있습니다.', enter: () => showControl(0, 'undo'),
      ring: () => pad(rectOf(control(0, 'undo')), 4) || top('.panel, .review-rail')(), open: () => pad(rectOf(control(0, 'undo')?.closest('[data-pid]')), 6), click: () => control(0, 'undo'), reveal: () => control(0, 'undo'),
      lost: undoLost,
      until: () => !undoLost() && undone() },
    { title: '대기 중인 요청', text: '대기는 요청을 가져갈 AI를 기다리는 상태입니다. 실제 작업에서는 내 AI 연결(내 PC의 실행기, ChatGPT MCP, 내 API 키 중 하나)이 있어야 처리됩니다. 이 대기 요청은 화면 예시라 처리되지 않으며, 따로 보낼 필요도 없습니다.', enter: () => showRequest((s.requests || []).find(r => r.status === 'pending')), ring: top('.panel'), next: '실패한 요청 보기' },
    { title: '실패 원인과 다시 요청', text: '실패한 요청의 오류를 먼저 확인합니다. 이 예시는 첨부 파일이 없어 실패한 경우입니다. 실제 작업에서는 자료나 연결을 보완한 뒤 다시 요청합니다.', enter: () => showRequest((s.requests || []).find(r => r.status === 'failed')), ring: top('.panel'), next: '메모와 답글 보기' },
    { title: '메모의 근거와 답글', text: '예시 문단 C의 87%에는 수치의 근거를 요청한 메모와 답글이 있습니다. 메모에서 의견을 주고받고, 필요하면 그 의견을 AI에게 요청할 수 있습니다.', enter: () => { const p = sample('C'); if (p) focusIn(d, { ref: p.ref }, { quiet: true }); s.tab = 'review'; }, ring: () => phraseRect('87%'), next: '내 AI 연결 안내로 이어가기' },
    { title: '실제 작업을 보내기 전', text: '실제 작업은 내 AI에게 맡깁니다. 튜토리얼 메뉴의 ‘AI 연결’에서 내 PC의 Codex·Claude Code를 연결하면 구독 요금제 그대로, 추가 비용 없이 요청을 바로 처리합니다. ChatGPT 웹과 API 키(유료)는 선택입니다.', center: true, next: '완료 단계로' }, finish,
  ];
}
