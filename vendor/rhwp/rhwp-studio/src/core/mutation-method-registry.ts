/**
 * [Task #2327] 문서 변경 WasmBridge 메서드의 단일 권위 목록(레지스트리).
 *
 * studio 의 undo 는 executeOperation → CommandHistory 경유가 전제이지만 강제
 * 장치가 없어 기록이 옵트인이다 — 미기록 뮤테이션은 ① 해당 편집 undo 불가
 * ② redo 스택 미무효화 ③ 스냅샷 undo 의 전체 문서 복원에 동반 파괴, 3중
 * 위험을 만든다 (#2027/#2037/#2053/#2077 재발 계급).
 *
 * 이 레지스트리는 tests/mutation-routing-guard.test.ts 가 파싱해 저작 시점에
 * ① 브리지 신규/rename 뮤테이터의 분류 누락(양방향 드리프트)과 ② 뮤테이션
 * 표면 원장(BASELINE)의 증가를 차단한다. 브리지에 문서 변경 메서드를 추가하면
 * 두 목록 중 하나에 반드시 분류해야 한다.
 *
 * (초기 설계의 DEV 런타임 opDepth 가드는 kind:'record' 계약(드래그/이동/표
 * nudge — 뮤테이션을 record 전에 직접 적용)을 구분하지 못해 일상 편집마다
 * 오탐하고 warnedMethods 소진으로 진짜 미라우팅까지 침묵시켜, 저작 시점 소스
 * 가드만 남겼다. 자세한 근거: PR #2329 리뷰 스레드.)
 */

