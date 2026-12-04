import type { RibbonIcon } from './ribbon-icons';

/** The registry owns the action, default label, shortcut and availability. */
export type RibbonTool = readonly [command: string, icon: RibbonIcon, labelKey?: string, params?: Record<string, unknown>];
interface RibbonGroup {
  title: string;
  large: readonly RibbonTool[];
  compact?: readonly RibbonTool[];
}

export const ribbonLayout: Readonly<Record<string, readonly RibbonGroup[]>> = {
  // [hwpx-cowork] 편집 탭은 index.html의 기본 도구 상자를 그대로 사용한다.
  edit: [],
  view: [
    { title: 'zoom', large: [['view:zoom-dialog', 'zoom'], ['view:zoom-fit-page', 'fitPage'], ['view:zoom-fit-width', 'fitWidth']] },
    { title: 'display', large: [['view:ctrl-mark', 'ctrlMark'], ['view:toggle-grid', 'grid']],
      compact: [['view:para-mark', 'paraMark'], ['view:border-transparent', 'transparentBorder'], ['view:grid-settings', 'gridSettings']] },
    { title: 'workspace', large: [['view:form-mode', 'formMode']], compact: [['view:toolbox-format', 'formatToolbar', 'formatToolbar']] },
  ],
  insert: [
    { title: 'objects', large: [['table:create', 'table'], ['insert:image', 'image'], ['insert:shape', 'shape']],
      compact: [['insert:textbox', 'textbox'], ['insert:chart', 'chart'], ['insert:equation', 'equation']] },
    { title: 'text', large: [['insert:symbols', 'symbol'], ['insert:document', 'insertFile', 'insertFile']] },
    { title: 'reference', large: [['insert:hyperlink', 'link'], ['insert:bookmark', 'bookmark']],
      compact: [['insert:footnote', 'footnote'], ['insert:endnote', 'endnote']] },
  ],
  format: [
    { title: 'styles', large: [['format:apply-style', 'style'], ['format:style-dialog', 'manageStyles', 'manageStyles']] },
    { title: 'typeParagraph', large: [['format:char-shape', 'char'], ['format:para-shape', 'para']] },
    // [hwpx-cowork] 2026-12-03 예전 기본 도구 상자의 [문단 번호] 단추(format:toggle-numbering)를 리본이 가리므로 여기에 옮긴다.
    { title: 'lists', large: [['format:toggle-numbering', 'numbering', 'numbering'], ['format:bullet-shape', 'bulletShape']],
      compact: [['format:para-num-shape', 'paraNumShape']] },
    { title: 'outline', large: [['format:outline-num-shape', 'outlineShape', 'outlineShape']],
      compact: [['format:outline-toggle', 'outlineShape'], ['format:level-increase', 'levelUp'], ['format:level-decrease', 'levelDown']] },
  ],
  page: [
    { title: 'paper', large: [['page:setup', 'paper'], ['page:setup', 'margins', 'margins', { focus: 'margins' }]],
      compact: [['page:portrait', 'portrait'], ['page:landscape', 'landscape']] },
    { title: 'background', large: [['page:edit-master-text', 'master', 'masterText'], ['page:page-border', 'pageBorder', 'pageBorder']] },
    { title: 'pageMarks', large: [['page:header-create', 'header', 'header'], ['page:footer-create', 'footer', 'footer']],
      compact: [['page:pagenum-pos', 'pageNum', 'pageNumber'], ['page:new-page-num', 'newPageNum'], ['page:hide-current', 'hide', 'hidePage']] },
    { title: 'sections', large: [['page:col-settings', 'columns'], ['page:section-settings', 'section', 'sectionSettings']],
      compact: [['page:break', 'pageBreak'], ['page:column-break', 'columnBreak'], ['page:section-break', 'sectionBreak', 'sectionBreak']] },
  ],
  table: [
    { title: 'tableFill', large: [] },
    { title: 'tableBorders', large: [] },
    { title: 'tablePresets', large: [] },
    { title: 'rows', large: [['table:insert-row-col', 'addRow'], ['table:delete-row-col', 'delRow']] },
    { title: 'cells', large: [['table:cell-merge', 'merge'], ['table:cell-split', 'split']],
      compact: [['table:cell-width-equal', 'widthEqual'], ['table:cell-height-equal', 'heightEqual']] },
    { title: 'table', large: [['table:cell-props', 'cellProps'], ['table:create', 'table']] },
    { title: 'calculate', large: [['table:block-sum', 'sum']], compact: [['table:block-avg', 'avg'], ['table:auto-fill', 'autoFill']] },
  ],
  picture: [
    { title: 'picture', large: [['object:picture-crop', 'crop', 'crop'], ['object:picture-change', 'replacePicture', 'replacePicture'], ['insert:picture-props', 'objProps', 'pictureSize', { tab: 'basic' }]],
      compact: [['object:picture-effects', 'effects', 'effects'], ['insert:caption-toggle', 'caption', 'caption'], ['object:picture-save', 'savePicture', 'savePicture']] },
    { title: 'rotate', large: [['insert:rotate-ccw', 'rotateLeft', 'left90'], ['insert:rotate-cw', 'rotateRight', 'right90']],
      compact: [['insert:flip-horz', 'flip'], ['insert:flip-vert', 'flipVertical']] },
    { title: 'arrange', large: [['object:in-front-of-text', 'front'], ['object:behind-text', 'back']],
      compact: [['object:order-first', 'front', 'front'], ['object:order-last', 'back', 'back']] },
  ],
  review: [
    { title: 'memos', large: [['review:memo-new', 'memo'], ['review:memo-delete', 'memoDelete']],
      compact: [['review:memo-prev', 'prev'], ['review:memo-next', 'next'], ['review:memo-show-all', 'memoAll']] },
    { title: 'changes', large: [['review:track-changes', 'track'], ['review:change-accept', 'accept'], ['review:change-reject', 'reject']],
      compact: [['review:change-prev', 'prev'], ['review:change-next', 'next']] },
    { title: 'compare', large: [['edit:document-history', 'history'], ['edit:compare-documents', 'compare']] },
  ],
  tool: [
    { title: 'contents', large: [['tool:toc-make', 'toc'], ['tool:toc-update', 'refresh']],
      compact: [['tool:toc-mark-title', 'tocMark'], ['tool:toc-hide-title', 'hide'], ['tool:toc-update-all', 'refresh']] },
    { title: 'workspace', large: [['tool:options', 'options']] },
  ],
  ai: [
    { title: 'aiRequest', large: [['ext:cowork.ai-review', 'aiRequest', 'askAi']] },
    { title: 'aiQuick', large: [['ext:cowork.quick-review', 'aiQuickReview', 'quickReview'], ['ext:cowork.quick-suggest', 'aiQuickRewrite', 'quickRewrite']] },
    // [hwpx-cowork] 2026-12-03 기관 서식 학습 — cowork 플러그인이 menu-action 'agency-learn' 을 웹 앱에 알린다(예시 문서로 서식 skill 만들기).
    // [hwpx-cowork] 2026-12-04 사용자 지시 '매크로의 위치는 AI 탭': 이 단추가 기관 서식 패널(지정·뼈대·표 꼴·학습·매크로)의 유일한 자리 — 이름 '기관 서식'(명령 id 는 그대로).
    // 그림은 스타일 관리와 같은 한컴 아이콘 칸(서식을 다루는 명령). 플러그인이 없는 독립 편집기에서는 명령이 없어 단추도 그리지 않는다.
    { title: 'aiSkill', large: [['ext:cowork.agency-learn', 'manageStyles', 'agencyLearn']] },
    { title: 'aiAssistant', large: [['ext:ai.toggle-panel', 'aiRequest'], ['ext:ai.settings', 'options']] },
  ],
};
