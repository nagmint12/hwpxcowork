// 튜토리얼 「예시 문서 작성」(2026-12-15 사용자 지시): 빈 문서에 지시 하나를 보내면 미리 준비한 예시 답변(tutorial/example-doc-answers.json —
// 실제 AI 가 같은 지시로 쓴 5쪽 예시 논문)이 제안으로 들어온다. 단계는 셋 — 지시 입력([보내기]) → 진행(기다림) → 예시 답변 생성(살펴보기).
// AI 계약 'example'(web/tutorial-definition.js): 실제 AI 를 부르지 않고 서버가 예시 답변으로 끝낸다 — 요청에 tutorialStep 'E1' 을 실어 보내
// 지시를 고쳐 써도 같은 예시가 들어간다(server/tutorial-advanced.js exampleAnswer).
import { requestControl } from '../tutorial-targets.js';
import { typeTutorialPrompt } from '../tutorial-motion.js';
import { stepHelpers, tutorialExampleAction } from './common.js';

export const EXAMPLE_DOC_STEP = 'E1';
// 원래 요청의 지시 그대로(tutorial/example-doc-answers.json 의 instruction 과 같다 — tests/tutorial_example_doc.test.mjs)
export const EXAMPLE_DOC_PROMPT = '5페이지 짜리 시각화 및 표를 포함한 예시 논문을 작성한다. 주제는 기관서식기능과 업무효율성의 관계이다. 적절한 선행연구(이는 가상이 아닌 실제로 존재하는 선행연구여야함) 를 실제로 찾고 예시 데이터를 가상으로 생성해서 논문을 5페이지로 작성한다. 추가로 참고문헌을 작성한다. 참고문헌은 5페이지 작성 뒤에 별도로 작성한다.';

