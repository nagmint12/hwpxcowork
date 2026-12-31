// 튜토리얼 「기관 서식 기능」(2026-12-15 사용자 지시): 빈 문서에서 두 번 요청한다 — ① OO부 누리집의 업무보고 hwpx 를 받아 기관 서식 skill 로 저장(G1)
// ② 학습한 기관 서식으로 가상의 특별 업무보고 쓰기(G2). 단계마다 지시 입력([보내기]) → 진행(기다림) → 예시 답변(살펴보기).
// AI 계약 'example'(web/tutorial-definition.js): 실제 AI·웹을 부르지 않고 서버가 예시 답변(tutorial/agency-skill-answers.json — 실제 AI 가 문체부
// 누리집 문서로 한 학습·작성)으로 끝낸다. 요청에 tutorialStep 'G1'·'G2' 를 실어 지시를 고쳐 써도 같은 예시가 들어간다(server/tutorial-advanced.js).
import { requestControl } from '../tutorial-targets.js';
import { typeTutorialPrompt } from '../tutorial-motion.js';
import { stepHelpers, tutorialExampleAction } from './common.js';

export const AGENCY_LEARN_STEP = 'G1';
export const AGENCY_WRITE_STEP = 'G2';
// 원래 요청의 지시에서 기관 이름만 OO부로(사용자 지시 — 예시 답은 문체부 누리집 문서로 만든 것)
export const AGENCY_LEARN_PROMPT = 'OO부의 AI학습이 허용된 누리집에서 OO부 업무보고 hwpx 문서를 하나 가지고오고 기관서식 스킬로 저장해줘.\n(분량이 5페이지 이상되는 문서면 더 좋겠다)';
export const AGENCY_WRITE_PROMPT = '학습한 기관서식으로 2026년 12월 특별 OO부 업무보고로 기관서식을 활용한 K-문화확산을 주제로 업무보고 자료를 제시해줘 (가상임을 밝혀야함)';

