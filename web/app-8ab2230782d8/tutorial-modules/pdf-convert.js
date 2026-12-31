// 튜토리얼 「PDF를 한글 문서·PPT로 바꾸기」(2026-12-30 사용자 지시 'pdf 를 pptx 또는 hwpx 로 변환하는 튜토리얼').
// 실제 화면 그대로 한다: 위쪽 막대 [파일 열기] → PDF 열기 창(pdf-open-choice.js askPdfOpen — 브라우저 전용이라 tutorial.js 가 env 로 넘긴다) → 고른 형식으로 서버가 연습용 PDF 를 실제 변환 엔진으로 바꾼다
// (server/tutorial.js convert) → 새 연습 문서에서 안내를 잇는다. 파일을 고르는 운영체제 창만 건너뛴다(학습자 PC 에는 연습용 PDF 가 없다).
// AI 계약 'none' — AI 요청을 보내지 않는다. 문서마다 보이는 단계가 다르다(env.stage): 없음 = PDF 를 보여 주는 첫 문서, 'hwpx'·'pptx' = 바뀐 문서.
import { stepHelpers } from './common.js';

export const PDF_NAME = '데이터로 읽는 대학과 AI(가상보고서).pdf';
export const PDF_PAGES = 11;
export const PDF_EDIT_TEXT = '변화도 빨랐다';   // 바뀐 한글 문서에서 고쳐 볼 글(연습용 PDF 2쪽 본문 — 문단 첫 글자부터 잡으면 테두리가 왼쪽 여백까지 늘어난다)
const PDF_EDIT_REST = '생성형 AI를 써 본 국민은';           // 그 글을 고친 뒤에도 같은 문단을 가리킨다
export const PDF_TABLE_TEXT = '가려내고 검증하는 힘';      // 3쪽 표 1의 칸