/** 문서 IR(직렬화 결과)을 바꾸는 WasmBridge 공개 메서드 전수. */
export const MUTATING_METHODS: readonly string[] = [
  'applyBodyRangeFormat', 'swapBodyRangeFormat', 'applyCellRangeFormat', // [hwpx-cowork] 선택 전체를 원본 좌표의 한 이력으로 기록한다.
  // 쪽/구역/다단
  'setPageDef', 'setPageMargin', 'setSectionDef', 'setSectionDefAll', 'setPageBorderFill', 'setColumnDef',
  // 본문 텍스트/문단
  'insertText', 'insertTextLogical', 'replaceBodyTextLocal', 'deleteText', 'deleteRange', 'splitParagraph', 'mergeParagraph',
  'insertPageBreak', 'insertColumnBreak', 'insertNewNumber', 'setNumberingRestart',
  'deleteCodeControl', 'setNewNumber', // [hwpx-cowork] 조판 부호 지우기 · 새 번호로 시작 넣기/고치기
  'clearParagraphBreak', // [hwpx-cowork] 쪽·단 나누기 지우기(Backspace·Delete)
  'deleteRangeAcross', // [hwpx-cowork] 구역을 넘는 범위 지우기 — 구역 합치기(docs/SECTIONS.md)
  // [hwpx-cowork] 한/글 2022 서식·쪽(h2022-format): 현재 다단·다단 설정 나누기·쪽 번호 매기기·감추기·구역 나누기·번호 수준·각주 모양
  'setColumnDefAt', 'insertColumnDefBreak', 'setPageNumbering', 'setPageHide', 'swapPageHide', 'replaceMasterText', 'swapMasterText', 'splitSection', 'changeParaNumberLevel', 'applyFootnoteShape',
  'applyMarkpen', 'applyMarkpenInCell', 'createNumberingEx', // [hwpx-cowork] 형광펜(markpen)·문단 번호 사용자 정의(h2022-format)
  'changeNoteKind', // [hwpx-cowork] 2026-12-03 각주↔미주 바꾸기(엔진 convertNote — menu-parity format)
  'replaceNumberingEx', // [hwpx-cowork] 2026-12-03 개요 번호 모양(번호 정의 그 자리 고치기 — menu-parity format)
  'applyMarkpenTarget', // [hwpx-cowork] 형광펜 — 머리말·꼬리말·각주·미주·표 칸 경로(중첩 표·글상자) 문단(h2022-format 3차)
  'makeTableOfContents', 'updateTableOfContents', 'updateAllTablesOfContents', 'setTitleMark', // [hwpx-cowork] 차례 만들기·새로 고침·제목 차례 표시
  // 셀 텍스트/문단
  'insertTextInCell', 'insertTextInCellDeferredPagination', 'deleteTextInCell',
  'deleteTextInCellDeferredPagination', 'replaceTextInCellDeferredPagination',
  'deleteRangeInCell', 'insertTextLogicalInCellByPath', 'pasteInternalLogicalInCellByPath', 'pasteHtmlLogicalInCellByPath', 'insertTextInCellByPath', 'deleteTextInCellByPath', 'deleteRangeInCellByPath',
  'splitParagraphInCell', 'mergeParagraphInCell', 'splitParagraphInCellByPath',
  'mergeParagraphInCellByPath',
  // 표 구조/속성
  'createTable', 'createTableEx', 'createTableInCellByPath', 'deleteTableControl', 'insertTableRow', 'splitTable', 'mergeTableWithNext',
  'insertTableColumn', 'deleteTableRow', 'deleteTableColumn', 'mergeTableCells',
  'splitTableCell', 'splitTableCellInto', 'splitTableCellsInRange', 'resizeTableCells',
  'resizeTableCellsByPath', // [#7189] 중첩 표 셀 크기 조절 — 평면 resizeTableCells 의 경로 변형
  'moveTableOffset', 'setTableProperties', 'setCellProperties', 'setCellZoneProperties',
  'applyCellBorderFillIds', 'removeBorderFillTails',
  'pasteTableCellsTransposed', 'transposeTableCellsInPlace', 'pasteTableCellsTransposedAsTable',
  'evaluateTableFormula',
  // [hwpx-cowork] 한/글 2022 표(h2022): 셀 크기 같게(엔진 equalizeTableCellSizes)·계산식 필드 넣기·다시 계산·자릿점
  'resizeTableCellsEqual', 'setTableCellFormula', 'updateTableFormulas', 'applyTableThousandsSeparator',
  'transposeTableSwap', // [hwpx-cowork] 표 뒤집기(엔진 swapTable)
  // 그림/도형/수식 개체
  'insertPicture', 'insertPictureInCell', 'relocateFloatingPicture',
  'assignPictureImage', 'setPictureProperties',
  'setHeaderFooterPictureProperties', 'setCellPicturePropertiesByPath',
  'setCellShapePropertiesByPath', 'deletePictureControl', 'deleteCellPictureControlByPath',
  'deleteCellShapeControlByPath',
  'createShapeControl', 'setShapeProperties', 'deleteShapeControl', 'changeShapeZOrder',
  'applyShapeZOrderPairs', // [#5769 후속] z 절대 대입 — SetZOrderCommand 의 undo/redo 경로
  'groupShapes', 'ungroupShape', 'moveLineEndpoint', 'updateConnectorsInSection',
  'moveLineEndpointByPath', // [hwpx-cowork] upstream v0.9.2 #9229 칸·머리말 안 직선 끝점 — 끌기 종료가 MoveLineEndpointCommand record 로 기록
  'insertEquation', 'promoteOleEquation', 'setEquationProperties', 'setNoteEquationProperties', 'deleteEquationControl',
  // 차트 데이터 (#4694) — bin_data_content 슬롯 바이트 변이 (IR 무변경이지만 직렬화 결과가 바뀐다)
  'setChartData', 'setChartDataByIndex',
  'setChartFormatByIndex', // [hwpx-cowork] 2026-11-12 한/글 2022 차트 종류·구성·색·레이아웃(h2022-chart) — 대화상자가 executeOperation snapshot 안에서 부른다
  'insertChart', // [hwpx-cowork] 차트 넣기 — 컨트롤 + Chart/chartN.xml 슬롯
  // 각주/미주
  'insertFootnote', 'insertEndnote', 'deleteFootnote', 'applyEndnoteShape', 'swapNoteShape',
  'insertTextInFootnote', 'deleteTextInFootnote', 'splitParagraphInFootnote',
  'mergeParagraphInFootnote', 'applyParaFormatInFootnote', 'applyCharFormatInFootnote',
  // 붙여넣기
  'pasteInternal', 'pasteInternalInCell', 'pasteInternalInCellByPath', 'pasteControl',
  'pasteHtml', 'pasteHtmlInCell', 'pasteHtmlInCellByPath', 'pasteHwpJson', 'pasteDocumentFragment', 'pasteHwpJsonFragment', 'pasteCells', // [hwpx-cowork]
  'applyFormatBrush', // [hwpx-cowork] One undoable Alt+C application.
  // 글자/문단 모양
  'applyCharFormat', 'setCharShapeId', 'applyCharFormatInCell', 'applyCharFormatInCellByPath',
  'setCharShapeIdInCell', 'setCharShapeIdInCellByPath',
  'setCharShapeRuns', 'setCharShapeRunsInCellByPath',
  'applyParaFormat', 'setParaShapeId', 'applyParaFormatInCell', 'setCellParaShapeId',
  'applyParaFormatInCellByPath', 'setCellParaShapeIdByPath',
  // 스타일/번호 정의 (DocInfo 변이 포함)
  'updateStyle', 'updateStyleShapes', 'createStyle', 'deleteStyle', 'applyStyle',
  'applyCellStyle', 'applyCellStyleByPath', 'createNumbering', 'ensureDefaultNumbering', 'ensureDefaultBullet',
  'findOrCreateFontId', 'findOrCreateFontIdForLang',
  // 머리말/꼬리말
  'createHeaderFooter', 'deleteHeaderFooter', 'toggleHideHeaderFooter',
  'insertTextInHeaderFooter', 'deleteTextInHeaderFooter', 'replaceRangeInHeaderFooter',
  'splitParagraphInHeaderFooter', 'mergeParagraphInHeaderFooter',
  'applyCharFormatInHeaderFooter', 'applyParaFormatInHf', 'insertFieldInHf', 'applyHfTemplate',
  // 필드/양식/찾아바꾸기/책갈피
  'insertHyperlink', 'updateHyperlink', 'replaceHyperlinkText', 'removeHyperlink',
  'insertBookmarkHyperlink', 'updateBookmarkHyperlink', // [hwpx-cowork] 2026-12-03 책갈피 링크(하이퍼링크 창 책갈피 탭)
  'setFieldValue', 'setFieldValueByName', 'removeFieldAt', 'insertClickHereField',
  'updateClickHereProps', 'setFormValue', 'setFormValueInCell', 'applyFormActionUpdates',
  'replaceText', 'replaceOne', 'replaceAll',
  'addBookmark', 'deleteBookmark', 'renameBookmark',
  'addBookmarkByPath', 'deleteBookmarkByPath', 'renameBookmarkByPath', // [hwpx-cowork] 2026-12-03 표 칸·글상자 자리 책갈피
  'insertEquationByPath', 'setEquationPropertiesByPath', // [hwpx-cowork] 2026-12-03 표 칸·글상자 자리 수식
  // lineseg 재계산 (#177 — 저장 lineseg 를 실제로 변경)
  'reflowLinesegs',
  // [hwpx-cowork] 2026-12-21 분류 보충(가드 점검) — 조판 부호 틈(codeGap) 자리의 넣기·나누기·지우기·붙여넣기(한/글 2022 캐럿 축 — 모두 command.ts 의 Command 또는 executeOperation snapshot 안)
  'splitParagraphAtCodeGap', 'insertTextAtCodeGap', 'deleteRangeAtCodeGaps', 'deleteRangeAtCodeGapsByPath', 'deleteRangeAcrossAtCodeGaps', 'pasteInternalAtCodeGap',
  'tryDeleteWholeBodySelection', // [hwpx-cowork] 본문 전체 선택 지우기의 빠른 길(DeleteSelectionCommand 안)
  'deleteCellTableControlByPath', // [hwpx-cowork] 칸·글상자 안 표 지우기(조판 부호 지우기 — executeOperation snapshot 안)
  'insertPictureAtCaret', 'pasteClipboardWithPage', // [hwpx-cowork] 브리지 도우미 — 캐럿 자리 그림 넣기 · 용지 포함 붙여넣기(둘 다 executeOperation snapshot 안)
];

