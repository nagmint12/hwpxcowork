// 튜토리얼 「PPT 기관 서식 기능」(2026-12-29 사용자 지시 '학습 지시부터 [반영]까지 따라 하는 과정'): 빈 발표자료에서 두 번 요청한다 —
// ① 첨부한 발표자료 PPTX 를 기관 서식 skill 로 저장(P1) ② 그 서식으로 가상의 추진계획 12장 쓰기(P2) → [반영].
// AI 계약 'example'(web/tutorial-definition.js): 실제 AI·웹을 부르지 않고 서버가 준비한 예시 답변(server/examples/tutorial-agency-pptx — 실제 AI 가 한
// 학습·작성)으로 끝낸다. 요청에 tutorialStep 'P1'·'P2' 를 실어 지시를 고쳐 써도 같은 예시가 들어간다(server/tutorial-office.js).
// 화면은 PowerPoint 문서 탭(web/genoffice-view.js) — 요청 창이 떠 있지 않고 오른쪽 'AI 작업' 탭에 붙어 있어 d.desk(그 탭이 달아 주는 손잡이)로 다룬다.
import { stepHelpers, tutorialExampleAction, typeInTutorialField } from './common.js';

export const PPTX_LEARN_STEP = 'P1';
export const PPTX_WRITE_STEP = 'P2';
export const PPTX_SAMPLE = '솔빛시_야간도서관_추진계획.pptx';
export const PPTX_LEARN_PROMPT = `첨부한 「${PPTX_SAMPLE}」를 기관서식 skill 로 저장해 주세요. 이름: 솔빛시 발표 서식`;
export const PPTX_WRITE_PROMPT = '「솔빛시 발표 서식」으로 「2027년 어린이 등굣길 안전 사업 추진계획」 발표자료를 12장 안팎으로 만들어 주세요.\n예산은 도넛 차트와 표로, 일정은 월별 일정표로 보여 주고, 표지에 가상 사례임을 밝혀 주세요.';