export function buildPdfConvert(env) {
  const { d, s, ctx, config, rectOf, pad, q, frameRect, locate, phraseRect, focusIn, cw } = env;
  const { finish, intro } = stepHelpers(env);
  const pptxOn = env.describe || (Array.isArray(config?.features?.pdfPptx) && config.features.pdfPptx.includes('pdf2'));
  const stage = env.describe ? 'all' : env.stage || 'choose';
  const shows = (name) => stage === 'all' || stage === name;
  const steps = [intro(pptxOn ? 'PDF를 한글 문서·PPT로 바꾸기' : 'PDF를 한글 문서로 바꾸기', '연습용 PDF를 열어 고칠 수 있는 문서로 바꿔 봅니다.')];
  const add = (step) => steps.push({ stage: true, ...step }) - 1;

  if (shows('choose')) {
    const page = () => globalThis.document?.body;
    const openButton = () => q('[data-testid="office-open-files"]');
    const dialog = () => q('[data-testid="pdf-open-choice"]', page());
    const choice = (id) => q(`[data-testid="pdf-open-${id}"]`, page());
    let asking = false; let picked = null; let failed = '';
    async function ask() {
      if (asking || picked) return;
      asking = true; failed = '';
      try { picked = await env.askPdfOpen({ names: [PDF_NAME], canView: false, practice: true }); } finally { asking = false; }
      if (!picked) return;
      try { await env.convertPractice(picked); }
      catch (e) { failed = e?.message || '알 수 없는 오류'; picked = null; }
    }
    /** [파일 열기](와 Ctrl+O)가 운영체제의 파일 고르기 창 대신 연습용 PDF 를 고른 것으로 하게 한다 */
    function intercept() {
      const onClick = (event) => {
        if (!event.target?.closest?.('[data-testid="office-open-files"], [data-testid="office-file-input"]')) return;
        event.preventDefault(); event.stopImmediatePropagation(); void ask();
      };
      window.addEventListener('click', onClick, true);
      return () => window.removeEventListener('click', onClick, true);
    }
    add({ title: '바꿀 PDF 살펴보기', next: '확인했습니다',
      text: `화면에 보이는 것이 연습용 PDF 「${PDF_NAME.replace(/\.pdf$/, '')}」입니다. 모두 ${PDF_PAGES}쪽이고, 그림과 같아서 글을 고칠 수 없습니다. 이 PDF를 고칠 수 있는 문서로 바꿉니다.`,
      open: () => frameRect?.(), motionMode: 'none' });
    const openIndex = add({ title: 'PDF 파일 열기', press: '파일 열기',
      text: () => (failed ? `바꾸지 못했습니다: ${failed}. 초록 테두리의 [파일 열기]를 다시 눌러 주세요.`
        : '초록 테두리의 [파일 열기]를 누르세요. 실제로는 파일을 고르는 창이 먼저 나옵니다. 여기서는 연습용 PDF를 고른 것으로 하고 바로 다음 창을 엽니다.'),
      enter: intercept,   // 돌려준 해제 함수는 실행기가 단계를 떠날 때·안내를 닫을 때 모두 부른다(leave 는 앞으로 갈 때만 불린다)
      ring: () => pad(rectOf(openButton()), 4),
      action: { label: '연습용 PDF 열기', run: () => { void ask(); }, show: () => !openButton() },   // 좁은 화면에서 단추가 메뉴 안에 있을 때
      until: () => asking && !!dialog() });
    add({ title: '바꿀 형식 고르기',
      text: () => (picked ? `연습용 PDF를 ${picked === 'pptx' ? '프레젠테이션(PPTX)' : '한글 문서(HWPX)'}로 바꾸고 있습니다…`
        : pptxOn ? '보고서나 공문처럼 글을 이어서 고칠 자료는 [한글 문서(HWPX)로 바꾸기], 발표에 쓸 자료는 [PPTX로 바꾸기]가 알맞습니다. 둘 중 하나를 누르세요. 다른 형식은 뒤에서 이어 해 볼 수 있습니다.'
          : '[한글 문서(HWPX)로 바꾸기]를 누르세요.'),
      enter: () => () => { if (!picked) choice('cancel')?.click(); },   // 고르지 않고 이전 단계로 가거나 안내를 닫으면 연습 창도 닫는다
      ring: () => (picked ? null : pad(rectOf(dialog()), 4)),
      open: () => rectOf(dialog()),
      motionMode: 'none',   // 둘 중 무엇을 누를지는 학습자가 고른다
      until: () => false,   // 바뀐 문서가 열리면 안내가 그 문서로 옮겨 간다(env.convertPractice)
      lost: () => (!picked && !asking ? openIndex : null) });
  }

  /** 결과 문서 끝의 '다른 형식으로도' 단계 — 지금 문서를 완료해 문서함에 두고 같은 PDF 를 다른 형식으로 바꾼다 */
  const other = (to, label) => ({ title: `${label}로도 바꿔 보기`, next: '연습 마치기',
    text: `같은 PDF를 ${label}로도 바꿀 수 있습니다. [${label}로 바꾸기]를 누르면 지금 문서를 내 문서함에 저장하고, 새로 바꾼 문서를 엽니다.`,
    center: true, action: { label: `${label}로 바꾸기`, run: () => env.convertPractice(to, { complete: true }) } });

  if (shows('hwpx')) {
    const textOf = (ref) => { try { return cw()?.debug?.text?.(ref) ?? null; } catch { return null; } };
    const prepare = () => { if (ctx.pdfEditRef) return; const at = locate?.(PDF_EDIT_TEXT) || locate?.(PDF_EDIT_REST); if (at) { ctx.pdfEditRef = at.ref; ctx.pdfEditText = (s.paragraphs || []).find((p) => p.ref === at.ref)?.text ?? null; } };
    const edited = () => { const now = ctx.pdfEditRef ? textOf(ctx.pdfEditRef) : null; return now != null && ctx.pdfEditText != null && now !== ctx.pdfEditText; };
    const saved = () => !s.draft?.dirty && !s.draft?.saving && !d.editor?.dirty && !s.live?.error;
    add({ title: '바뀐 한글 문서 살펴보기', next: '확인했습니다',
      text: `PDF ${PDF_PAGES}쪽이 한글 문서 ${PDF_PAGES}쪽으로 바뀌었습니다. 글은 고칠 수 있는 글로, 표는 칸이 있는 표로 들어왔습니다. 글꼴과 줄 간격은 원본과 조금 다를 수 있습니다.`,
      open: () => frameRect?.(), motionMode: 'none' });
    add({ title: '바뀐 글 고쳐 보기',
      text: () => (edited() ? '잘했습니다. 위쪽 저장 상태가 ‘저장됨’이 되면 다음으로 넘어갑니다.'
        : `이제 글을 고칠 수 있습니다. 금빛 테두리의 문장을 ${env.touch ? '눌러' : '클릭해'} 글자를 지우거나 덧붙여 보세요.`),
      enter: () => { prepare(); if (ctx.pdfEditRef) focusIn(d, { ref: ctx.pdfEditRef }, { quiet: true }); },
      ring: () => phraseRect([PDF_EDIT_TEXT, PDF_EDIT_REST].find((t) => locate(t)) || PDF_EDIT_TEXT),
      motionMode: 'click', until: () => edited() && saved() });
    add({ title: '표의 칸도 고치기', next: '확인했습니다',
      text: '3쪽의 표도 그림이 아니라 진짜 표입니다. 칸을 눌러 숫자를 고치거나 줄을 더할 수 있습니다.',
      enter: () => { const at = locate(PDF_TABLE_TEXT); if (at) focusIn(d, at, { quiet: true }); },
      ring: () => phraseRect(PDF_TABLE_TEXT), motionMode: 'none' });
    add({ title: '한글 파일로 받기', next: '확인했습니다',
      text: '[한글로 저장]을 누르면 HWPX 파일로 받아 한/글에서 열 수 있습니다. 받지 않고 다음으로 가도 됩니다.',
      ring: () => pad(rectOf(env.saveButton()), 4), motionMode: 'none' });
    if (pptxOn) add(other('pptx', 'PPTX'));
  }

  if (shows('pptx')) {
    const slideList = () => {
      const f = frameRect?.(); if (!f) return null;
      let r = null; try { r = d.editor?.frame?.()?.contentDocument?.querySelector('.slide-list')?.getBoundingClientRect(); } catch { /* 편집기가 아직 없음 */ }
      if (!r || r.width < 10 || r.height < 10) return null;
      const top = Math.max(0, r.top); const bottom = Math.min(f.h, r.bottom);
      return { x: f.x + Math.max(2, r.left), y: f.y + top, w: r.width - 2, h: Math.max(40, bottom - top - 2) };
    };
    add({ title: '바뀐 발표자료 살펴보기', next: '확인했습니다',
      text: `PDF ${PDF_PAGES}쪽이 슬라이드 ${PDF_PAGES}장으로 바뀌었습니다. 왼쪽 목록에서 장을 눌러 보세요. 글꼴은 원본과 조금 다를 수 있습니다.`,
      ring: slideList, open: () => frameRect?.(), motionMode: 'none' });
    add({ title: '슬라이드의 글 고쳐 보기', next: '확인했습니다',
      text: '슬라이드의 글을 두 번 누르면 바로 고칠 수 있습니다. 셋째 장의 표도 칸마다 고칠 수 있습니다.',
      open: () => frameRect?.(), motionMode: 'none' });
    add({ title: 'PowerPoint 파일로 받기', next: '확인했습니다',
      text: '위의 [↓ PowerPoint로 저장]을 누르면 PPTX 파일로 받습니다. 받지 않고 다음으로 가도 됩니다.',
      ring: () => pad(rectOf(q('[data-testid="gof-download"]')), 4), open: () => frameRect?.(), motionMode: 'none' });
    add(other('hwpx', '한글 문서'));
  }

  steps.push({ ...finish, text: 'PDF를 고칠 수 있는 문서로 바꿨습니다. 내 PDF도 [파일 열기]나 문서함의 [파일 올리기]로 고르면 같은 창이 나옵니다. 종이를 스캔한 PDF는 글이 그림으로 남을 수 있습니다.\n완료하면 이 문서를 내 문서함에 보관합니다.' });
  return steps;
}