/**
 * 변이형 동사로 시작하지만 문서 IR 을 바꾸지 않는 메서드 — 드리프트 검사의
 * 명시 분류. (세션/렌더 상태, 캐럿 탐색, 수명주기)
 */
export const EXCLUDED_NON_DOCUMENT: readonly string[] = [
  'createNewDocument', // 수명주기 — 히스토리는 deactivate 에서 별도 초기화
  'clearLayerResourceCache', // 렌더 캐시
  'setShowParagraphMarks', 'setShowControlCodes', 'setShowTransparentBorders', // 표시 토글
  'setClipEnabled', // 렌더 클립 옵션
  'setFontEnvironment', // 문서 IR·저장 줄·편집 히스토리를 바꾸지 않는 렌더 글꼴 환경
  'setActiveField', 'clearActiveField', // 편집 세션 상태 (직렬화 비대상)
  'moveVertical', 'moveVerticalByPath', // 캐럿 세로 탐색 (조회)
  'ensureParagraphStableIds', // 런타임 추적 id 부여
  // [#5769] 삭제 조각(fragment) API — capture·discard 는 IR 비변경(캡처·저장소 정리).
  // restoreDeleteFragment 는 IR 을 되살리는 변이지만 배선이 CommandHistory.undo 와
  // 수정 모드 IME 조합 취소(기록할 편집이 없는 원상 복귀, #7489) 두 경로로 고정돼 있어
  // (SnapshotCommand.undo 의 restoreSnapshot 과 같은 취급) executeOperation 라우팅 강제
  // 대상에서 제외한다. 그 밖의 히스토리 밖 직접 호출 금지.
  'captureDeleteRange', 'restoreDeleteFragment', 'discardDeleteFragment',
  // [#5769 Stage 4] 구역 raw 저널 API — capture·discard 는 IR 비변경.
  // restoreSectionRaw 는 passthrough 를 되살리지만 SetSectionPropsCommand.undo 단일
  // 경로로 고정돼 있어(restoreDeleteFragment 와 같은 취급) 제외한다. 히스토리 밖 직접 호출 금지.
  'captureSectionRaw', 'restoreSectionRaw', 'discardSectionRaw',
  'discardBorderPaintUndo', // journal lifetime only; no document mutation
  // [#7002] 스냅샷 API — 위 두 저널의 선례이면서 정작 분류가 빠져 있었다
  // (이 파일의 restoreDeleteFragment 주석이 SnapshotCommand.undo 의 restoreSnapshot 을
  // 근거로 인용한다). save·discard 는 저장소 적재·해제라 IR 비변경이고,
  // restoreSnapshot 은 CommandHistory.undo 단일 경로로 고정돼 같은 취급이다.
  'saveSnapshot', 'restoreSnapshot', 'discardSnapshot',
  // [#7002] 그림 변환 저널 API — capture·discard 는 IR 비변경.
  // swapPictureTransform 은 IR 을 바꾸지만 두 경로 다 히스토리 항목을 만들지 않는다:
  // PictureTransformResizeCommand.execute/undo(Command 안) 와
  // PictureResizeJournal.cancel(드래그 취소·실패의 원상 복귀 — 되돌릴 편집이 없다).
  // 위 두 저널과 달리 '단일 경로 고정' 이 아니므로 근거를 따로 적는다.
  'capturePictureTransform', 'swapPictureTransform', 'discardPictureTransform',
  // [#7002] 지연 쪽나눔 진행 API — 조판은 파생 상태다. 문서 IR 을 바꾸지 않는다.
  'beginDeferredPagination', 'stepDeferredPagination',
  'flushDeferredPagination', 'cancelDeferredPagination',
  // [hwpx-cowork] 2026-11-20 뒤쪽 미루기 — 같은 파생 조판 상태의 켜기·잇기·마무리다.
  'setTypesetTailDeferral', 'stepTypesetTail', 'flushTypesetTail',
  // [#7002 · #4180] 저장 직전 캐럿 스탬프. doc_properties.caret_* 와 DocInfo raw_stream 을
  // surgical update 하므로 **저장 바이트를 바꾼다**. 그럼에도 제외인 이유는 편집이 아니라
  // 저장 흐름(onBeforeExport)의 일부이기 때문이다 — 되돌릴 사용자 편집이 없다.
  'setCaretPosition',
  // [#7002] 내부 클립보드 적재 — 문서는 읽기만 하고 복사본을 코어 버퍼에 담는다.
  'copySelection', 'copySelectionInCell', 'copySelectionInCellByPath',
  'copySelectionInHeaderFooter', 'copyControl', 'copyControls', 'copyCellBlock', 'copyTableCellsTransposed',
  'copySelectionAcross', // [hwpx-cowork] 구역을 넘는 복사 — 문서는 읽기만(구역 정의를 클립보드 사본에 싣는다)
  // [#7002] 조회 — 본문은 읽기뿐인데 `*_mut` 접근자를 거치느라 `&mut self` 가 됐다.
  'getCellCharPropertiesAtByPath', 'getCharShapeRunsInCellByPath',
  // [hwpx-cowork] 2026-12-16 스타일 조회 — 이미 낸 스타일 범위 서식(이력은 그 명령이 가짐)을 그 문단에 먼저 펼치느라 `&mut self`.
  'getStyleAt',
  // [hwpx-cowork] 2026-12-21 분류 보충(가드 점검) — 아래는 `&mut self` 내보내기지만 사용자 편집이 아니다.
  // ① 조회·그리기·적중 — 본문은 읽기뿐. `&mut` 는 이미 이력에 기록된 범위 서식 명령을 그 쪽·문단에 먼저 펼치거나
  //    (prepare_format_page·resolve_body_format_at — getStyleAt 과 같은 취급) 칸 줄 배치를 미리 재느라(prepare_cell_geometry_*).
  'getCharPropertiesAt', 'getParaPropertiesAt', 'getCharShapeRuns', 'hitTest',
  'getCursorRectInCell', 'getCursorRectByPath', 'getCursorRectByPathNear', 'getLineInfoInCell',
  'getPageControlLayout', 'getPageLayerTree',
  'renderPageSvg', 'renderPageSvgWithProfile', 'renderPageToCanvas', 'renderPageToCanvasFiltered',
  // ② 저장(내보내기) — 문서는 읽기만. `&mut` 는 저장 전에 미뤄 둔 뒤쪽 조판을 마무리하느라(finish_interactive_layout_for_export — 파생 상태).
  'beginHwpxSave', 'exportHwpx', 'exportHwpxWithReport', 'exportHwpxWithPassword', 'exportHwpxWithPasswordAndReport',
  'exportHwp', 'exportHwpWithReport', 'exportHwpWithPassword', 'exportHwpWithPasswordAndReport', 'exportHwpVerify', 'exportHml',
  // ③ 내부 클립보드·서식 복사 적재 — 위 copySelection 과 같은 취급(문서는 읽기만, 미완 범위 서식을 먼저 펼침).
  'copyCodeGap', 'copySelectionAtCodeGaps', 'copySelectionAcrossAtCodeGaps', 'copySelectionInCellAtCodeGaps',
  'exportSelectionHtml', 'exportFormatBrush', 'getFormatBrushInfo',
  // ④ 되돌리기 저장소 적재 — saveSnapshot 과 같은 취급(문서 사본·표 조각을 저장소에 담을 뿐 IR 비변경).
  'saveRedoSnapshot', 'savePageBreakUndo', 'saveInsertRowUndo', 'saveTableRowUndo', 'saveTableColumnUndo',
  'saveTableCellsUndo', 'saveTableAttrsUndo', 'saveTableWidthUndo',
  'capturePageHide', // 감추기 저널 capture — 위 capture* 와 같은 취급(문단 사본만, 미완 서식을 먼저 펼침). 짝 swapPageHide 는 MUTATING
  // ⑤ 이력 단일 경로 — restoreSnapshot·restoreDeleteFragment 와 같은 취급: 표 기준점 되살리기는 command.ts 의
  //    표 기준점 옮기기 Command 의 execute(redo)·undo 에서만 부른다. 그 밖의 히스토리 밖 직접 호출 금지.
  'restoreTableAnchor',
];