export function buildAgencySkill(env) {
  const { d, s, ctx, rectOf, pad, q } = env;
  const { finish, intro } = stepHelpers(env);
  const showRequest = (r) => { if (!r) return; s.tab = 'ai'; s.activeRid = r.rid; s.active = { kind: 'request', id: String(r.rid) }; s.panelPing = (Number(s.panelPing) || 0) + 1; };
  const cardOf = (r) => (r ? q(`.result[data-rid="${r.rid}"]`) : null);
  const sendButton = () => q('.composer-win .cmp-send');
  const steps = [intro('기관 서식 기능', '기관 문서 하나를 기관 서식 skill 로 배우고, 그 서식으로 새 문서를 쓰는 흐름을 봅니다.')];

  /** 요청 하나의 세 단계(지시 입력 → 진행 → 결과). key = ctx 칸 이름 앞부분(진행 기록에 남는다) */
  function phase({ key, step, prompt, askTitle, typingText, readyText, progressText, resultTitle, resultText }) {
    const ridKey = `${key}Rid`; const beforeKey = `${key}Before`;
    const request = () => (ctx[ridKey] != null ? (s.requests || []).find((r) => r.rid === ctx[ridKey]) : null)
      || (ctx[beforeKey] && [...(s.requests || [])].reverse().find((r) => r.tutorialStep === step && !ctx[beforeKey].includes(r.rid)))
      || null;
    const finished = () => ['done', 'failed', 'cancelled'].includes(request()?.status);
    let typing = null;
    async function typePrompt(instant = false) {
      const ticket = env.stepIdentity?.();
      const composer = s.composer; const me = typing = {};
      try {
        await typeTutorialPrompt({ composer, text: prompt,
          current: () => (!env.stepIdentity || env.stepIdentity() === ticket) && typing === me && s.composer === composer && env.isCurrentStep?.(askTitle) !== false,
          reduced: instant || env.motionReduced || (() => false) });
      } finally { if (typing === me) typing = null; }
    }
    function openComposer({ awaitTyping = true } = {}) {
      if (s.composer?.tutorialStep === step || request()) return Promise.resolve();
      d.openComposer({ scope: 'document', display: '문서 전체', refs: [] }, 'instruct', { instruction: '', tutorialStep: step, attachments: [] });
      const run = typePrompt();
      if (awaitTyping) return run;
      run.catch(() => {});
      return Promise.resolve();
    }
    const askIndex = steps.length;
    steps.push({ title: askTitle, press: '보내기', pressHidden: () => !!typing,
      text: () => (!s.composer ? '아래 [대신 예시 작성하기]를 누르면 문서 전체를 대상으로 요청 창을 열고 지시를 입력합니다.' : typing ? typingText : readyText),
      enter: () => {
        ctx[beforeKey] ||= (s.requests || []).map((r) => r.rid);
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
      action: tutorialExampleAction(prompt, () => (s.composer?.tutorialStep === step ? typePrompt() : openComposer())),
      until: () => { const r = request(); if (r) ctx[ridKey] = r.rid; return !!r && !s.sending; } });
    steps.push({ title: askTitle.replace(/ 지시 입력$/, ' 진행'), wait: true, idle: () => finished(),
      text: () => {
        const r = request();
        if (!r) return '요청을 보내는 중입니다…';
        if (r.status === 'pending') return '요청을 보냈습니다. 오른쪽 AI 작업 창에 요청 카드가 생겼습니다 — 미리 준비한 예시 답변을 꺼내고 있습니다…';
        return progressText;
      },
      enter: () => { try { d.closeWindow?.('composer'); } catch { /* 이미 닫힘 */ } showRequest(request()); },
      ring: () => pad(rectOf(cardOf(request())), 2),
      open: () => rectOf(q('.panel')),
      motionMode: 'none',   // 기다리는 단계 — 누를 곳이 없다(가상 커서 없음)
      until: () => finished(),
      lost: () => (!request() ? askIndex : null) });
    steps.push({ title: resultTitle, next: '확인했습니다',
      text: () => {
        const r = request();
        if (!r) return '요청을 찾지 못했습니다. [다시 하기]로 지시 입력부터 다시 하세요.';
        if (r.status !== 'done') return `예시 답변을 넣지 못했습니다${r.error ? `: ${r.error}` : ''}. [다시 요청]을 누르거나 [다시 하기]로 지시 입력부터 다시 하세요.`;
        const n = (s.proposals || []).filter((p) => p.rid === r.rid).length;
        const apply = String((typeof document === 'undefined' ? null : requestControl(document, r.rid))?.textContent || '').replace(/\s+/g, ' ').trim() || '남은 제안 반영';
        return resultText({ r, n, apply });
      },
      enter: () => showRequest(request()),
      ring: () => pad(rectOf(cardOf(request())), 2) || pad(rectOf(requestControl(document, request()?.rid)), 4),
      open: () => rectOf(q('.panel')),
      motionMode: 'none',   // 살펴보는 단계 — 반영은 고를 수 있어 누르기 예시를 보이지 않는다
      lost: () => (!request() ? askIndex : null),
      action: { label: '다시 요청', show: () => ['failed', 'cancelled'].includes(request()?.status), run: () => d.retryRequest(request()) } });
  }

  phase({ key: 'learn', step: AGENCY_LEARN_STEP, prompt: AGENCY_LEARN_PROMPT, askTitle: '학습 지시 입력',
    typingText: '기관 서식을 배울 지시를 입력하고 있습니다… 어느 기관의 어떤 문서를 받아 skill 로 저장할지 적습니다. 실제로는 OO부 자리에 기관 이름을 넣습니다.',
    readyText: '지시를 다 적었습니다. OO부 자리에 기관 이름을 넣어 고쳐 써도 됩니다. 초록 테두리의 [보내기]를 누르세요.',
    progressText: '미리 준비한 예시 답변을 넣고 있습니다… AI 가 누리집에서 받은 업무보고 문서를 첨부하고, 그 문서의 스타일·머리 상자·표 꼴·문서 틀을 기관 서식 skill 로 저장합니다.',
    resultTitle: '기관 서식 저장',
    resultText: () => '예시 답변이 도착했습니다 — AI 가 누리집에서 받은 업무보고 보도자료(7쪽)를 문서 첨부로 붙이고, 그 문서를 배워 기관 서식 skill 로 저장했습니다(이 예시 답은 문화체육관광부 누리집의 공공누리 문서로 만든 것이고, 담당자 이름·전화는 가렸습니다). 문서 본문은 그대로이고 첨부에 원문과 .skill 파일이 붙었습니다. 저장한 skill 은 내 skill 이라 다른 문서에서도 고를 수 있습니다. 다음은 이 서식으로 새 문서를 씁니다.' });
  phase({ key: 'write', step: AGENCY_WRITE_STEP, prompt: AGENCY_WRITE_PROMPT, askTitle: '작성 지시 입력',
    typingText: '배운 기관 서식으로 쓸 문서를 지시하고 있습니다… 주제와 함께 가상 자료임을 밝히라고 적습니다.',
    readyText: '지시를 다 적었습니다. 지시는 고쳐 써도 됩니다. 초록 테두리의 [보내기]를 누르세요.',
    progressText: '미리 준비한 예시 답변을 문서에 넣고 있습니다… 학습한 skill 을 이 문서의 서식으로 지정하고, 머리 상자·소제목 상자·과제·담당 부서 표·꼬리 로고를 예시의 꼴 그대로 제안으로 넣습니다.',
    resultTitle: '예시 답변 생성',
    resultText: ({ n, apply }) => `예시 답변이 도착했습니다 — 학습한 기관 서식으로 쓴 가상의 「2026년 12월 특별 업무보고」가 제안 ${n}건으로 들어왔습니다. 머리 상자·소제목 상자·과제 제목·담당 부서 표·꼬리 로고가 원문 서식 그대로입니다. 아직 문서에 반영하지 않은 상태입니다. 요청 카드의 [${apply}]으로 본문에 넣어 볼 수 있고, 반영하지 않고 마쳐도 됩니다. 내용은 모두 연습용 가상 자료입니다.` });
  steps.push({ ...finish, text: '기관 문서 하나로 기관 서식 skill 을 만들고, 그 서식으로 새 문서를 받아 보았습니다. 완료하면 이 연습 문서와 요청·제안 기록을 내 문서함에 보관합니다 — 저장한 skill 은 내 skill 목록에 남습니다.' });
  return steps;
}
