// 실습 모듈이 공유하는 표시와 문서 조작 도우미.
import { shapeDialog } from '../tutorial-targets.js';
import { typeTutorialInput, typeTutorialPrompt } from '../tutorial-motion.js';
export const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
export const length = text => [...String(text || '')].length;
const examples = {
  runnerAdd: { src: 'runner-add.png', width: 1560, height: 960, crop: [0, 280, 1560, 650], caption: 'AI 실행기 창 — 실행기 추가를 펼친 모습' },
  runnerOn: { src: 'runner-on.png', width: 1560, height: 500, caption: 'AI 실행기 창 — 연결된 모습' } };

export function image(root, key, target = null, activate = null, crop = null) {
  const spec = examples[key]; const figure = el('figure', null, 'tour-example');
  const [x, y, w, h] = crop || spec.crop || [0, 0, spec.width, spec.height];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `${x} ${y} ${w} ${h}`); svg.setAttribute('role', target ? 'group' : 'img'); svg.setAttribute('aria-label', spec.caption);
  const img = document.createElementNS('http://www.w3.org/2000/svg', 'image');
  img.setAttribute('href', `/tutorial-assets/${spec.src}`); img.setAttribute('width', spec.width); img.setAttribute('height', spec.height); svg.append(img);
  if (target && activate) {
    const button = document.createElementNS('http://www.w3.org/2000/svg', 'g'); button.setAttribute('role', 'button'); button.setAttribute('tabindex', '0'); button.setAttribute('aria-label', '금빛으로 표시된 예시 위치를 확인하고 다음 단계');
    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    for (const [name, value] of Object.entries({ x: target[0], y: target[1], width: target[2], height: target[3], rx: 8 })) ring.setAttribute(name, value);
    ring.setAttribute('class', 'tour-example-target'); button.append(ring);
    button.addEventListener('click', activate); button.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } }); svg.append(button);
  }
  figure.append(svg, el('figcaption', spec.caption)); root.append(figure);
}

export function external(root, url, text) {
  const a = el('a', text, 'tour-link'); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; root.append(a);
}

const sameTutorialStep = (env, step, title) => (!env.stepIdentity || env.stepIdentity() === step)
  && (!title || env.isCurrentStep?.(title) !== false);

export const tutorialExampleAction = (value, run, show) => ({ label: '대신 예시 작성하기', exampleText: value, run, ...(show ? { show } : {}) });

export function typeInTutorialField(env, input, value, title = null, { instant = false } = {}) {
  if (!input) throw new Error('입력 창을 먼저 열어 주세요');
  if (input.disabled || input.readOnly) throw new Error('현재 입력할 수 없는 칸입니다');
  const step = env.stepIdentity?.(); input.focus?.();
  const popover = env.s?.popover; const reply = env.s?.reply;
  return typeTutorialInput({ input, text: value, reduced: instant || env.motionReduced || (() => true),
    current: () => sameTutorialStep(env, step, title) && env.s?.popover === popover && env.s?.reply === reply });
}

export function typeInTutorialComposer(env, value, title = null, { instant = false } = {}) {
  const composer = env.s.composer; if (!composer) return Promise.resolve();
  const step = env.stepIdentity?.();
  return typeTutorialPrompt({ composer, text: value, reduced: instant || env.motionReduced || (() => true),
    current: () => env.s.composer === composer && sameTutorialStep(env, step, title) });
}

export function openTutorialMemoReply(d, memo) {
  if (!memo) throw new Error('연습 메모를 찾지 못했습니다. [다시 하기]를 눌러 주세요.');
  d.s.active = { kind: 'memo', id: memo.id };
  d.openReply({ key: Date.now(), kind: 'memo', memoId: memo.id, ref: memo.ref, quote: memo.body ?? memo.text ?? '', anchor: null });
}

export function stepHelpers(env) {
  const { d, s, ctx, config, focusIn, rectOf, pad, q, fdoc, inFrame, frameRect, selectFor, locate, phraseRect, cw } = env;
  const finish = { title: '연습을 마쳤습니다', text: '완료하면 지금의 연습 문서와 메모·검토 기록을 내 문서함에 보관합니다. 새 연습은 튜토리얼 메뉴에서 언제든 다시 시작할 수 있습니다.', center: true, next: '완료하고 문서함에 저장', last: true };
  const intro = (title, text) => ({ title, text, center: true, next: '시작하기' });
  const paragraph = prefix => (s.paragraphs || []).find(p => String(p.text || '').includes(prefix));
  const focus = prefix => { const p = paragraph(prefix); if (p) focusIn(d, { ref: p.ref, start: 0, end: length(p.text) }, { quiet: true }); return p; };
  const frameButton = (...labels) => [...(fdoc()?.querySelectorAll('button') || [])].find(b => {
    const name = `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.textContent || ''}`.replace(/\s/g, '');
    return b.getBoundingClientRect().width && labels.some(label => name.includes(label.replace(/\s/g, '')));
  });
  const frameDialog = kind => shapeDialog(fdoc(), kind);
  const activate = button => env.activate ? env.activate(button) : button.click();
  const closeFrameDialog = kind => { const box = frameDialog(kind); const b = box?.querySelector('.dialog-close') || [...(box?.querySelectorAll('button') || [])].find(b => /^(취소|닫기|Cancel)/.test(b.textContent.replace(/\s/g, ''))); if (b) activate(b); };
  const openShape = async (kind, title) => {
    const ticket = env.stepIdentity?.();
    // 글자 모양은 실제 선택 범위가 있어야 열린다. 앞 단계를 건너뛰었어도 같은 예시를 선택한다.
    const selected = await selectFor(kind === 'char' ? '장평 50%' : '줄 간격 250%');
    if (env.isCurrentStep?.(title) === false || (env.stepIdentity && env.stepIdentity() !== ticket)) return;
    if (!selected) throw new Error('모양을 확인할 예시 글을 찾지 못했습니다');
    closeFrameDialog(kind === 'char' ? 'para' : 'char');
    const b = fdoc()?.querySelector(`button[data-cmd="format:${kind === 'char' ? 'char' : 'para'}-shape"]`);
    if (!b) throw new Error('편집기 도구 막대의 모양 단추가 보이지 않습니다');
    activate(b);
  };
  const reveal = element => element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const top = selector => () => pad(rectOf(q(selector)), 4);
  const memo = () => (s.memos || []).find(m => String(m.text || m.body || '').includes('튜토리얼에서 남긴 메모')) || s.memos?.at(-1);
  const memoCard = () => memo() ? q(`.rcard[data-kind="memo"][data-id="${memo().id}"]`) : null;
  const fill = (selector, value) => typeInTutorialField(env, q(selector), value);

  return { finish, intro, paragraph, focus, frameButton, frameDialog, closeFrameDialog, openShape, reveal, top, memo, memoCard, fill };
}
