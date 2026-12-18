import { buildAdvanced } from './advanced.js';
import { stepHelpers, el } from './common.js';
import { proposalControl, requestControl } from '../tutorial-targets.js';

export function buildMotionThemes(env) {
  const { d, s, ctx, rectOf, pad, focusIn } = env;
  // 서버·Pages 워커는 단계의 설명만 만든다. 실제 화면에서 테마 손잡이를 전달한다.
  const { motionPrefs, chooseMotion, previewURL, tryTheme, EFFECT_OPTIONS, themeId, legacyEffects } = env.motionThemes || {};
  const { intro, finish } = stepHelpers(env);
  const steps = [intro('AI 적용 방식과 반영 효과', '연습 보고서의 같은 제안을 실시간 문서와 내 수정본에서 각각 판단합니다. 미리 준비한 예시 답변을 사용합니다.')];
  function selection(key) {
    const prefs = motionPrefs();
    const switchValues = Object.fromEntries(EFFECT_OPTIONS.map(({key}) => [key, !!prefs.options?.[key]]));
    const id = ctx[key] || prefs.theme;
    const effects = { ...switchValues, ...legacyEffects(id), ...ctx[key+'Effects'] };
    if (!ctx[key+'Effects'] && typeof ctx[key+'Typing'] === 'boolean') effects.typing = ctx[key+'Typing'];
    const theme = themeId(id);
    return { theme: prefs.themes.some(t => t.id === theme) ? theme : prefs.theme, effects };
  }
  function picker(key, save = false) {
    return root => {
      const group = el('div'); group.setAttribute('role','group'); group.setAttribute('aria-label','반영 효과');
      Object.assign(group.style, { display:'flex', flexWrap:'wrap', gap:'4px' });
      const prefs = motionPrefs();
      const initial = selection(save && !ctx[key] ? 'M2Theme' : key);
      const effects = initial.effects;
      const select = id => {
        ctx[key] = id; ctx[key+'Effects'] = { ...effects };
        tryTheme(id, d, effects);
        for (const b of group.children) b.setAttribute('aria-pressed', String(b.dataset.trialTheme === ctx[key]));
      };
      for (const t of prefs.themes) {
        const b = el('button'); b.type = 'button'; b.dataset.trialTheme = t.id; b.title = t.description;
        const img = el('img'); img.src = previewURL(t.id); img.width = 42; img.height = 19; img.alt = '';
        b.append(img, el('span',t.name)); b.onclick = () => select(t.id); group.append(b);
      }
      select(initial.theme); root.append(group);
      for (const opt of EFFECT_OPTIONS) {
        const input = el('input'); input.type = 'checkbox'; input.checked = effects[opt.key];
        input.onchange = () => { effects[opt.key] = input.checked; select(ctx[key]); };
        const label = el('label',null,'tour-typing-option'); label.append(input,opt.label); root.append(label);
      }
    };
  }
  for (const [id, mode, label] of [['M1','realtime','실시간 문서'],['M2','review','내 수정본']]) {
    const themeKey = id + 'Theme';
    const task = { id, title:label + ' 예시 요청', target:{doc:true}, why:'연습 보고서에 미리 준비한 예시 답변이 들어옵니다.',
      prompt:'결과 검토 문단을 넣고 제목과 서식을 정리해 줘.', look:'문단·제목·서식의 제안을 확인합니다.' };
    const ask = buildAdvanced(env,[task])[1];
    const request = () => (s.requests || []).find(r => r.rid === ctx['rid'+id]);
    const proposals = () => (s.proposals || []).filter(p => p.rid === request()?.rid);
    const got = p => !!p && (p.status === 'applied' || d.proposalDone?.(p));
    const target = type => proposals().find(p => p.type === type);
    const control = (type, action) => type ? proposalControl(document,target(type)?.pid,action,request()?.rid) : requestControl(document,request()?.rid);
    function show(type) {
      const r = request(); if (!r) return;
      s.tab = 'ai'; s.activeRid = r.rid; s.active = {kind:'request',id:String(r.rid)}; s.panelPing = (s.panelPing || 0)+1;
      const p = target(type) || proposals().find(p => p.status==='pending' && !got(p));
      if (p && (p.afterRef || p.ref)) focusIn(d, {ref:p.afterRef || p.ref}, {quiet:true});
    }
    steps.push({title:label+'의 테마 고르기', center:true,
      text:mode==='realtime'?'먼저 체험할 효과를 고르세요. 실시간 문서의 [반영]은 공유 문서를 바로 바꿉니다.':'이번에는 다른 효과로 같은 예시를 다시 볼 수 있습니다. 승인 방식의 [반영]은 내 수정본에 들어갑니다.',
      enter:async () => { if (s.settings?.editMode !== mode) await d.patchSettings({editMode:mode}); },
      example:picker(themeKey), next:'예시 요청 열기' });
    const startRequest = ask.enter;
    const trial = () => { const {theme,effects} = selection(themeKey); tryTheme(theme,d,effects); };
    steps.push({ ...ask, enter:() => { trial(); return startRequest(); } });
    for (const [type,action,title,tip] of [
      ['replace','apply','제목 변경 반영','제목의 ‘종합’을 ‘요약’으로 바꾸는 제안에서 [반영]을 누르세요.'],
      ['format','reject','서식 변경 거절','제목 서식 제안에서 [거절]을 누르세요.'],
      [null,'apply','나머지 모두 반영','요청의 [남은 n건 반영]을 눌러 검토 기준과 안내 문단을 반영하세요.'],
    ]) {
      const button = () => control(type,action);
      steps.push({ title:label+'에서 '+title, text:tip, press:type ? action==='reject'?'거절':'반영' : '남은 제안 반영',
        enter:() => { trial(); show(type); }, wait:true, idle:() => request()?.status==='done',
        reveal:button, click:button, ring:() => pad(rectOf(button()),4), open:() => rectOf(env.q('.panel')),
        until:() => type ? action==='reject' ? target(type)?.status==='rejected' : got(target(type)) :
          proposals().length >= 3 && proposals().every(p => p.status==='rejected' || got(p)) });
    }
  }
  steps.push({ title:'내 반영 효과 저장', center:true, text:'앞으로 문서에서 사용할 효과를 고르고 [이 효과 저장]을 누르세요.',
    example:picker('savedTheme',true), action:{label:'이 효과 저장',run:async () => {
      const {theme,effects} = selection('savedTheme');
      ctx.motionSaved = await chooseMotion({theme,options:effects});
    }}, until:() => ctx.motionSaved === true });
  steps.push(finish);
  return steps;
}