export function buildAgencyPptx(env) {
  const { d, s, ctx, rectOf, pad, q, frameRect } = env;
  const { finish, intro } = stepHelpers(env);
  const desk = () => d.desk || {};
  const input = () => q('.gof-compose textarea.cmp-instr');
  const sendButton = () => q('.gof-compose .cmp-send');
  const cardOf = (r) => (r ? q(`.gof-req[data-rid="${r.rid}"]`) : null);
  const agencyTab = () => q('[data-testid="gof-tab-agency"]');
  const applyButton = () => q('.gof-review-buttons button.primary');
  const showWork = () => desk().pickTab?.('work');
  const steps = [intro('PPT 기관 서식 기능', '발표자료 하나를 기관 서식 skill 로 배우고, 그 서식으로 새 발표자료를 만들어 반영합니다.')];

  /** 요청 하나의 두 단계(지시 입력 → 진행). key = ctx 칸 이름 앞부분(진행 기록에 남는다) */
  function phase({ key, step, prompt, attach = null, askTitle, waitTitle, typingText, readyText, progressText }) {
    const ridKey = `${key}Rid`; const beforeKey = `${key}Before`;
    const request = () => (ctx[ridKey] != null ? (s.requests || []).find((r) => r.rid === ctx[ridKey]) : null)
      || (ctx[beforeKey] && [...(s.requests || [])].reverse().find((r) => r.tutorialStep === step && !ctx[beforeKey].includes(r.rid)))
      || null;
    const finished = () => ['done', 'failed', 'cancelled'].includes(request()?.status);
    let typing = null;
    async function typePrompt() {
      const me = typing = {};
      try { await typeInTutorialField(env, input(), prompt, askTitle); } finally { if (typing === me) typing = null; }
    }
    async function prepare() {
      showWork(); desk().setStep?.(step);
      for (let k = 0; k < 40 && !input(); k++) await new Promise((r) => setTimeout(r, 50));
      if (attach) desk().attach?.(attach);
      if (String(input()?.value || '').trim() !== prompt.trim()) await typePrompt();
    }
    const askIndex = steps.length;
    steps.push({ title: askTitle, press: '보내기', pressHidden: () => !!typing,
      text: () => (typing ? typingText : readyText),
      // 준비(타이핑)를 기다리지 않는다 — 치는 동안에도 사용자가 지시를 고치거나 [보내기]를 누를 수 있다
      enter: () => { ctx[beforeKey] ||= (s.requests || []).map((r) => r.rid); prepare().catch(() => { /* [대신 예시 작성하기]로 다시 */ }); },
      leave: () => desk().setStep?.(null),
      ring: () => pad(rectOf(typing ? input() : sendButton()), 4),
      open: () => rectOf(q('.gof-panel')),
      motion: () => { const target = typing ? input() : sendButton(); return target ? { rect: rectOf(target), mode: typing ? 'typing' : 'click', ...(typing ? {} : { press: '보내기' }) } : null; },
      reveal: () => (typing ? input() : sendButton()),
      action: tutorialExampleAction(prompt, () => prepare(), () => !typing),
      until: () => { const r = request(); if (r) ctx[ridKey] = r.rid; return !!r && !s.sending; } });
    steps.push({ title: waitTitle, wait: true, idle: () => finished() && request()?.status !== 'done',
      text: () => {
        const r = request();
        if (!r) return '요청을 보내는 중입니다…';
        if (['failed', 'cancelled'].includes(r.status)) return `예시 답변을 넣지 못했습니다${r.error ? `: ${r.error}` : ''}. [다시 하기]로 지시 입력부터 다시 해 주세요.`;
        if (r.status === 'pending') return '요청을 보냈습니다. 오른쪽 AI 작업 목록에 요청이 생겼습니다 — 미리 준비한 예시 답변을 꺼내고 있습니다…';
        return progressText;
      },
      enter: showWork,
      ring: () => pad(rectOf(cardOf(request())), 2),
      open: () => rectOf(q('.gof-panel')),
      motionMode: 'none',   // 기다리는 단계 — 누를 곳이 없다(가상 커서 없음)
      until: () => request()?.status === 'done',
      lost: () => (!request() || ['failed', 'cancelled'].includes(request()?.status) ? askIndex : null) });
    return { request, askIndex };
  }

  const learn = phase({ key: 'learn', step: PPTX_LEARN_STEP, prompt: PPTX_LEARN_PROMPT, attach: PPTX_SAMPLE, askTitle: '학습 지시 입력', waitTitle: '서식 학습',
    typingText: '발표자료를 첨부하고 지시를 입력하고 있습니다… 실제로는 우리 기관이 쓰는 발표자료를 첨부하면 됩니다.',
    readyText: '지시를 다 적었습니다. 고쳐 써도 됩니다. 초록 테두리의 [보내기]를 누르세요.',
    progressText: '미리 준비한 예시 답변을 넣고 있습니다… AI 가 첨부한 23장에서 표지·목차·간지·일정표·조직도·예산 차트 같은 장의 꼴과 색, 글꼴을 배워 기관 서식 skill 로 저장합니다.' });

  steps.push({ title: '학습한 서식 열기', press: '기관 서식',
    // 같은 이름의 skill 이 이미 있으면 서버가 '… (2)' 로 저장한다 — 실제로 저장한 이름을 보인다
    text: () => `「${learn.request()?.agencySkill?.name || '솔빛시 발표 서식'}」이 내 skill 로 저장되고 이 문서의 기관 서식으로 지정됐습니다. 초록 테두리의 [기관 서식] 탭을 눌러 배운 장들을 봅니다.`,
    ring: () => pad(rectOf(agencyTab()), 3), open: () => rectOf(q('.gof-panel')),
    until: () => desk().tab?.() === 'agency' });
  steps.push({ title: '학습한 서식 살펴보기', next: '확인했습니다',
    text: '배운 장 17가지가 그림 단추로 보입니다. 단추를 누르면 그 장을 이 발표자료에 바로 넣을 수도 있습니다. 여기서는 살펴보기만 하고 다음으로 갑니다.',
    enter: () => desk().pickTab?.('agency'),
    ring: () => pad(rectOf(q('.gof-panel .pptx-agency')), 0), open: () => rectOf(q('.gof-panel')), motionMode: 'none' });

  const write = phase({ key: 'write', step: PPTX_WRITE_STEP, prompt: PPTX_WRITE_PROMPT, askTitle: '작성 지시 입력', waitTitle: '발표자료 작성',
    typingText: '배운 서식으로 만들 발표자료를 지시하고 있습니다… 주제와 함께 꼭 보여 줄 표나 도식을 적습니다.',
    readyText: '지시를 다 적었습니다. 고쳐 써도 됩니다. 초록 테두리의 [보내기]를 누르세요.',
    progressText: '미리 준비한 예시 답변을 넣고 있습니다… 배운 서식의 표지·목차·일정표·예산 차트에 새 내용을 채우고, 삽화도 주제에 맞게 새로 그린 12장을 제안으로 만듭니다.' });

  /** 편집기 안 슬라이드 목록의 자리(화면 px) — 좁은 창에서는 리본이 두 줄이 돼 내려가므로 재서 쓴다 */
  const slideList = () => {
    const f = frameRect?.(); if (!f) return null;
    let r = null; try { r = d.editor?.frame?.()?.contentDocument?.querySelector('.slide-list')?.getBoundingClientRect(); } catch { /* 편집기가 아직 없음 */ }
    if (!r || r.width < 10 || r.height < 10) return null;
    const top = Math.max(0, r.top); const bottom = Math.min(f.h, r.bottom);
    return { x: f.x + Math.max(2, r.left), y: f.y + top, w: r.width - 2, h: Math.max(40, bottom - top - 2) };
  };
  const undone = () => proposal()?.status === 'undone';
  const proposal = () => [...(s.proposals || [])].reverse().find((p) => p.rid === write.request()?.rid) || null;
  steps.push({ title: '제안 반영', press: '반영',
    text: () => (undone()
      ? '제안을 되돌렸습니다. [반영]을 다시 누르면 12장이 들어갑니다.'
      : '12장짜리 발표자료가 제안 하나로 도착했습니다. 아직 문서에는 들어가지 않았습니다. 초록 테두리의 [반영]을 누르면 고른 반영 효과와 함께 들어갑니다.'),
    enter: showWork,
    ring: () => pad(rectOf(applyButton()), 4), open: () => rectOf(q('.gof-review-bar')),
    until: () => proposal()?.status === 'applied' && !s.busy,
    lost: () => (!proposal() || proposal().status === 'rejected' ? write.askIndex : null) });
  steps.push({ title: '완성된 발표자료 살펴보기', next: '확인했습니다',
    // 여기서 [되돌리기]를 눌러 보는 사람이 많다 — 빈 문서를 '완성된 발표자료'라고 하지 않고 다시 [반영]할 곳을 짚는다
    text: () => (undone() ? '반영 전으로 되돌렸습니다. 위의 [반영]을 다시 누르면 12장이 들어갑니다.'
      : '왼쪽 목록에서 장을 눌러 보세요. 글·표·차트·도형은 모두 바로 고칠 수 있습니다. 마음에 들지 않으면 위의 [되돌리기]로 반영 전으로 돌아갑니다.'),
    ring: () => (undone() ? pad(rectOf(applyButton()), 4) : slideList()),
    open: () => frameRect?.(), motionMode: 'none' });   // 카드가 완성된 장을 가리지 않게 편집기 밖(오른쪽 작업 창 위)에 둔다
  steps.push({ title: 'PowerPoint 파일로 받기', next: '확인했습니다',
    text: '위의 [↓ PowerPoint로 저장]을 누르면 PPTX 파일로 받습니다. 받지 않고 다음으로 가도 됩니다.',
    ring: () => pad(rectOf(q('[data-testid="gof-download"]')), 4), open: () => frameRect?.(), motionMode: 'none' });
  steps.push({ ...finish, text: '발표자료 하나로 기관 서식 skill 을 만들고, 그 서식으로 새 발표자료를 반영했습니다. 완료하면 이 연습 문서를 내 문서함에 보관합니다 — 저장한 skill 은 내 skill 목록에 남아 다른 발표자료에도 쓸 수 있습니다.' });
  return steps;
}