export function buildExampleDoc(env) {
  const { d, s, ctx, rectOf, pad, q } = env;
  const { finish, intro } = stepHelpers(env);
  const reqOf = (rid) => (rid != null ? (s.requests || []).find((r) => r.rid === rid) : null);
  const request = () => reqOf(ctx.rid)
    || (ctx.before && [...(s.requests || [])].reverse().find((r) => r.tutorialStep === EXAMPLE_DOC_STEP && !ctx.before.includes(r.rid)))
    || null;
  const finished = () => ['done', 'failed', 'cancelled'].includes(request()?.status);
  const props = () => (s.proposals || []).filter((p) => p.rid === request()?.rid);
  const showRequest = () => { const r = request(); if (!r) return; s.tab = 'ai'; s.activeRid = r.rid; s.active = { kind: 'request', id: String(r.rid) }; s.panelPing = (Number(s.panelPing) || 0) + 1; };
  const card = () => { const r = request(); return r ? q(`.result[data-rid="${r.rid}"]`) : null; };
  const sendButton = () => q('.composer-win .cmp-send');
  const askTitle = '지시 입력';
  let typing = null;
  async function typePrompt(instant = false) {
    const ticket = env.stepIdentity?.();
    const composer = s.composer; const me = typing = {};
    try {
      await typeTutorialPrompt({ composer, text: EXAMPLE_DOC_PROMPT,
        current: () => (!env.stepIdentity || env.stepIdentity() === ticket) && typing === me && s.composer === composer && env.isCurrentStep?.(askTitle) !== false,
        reduced: instant || env.motionReduced || (() => false) });
    } finally { if (typing === me) typing = null; }
  }
  function openComposer({ awaitTyping = true } = {}) {
    if (s.composer?.tutorialStep === EXAMPLE_DOC_STEP || request()) return Promise.resolve();
    d.openComposer({ scope: 'document', display: '문서 전체', refs: [] }, 'instruct', { instruction: '', tutorialStep: EXAMPLE_DOC_STEP, attachments: [] });
    const run = typePrompt();
    if (awaitTyping) return run;
    run.catch(() => {});
    return Promise.resolve();
  }
  const steps = [intro('예시 문서 작성', '빈 문서에 지시 하나를 보내 5쪽 예시 논문이 만들어지는 흐름을 봅니다.')];
  const askIndex = steps.length;
  steps.push({ title: askTitle, press: '보내기', pressHidden: () => !!typing,
    text: () => (!s.composer ? '아래 [대신 예시 작성하기]를 누르면 문서 전체를 대상으로 요청 창을 열고 지시를 입력합니다.'
      : typing ? '빈 문서에 보낼 지시를 입력하고 있습니다… 주제·분량·표와 그림·참고문헌까지 한 번에 적습니다.'
        : '지시를 다 적었습니다. 지시는 고쳐 써도 됩니다. 초록 테두리의 [보내기]를 누르세요.'),
    enter: () => {
      ctx.before ||= (s.requests || []).map((r) => r.rid);
      return openComposer({ awaitTyping: false }).catch(() => { /* [대신 예시 작성하기]로 다시 */ });
    },
    leave: () => { try { d.closeWindow?.('composer'); } catch { /* 이미 닫힘 */ } },
    ring: () => (typing ? pad(rectOf(q('.composer-win .cmp-instr')), 4) : pad(rectOf(sendButton()), 4)),
    open: () => rectOf(q('.composer-win')) || env.frameRect?.(),
    motion: () => {
      if (s.composer?.phase !== 'edit') return null;
      const target = typing ? q('.composer-win .cmp-instr') : sendButton();
      return target ? { rect: rectOf(target), mode: typing ? 'typing' : 'click', ...(typing ? {} : { press: '보내기' }) } : null;
    },
    action: tutorialExampleAction(EXAMPLE_DOC_PROMPT, () => (s.composer?.tutorialStep === EXAMPLE_DOC_STEP ? typePrompt() : openComposer())),
    until: () => { const r = request(); if (r) ctx.rid = r.rid; return !!r && !s.sending; } });
  steps.push({ title: '진행', wait: true, idle: () => finished(),
    text: () => {
      const r = request();
      if (!r) return '요청을 보내는 중입니다…';
      if (r.status === 'pending') return '요청을 보냈습니다. 오른쪽 AI 작업 창에 요청 카드가 생겼습니다 — 미리 준비한 예시 답변을 꺼내고 있습니다…';
      return '미리 준비한 예시 답변을 문서에 넣고 있습니다… 제목·초록·본문·표·그림·참고문헌이 제안으로 차례대로 들어옵니다.';
    },
    enter: () => { try { d.closeWindow?.('composer'); } catch { /* 이미 닫힘 */ } showRequest(); },
    ring: () => pad(rectOf(card()), 2),
    open: () => rectOf(q('.panel')),
    motionMode: 'none',   // 기다리는 단계 — 누를 곳이 없다(가상 커서 없음)
    until: () => finished(),
    lost: () => (!request() ? askIndex : null) });
  steps.push({ title: '예시 답변 생성', next: '확인했습니다',
    text: () => {
      const r = request();
      if (!r) return '요청을 찾지 못했습니다. [다시 하기]로 지시 입력부터 다시 하세요.';
      if (r.status !== 'done') return `예시 답변을 넣지 못했습니다${r.error ? `: ${r.error}` : ''}. [다시 요청]을 누르거나 [다시 하기]로 지시 입력부터 다시 하세요.`;
      const n = props().length;
      const apply = String((typeof document === 'undefined' ? null : requestControl(document, r.rid))?.textContent || '').replace(/\s+/g, ' ').trim() || '남은 제안 반영';
      return `예시 답변이 도착했습니다 — 5쪽 예시 논문(표 2개·그림 1개)과 별도 쪽의 참고문헌이 제안 ${n}건으로 들어왔습니다. 아직 문서에 반영하지 않은 상태입니다. 문서의 제안 표시와 요청 카드의 요약을 살펴보세요. 원하면 요청 카드의 [${apply}]으로 본문에 넣을 수 있고, 반영하지 않고 마쳐도 됩니다. 수치는 모두 연습용 가상 자료입니다.`;
    },
    enter: () => showRequest(),
    ring: () => pad(rectOf(card()), 2) || pad(rectOf(requestControl(document, request()?.rid)), 4),
    open: () => rectOf(q('.panel')),
    motionMode: 'none',   // 살펴보는 단계 — 반영은 고를 수 있어 누르기 예시를 보이지 않는다
    lost: () => (!request() ? askIndex : null),
    action: { label: '다시 요청', show: () => ['failed', 'cancelled'].includes(request()?.status), run: () => d.retryRequest(request()) } });
  steps.push({ ...finish, text: '지시 하나로 5쪽 예시 문서를 받아 보았습니다. 완료하면 이 연습 문서와 요청·제안 기록을 내 문서함에 보관합니다 — 남은 제안은 나중에 반영하거나 거절할 수 있습니다.' });
  return steps;
}
