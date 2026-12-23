// 기능별 튜토리얼 단계. 실행기와 코스 구성은 이 파일 밖에서 관리합니다.
import { stepHelpers, el } from './common.js';
import { tutorialScene } from '../tutorial-scenes.js';

export function buildClipboard(env) {
  const { d, s, rectOf, pad, q, fdoc, inFrame, frameRect, selectFor, locate, phraseRect } = env;
  const { finish, intro, focus, frameButton, frameDialog, closeFrameDialog, openShape } = stepHelpers(env);
  const charPicked = () => !!s.selection && !s.selection.collapsed && !!String(s.selection.text || '').trim();
  const studio = () => { try { return fdoc()?.defaultView?.rhwpStudio?.automation || null; } catch { return null; } };
  const codesShown = () => { try { return !!studio()?.getContext?.()?.showControlCodes; } catch { return false; } };
  const frameEl = selector => { const node = fdoc()?.querySelector(selector); return node && node.getBoundingClientRect().width ? node : null; };
  const allItem = () => frameEl('.md-item[data-cmd="edit:select-all"]');
  const editMenu = () => frameEl('.menu-title[data-i18n="menu.edit"]');
  const copyControl = () => frameEl('.md-item[data-cmd="edit:copy"]') || frameButton('복사하기');
  const toolsControl = () => q('[data-testid="toggle-editor-tools"]') || q('[data-testid="bar-more-toggle"]');
  const toolsArea = () => rectOf(toolsControl()?.closest?.('.office-popover, [role="menu"]'));
  const toolsOn = () => !!(copyControl() || editMenu());
  // 앞 준비 단계(도구 막대 켜기)가 제거됐더라도 버튼이 숨겨져 있으면 [⋯]/[편집 도구 막대]로 안전하게 안내한다.
  const toolbarTarget = (...labels) => inFrame(frameButton(...labels)) || rectOf(toolsControl());
  const selected = () => { const text = String(s.selection?.text || ''); return !s.selection?.collapsed && text.includes('영역 시작') && text.includes('영역 끝'); };
  const copyStart = env.clipboard?.seq || 0;
  const copiedSelection = () => env.clipboard?.seq > copyStart && env.clipboard.type === 'copy' && env.clipboard.text.includes('영역 시작') && env.clipboard.text.includes('영역 끝');
  const copied = () => copiedSelection() && env.clipboard.tables > 0 && env.clipboard.images > 0;
  const selectionLost = () => !copied() && (!locate('영역 시작') || !locate('영역 끝') || copiedSelection()) ? (env.touch ? 2 : 1) : null;
  const selectAll = () => { if (!studio()?.execute) throw new Error('편집기가 준비된 뒤 다시 눌러 주세요.'); return studio().execute('edit:select-all'); };
  const toolsStep = { title: '편집 도구 막대 켜기', press: () => (q('[data-testid="toggle-editor-tools"]') ? '편집 메뉴' : null),
    text: () => (q('[data-testid="toggle-editor-tools"]') ? '초록 테두리의 [편집 메뉴 및 서식 막대]를 누르세요. 편집기 메뉴와 도구 막대가 나타납니다.' : '휴대폰 화면에서는 편집기 메뉴와 도구 막대가 숨겨져 있습니다. 위 [문서 작업] 메뉴를 여세요.'),
    ring: () => pad(rectOf(toolsControl()), 4), open: toolsArea,
    until: toolsOn };
  const steps = [
    intro('한글과 복사·붙여넣기', `웹 문서에서 글·표·그림을 복사하고, 한/글에 붙여넣는 흐름을 그림으로 살펴봅니다. PC에서는 직접 따라 해 볼 수 있고, 그림만 보고 다음 연습으로 이어가도 됩니다.${env.touch ? ' 휴대폰에서는 그림으로 흐름을 확인한 뒤 편집 기능을 둘러보세요.' : ''}`),
    { title: '복사할 내용을 직접 선택하기',
      press: () => (env.touch ? (allItem() ? '모두 선택' : editMenu() ? '편집' : null) : null),
      text: () => (env.touch ? (allItem() ? '초록 테두리의 [모두 선택]을 누르거나 아래 [예시 영역 바로 선택하기]를 누르세요. 또는 [붙여넣기 흐름 보기]로 바로 살펴볼 수 있습니다.' : '휴대폰에서는 [예시 영역 바로 선택하기]로 한 번에 선택하거나 [붙여넣기 흐름 보기]로 붙여넣는 모습을 확인하세요.')
        : '문서에서 Ctrl+A로 전체를 선택하거나 아래 [예시 영역 바로 선택하기]를 누르세요. 먼저 흐름을 보고 싶으면 [붙여넣기 흐름 보기]를 누르세요.'),
      enter: () => { focus('영역 시작'); },
      ring: () => (env.touch ? pad(inFrame(allItem() || editMenu()), 4) || phraseRect('영역 시작') : phraseRect('영역 시작') || frameRect()),
      action: { label: '예시 영역 바로 선택하기', show: () => !selected() && !copied(), run: selectAll },
      next: '붙여넣기 흐름 보기', nextPlain: true, nextTo: '한/글에 붙여넣는 흐름',
      until: () => selected() || copied(), lost: selectionLost },
    { title: '선택한 내용을 실제로 복사하기', press: () => (copyControl() ? '복사하기' : null),
      text: () => {
        if (!selected()) return '복사할 글이 선택되지 않았습니다. [복사할 내용 다시 선택]을 눌러 주세요.';
        if (copyControl()) return env.touch ? '편집기의 초록 테두리 [복사하기]를 누르세요. 글·표·그림이 복사되면 다음으로 이동합니다.'
          : '편집기의 초록 테두리 [복사하기]를 누르거나 Ctrl+C를 누르세요. 글·표·그림이 복사되면 다음으로 이동합니다.';
        if (editMenu()) return env.touch ? '편집기의 [편집] 메뉴에서 [복사하기]를 누르세요.'
          : '편집기의 [편집] 메뉴에서 [복사하기]를 누르거나 Ctrl+C를 누르세요.';
        return env.touch ? '금빛 메뉴에서 편집 도구 막대를 켠 뒤 [복사하기]를 누르세요.'
          : '문서에서 Ctrl+C를 누르세요. 메뉴로 복사하려면 금빛 버튼을 눌러 편집 도구 막대를 켜세요.';
      },
      reveal: () => copyControl() || editMenu() || toolsControl(),
      ring: () => pad(inFrame(copyControl() || editMenu()) || rectOf(toolsControl()), 4),
      open: () => copyControl() || editMenu() ? null : toolsArea(),
      action: { label: '복사할 내용 다시 선택', show: () => !selected(), run: selectAll },
      until: copied, lost: selectionLost },
    { stepId: '1s3lf9h', title: '한/글에 붙여넣는 흐름', text: '웹에서 고른 글·표·그림을 복사해 한/글에 붙여넣는 흐름입니다. 표의 병합과 칸 너비, 그림 크기가 그대로 옵니다. 다 보지 않아도 다음으로 진행할 수 있습니다.', center: true,
      scene: 'hangul-paste', example: root => tutorialScene(root, 'hangul-paste', { reduced: env.motionReduced }), next: '직접 따라 하는 방법' },
    { title: '한/글에 붙여넣기', text: '직접 해 보려면 한글에서 새 문서를 열고 Ctrl+V를 누르세요. 붙여넣은 표의 병합과 칸 너비, 그림 크기를 확인한 뒤 이 화면으로 돌아오면 됩니다. 한글이 없거나 그림으로 충분하다면 다음으로 계속하세요.', center: true,
      example: root => { const note = el('p', '복사한 내용이 바뀌었다면 이전 단계로 돌아가 웹 문서에서 다시 복사하세요.', 'tour-demo-note'); root.append(note); }, next: '다음 단계' },
    { title: '표의 병합과 칸 너비', text: '표에는 병합한 칸과 서로 다른 열 너비가 있습니다. 한/글에 붙여넣은 표도 같은 구조인지 비교하세요. 웹에서 표 칸을 누르면 표 편집 메뉴를 사용할 수 있습니다.', enter: () => focus('표준서식 표'), ring: () => phraseRect('표준서식 표'), next: '그림과 도형 보기' },
    { title: '그림·도형의 크기', text: () => (frameButton('개체속성') ? '납작한 그림과 여러 도형을 넣어 둔 예시입니다. 그림을 누른 뒤 [개체 속성]으로 크기를 확인합니다. 의도한 크기와 캡션이 함께 유지되는지 살펴보세요.' : '납작한 그림과 여러 도형을 넣어 둔 예시입니다. 도구 막대가 숨겨져 있으면 위 [문서 작업] → [편집 메뉴 및 서식 막대]를 켠 뒤 그림의 [개체 속성]을 확인해 보세요.'),
      centerCard: true, enter: () => focus('아래 그림은 원래'), reveal: () => frameButton('개체속성') || toolsControl(), ring: () => pad(toolbarTarget('개체속성'), 4), next: '조판 부호 보기' },
    { title: '조판 부호 켜기', press: () => (frameButton('조판부호') ? '조판 부호' : null),
      text: '조판 부호를 켜면 각주·미주·책갈피·누름틀 같은 숨은 구조가 보입니다. 도구 단추나 아래 [조판 부호 켜기/끄기]를 누르고 문서의 표시를 살펴보세요. 다음 단계로 가면 원래 표시 설정으로 되돌립니다.',
      reveal: () => frameButton('조판부호') || toolsControl(), ring: () => pad(toolbarTarget('조판부호'), 4),
      enter: () => { focus('각주가 있습니다'); const before = codesShown(); return () => { if (codesShown() !== before) studio()?.execute?.('view:ctrl-mark'); }; },
      action: { label: '조판 부호 켜기/끄기', run: () => { const b = frameButton('조판부호'); if (b) env.activate(b); else if (studio()?.execute) studio().execute('view:ctrl-mark'); else throw new Error('편집기가 준비되면 다시 눌러 주세요.'); } }, next: '다음 단계' },
    { title: '링크·책갈피·수식', text: '책갈피와 하이퍼링크는 위치와 주소를, 누름틀은 안내 글을, 수식은 수식 개체를 유지합니다. 아래 버튼으로 해당 예시 문장으로 이동해 봅니다.', ring: () => phraseRect('책갈피:'), action: { label: '책갈피 예시로 이동', run: () => { focus('책갈피:'); } }, next: '글자 모양 보기' },
    { title: '글자 모양 열기', press: () => (charPicked() && frameButton('글자모양') ? '글자 모양' : null),
      text: () => (charPicked() ? (frameButton('글자모양') ? '초록 테두리의 [글자 모양]을 누르세요. 고른 글의 글꼴·크기·장평·자간이 창에 나옵니다.' : '위 [문서 작업] → [편집 메뉴 및 서식 막대]를 켠 뒤 [글자 모양]을 누르세요.') : `‘장평 50%’ 같은 예시 글을 ${env.dragHow || '끌어'} 고르거나 아래 [예시 글 바로 선택하기]를 누른 뒤 [글자 모양]을 여세요.`),
      reveal: () => (charPicked() ? frameButton('글자모양') || toolsControl() : null), ring: () => (charPicked() ? pad(toolbarTarget('글자모양'), 4) : phraseRect('장평 50%')),
      action: { label: '예시 글 바로 선택하기', show: () => !charPicked(), run: () => selectFor('장평 50%') },
      until: () => !!frameDialog('char') },
    { title: '글자 모양 값 확인', text: () => frameDialog('char') ? '열린 글자 모양 창에서 글꼴·크기·장평·자간을 확인하세요. 다음으로 가면 이 창을 닫습니다.' : '글자 모양 창이 열려 있지 않습니다. 아래 [글자 모양 열기]로 현재 선택한 글의 값을 확인하거나 다음으로 진행하세요.',
      ring: () => pad(inFrame(frameDialog('char')), 4), open: () => inFrame(frameDialog('char')), next: '문단 모양 보기', closeOnBack: true, leave: () => closeFrameDialog('char'),
      action: { label: '글자 모양 열기', show: () => !frameDialog('char'), run: () => openShape('char', '글자 모양 값 확인') } },
    { title: '문단 모양과 줄 간격', press: () => (frameButton('문단모양') ? '문단 모양' : null),
      text: () => (frameButton('문단모양') ? '가운데·오른쪽 정렬, 줄 간격, 여백과 들여쓰기는 문단 모양입니다. 초록 테두리의 [문단 모양]을 눌러 커서가 있는 문단의 값을 확인하세요.' : '도구 막대가 숨겨져 있으면 위 [문서 작업] → [편집 메뉴 및 서식 막대]를 켠 뒤 [문단 모양]을 누르세요.'),
      reveal: () => frameButton('문단모양') || toolsControl(), ring: () => pad(toolbarTarget('문단모양'), 4),
      until: () => !!frameDialog('para') },
    { title: '문단 모양 값 확인', text: () => frameDialog('para') ? '열린 문단 모양 창에서 정렬·줄 간격·들여쓰기·문단 앞뒤 간격을 확인하세요. 다음으로 가면 이 창을 닫습니다.' : '문단 모양 창이 열려 있지 않습니다. 아래 [문단 모양 열기]로 현재 문단의 값을 확인하거나 다음으로 진행하세요.',
      ring: () => pad(inFrame(frameDialog('para')), 4), open: () => inFrame(frameDialog('para')), next: '표 단축키 보기', closeOnBack: true, leave: () => closeFrameDialog('para'),
      action: { label: '문단 모양 열기', show: () => !frameDialog('para'), run: () => openShape('para', '문단 모양 값 확인') } },
    { title: '표 단축키 연습 위치', text: '연습 표의 칸을 누른 뒤 Ctrl+Enter는 줄 추가, Ctrl+Backspace·Ctrl+Y는 줄 지우기, Alt+Insert는 줄/칸 추가 창, F5 뒤 P는 표/셀 속성입니다. 실제 키 입력은 원하는 항목만 해 보고 Ctrl+Z로 되돌리세요.', enter: () => focus('연습 칸 1'), ring: () => phraseRect('연습 칸 1'), next: '모양 복사 보기' },
    { title: '모양 복사', press: () => (frameButton('모양복사') ? '모양 복사' : null),
      text: () => (frameButton('모양복사') ? '원본 글의 모양을 Alt+C 또는 [모양 복사]로 기억하고, 대상 글을 골라 적용합니다. 아래 버튼으로 원본 글을 고른 뒤 [모양 복사]를 눌러 보세요.' : '원본 글의 모양을 Alt+C 또는 [모양 복사]로 기억하고 적용합니다. 도구 막대가 숨겨져 있으면 위 [문서 작업] → [편집 메뉴 및 서식 막대]를 켜 보세요.'),
      reveal: () => frameButton('모양복사') || toolsControl(), ring: () => pad(toolbarTarget('모양복사'), 4),
      action: { label: '모양 복사 원본 선택', run: () => selectFor('이 글자 모양을 복사하세요') }, next: '반대로 붙여넣기 알아보기' },
    { title: '한/글에서 웹 편집기로 붙여넣기', text: '반대로 한/글의 표나 그림을 복사해 이 문서의 끝에 Ctrl+V로 붙여 넣을 수 있습니다. 브라우저 권한이나 설치 환경에 따라 지원 형식이 다를 수 있으므로 붙은 결과를 확인합니다.', enter: () => focus('한글에서 표나 그림이 든 부분을'), next: '완료 단계로' }, finish,
  ];
  if (env.touch) steps.splice(1, 0, toolsStep);
  return steps;
}
