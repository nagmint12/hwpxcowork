//! 책갈피 조회/조작 기능

use crate::document_core::layout_coordinator::LayoutChange;
use crate::document_core::helpers::find_control_text_positions;
use crate::document_core::DocumentCore;
use crate::error::HwpError;
use crate::model::control::{Bookmark, Control};
use crate::model::paragraph::Paragraph;

/// 책갈피 정보
#[derive(Debug, Clone)]
struct BookmarkInfo {
    name: String,
    sec: usize,
    para: usize,
    ctrl_idx: usize,
    /// 텍스트 내 위치 (정렬용)
    char_pos: usize,
    /// [hwpx-cowork] 2026-12-03 표 칸·글상자 안 책갈피면 그 문단까지의 경로(본문 부모 문단 `para` 기준,
    /// (컨트롤, 칸/글상자, 문단)). 각주·미주·머리말·숨은 설명 안이면 None(경로판 편집 없음).
    path: Option<Vec<(usize, usize, usize)>>,
    /// [hwpx-cowork] 2026-12-03 본문 문단이 아닌 곳(칸·글상자·머리말·각주…)의 책갈피. 이때 `ctrl_idx` 는 그 안쪽 문단의 번호다.
    nested: bool,
    /// [hwpx-cowork] 2026-12-03 안쪽 문단에서의 글자 위치(nested 일 때 캐럿을 옮길 자리).
    inner_char_pos: usize,
}

/// [hwpx-cowork] 2026-12-03 책갈피를 모으는 문단 목록의 자리 — 본문 / 경로로 닿는 칸·글상자 / 경로 없음(각주 등).
#[derive(Clone)]
enum BookmarkListLoc {
    Body,
    Path(Vec<(usize, usize, usize)>),
    Pathless,
}

impl DocumentCore {
    /// 문서 내 모든 책갈피 목록을 JSON으로 반환
    pub fn get_bookmarks_native(&self) -> Result<String, HwpError> {
        let bookmarks = self.collect_bookmarks();
        let items: Vec<String> = bookmarks
            .iter()
            .map(|b| {
                // [hwpx-cowork] 2026-12-03 칸·글상자 안 책갈피는 경로·안쪽 글자 위치를 덧붙인다
                // (편집기가 그 자리로 옮기고, 지우기·이름 바꾸기를 경로판으로 부른다 — 본문 번호로 부르면 엉뚱한 컨트롤을 고친다).
                let mut extra = String::new();
                if b.nested {
                    extra.push_str(&format!(",\"nested\":true,\"innerCharPos\":{}", b.inner_char_pos));
                    if let Some(path) = &b.path {
                        let items: Vec<String> = path
                            .iter()
                            .map(|(c, cell, p)| format!("[{},{},{}]", c, cell, p))
                            .collect();
                        extra.push_str(&format!(",\"path\":[{}]", items.join(",")));
                    }
                }
                format!(
                    "{{\"name\":{},\"sec\":{},\"para\":{},\"ctrlIdx\":{},\"charPos\":{}{}}}",
                    json_escape(&b.name),
                    b.sec,
                    b.para,
                    b.ctrl_idx,
                    b.char_pos,
                    extra
                )
            })
            .collect();
        Ok(format!("[{}]", items.join(",")))
    }

    /// 책갈피 추가
    ///
    /// 지정 위치에 Bookmark 컨트롤을 삽입한다.
    /// 중복 이름은 거부한다.
    pub fn add_bookmark_native(
        &mut self,
        sec: usize,
        para: usize,
        char_offset: usize,
        name: &str,
    ) -> Result<String, HwpError> {
        if let Some(refused) = self.new_bookmark_name_refusal(name) {
            return Ok(refused);
        }

        let section = self
            .document
            .sections
            .get_mut(sec)
            .ok_or_else(|| HwpError::RenderError("구역 범위 초과".into()))?;
        let paragraph = section
            .paragraphs
            .get_mut(para)
            .ok_or_else(|| HwpError::RenderError("문단 범위 초과".into()))?;

        let insert_idx = insert_bookmark_control(paragraph, char_offset, name);
        if let Some(active) = self.active_field.as_mut() {
            if active.section_idx == sec
                && active.para_idx == para
                && active.cell_path.is_none()
                && active.control_idx >= insert_idx
            {
                active.control_idx += 1;
            }
        }

        // 원본 스트림 무효화 — serialize_section 은 raw_stream 이 있으면 IR 을 무시하고
        // 원본 바이트를 그대로 반환하므로(serializer/body_text.rs), 비우지 않으면 방금
        // 삽입한 책갈피 컨트롤이 저장 시 통째로 사라진다. recompose_section 은 화면(구성)만
        // 갱신할 뿐 raw_stream 을 건드리지 않는다. 누름틀·양식 쪽과 동일한 불변식이다.
        if let Some(s) = self.document.sections.get_mut(sec) {
            s.raw_stream = None;
        }
        self.recompose_changed(sec, LayoutChange::Paragraph(para));

        Ok(r#"{"ok":true}"#.to_string())
    }

    /// 책갈피 삭제
    pub fn delete_bookmark_native(
        &mut self,
        sec: usize,
        para: usize,
        ctrl_idx: usize,
    ) -> Result<String, HwpError> {
        let section = self
            .document
            .sections
            .get_mut(sec)
            .ok_or_else(|| HwpError::RenderError("구역 범위 초과".into()))?;
        let paragraph = section
            .paragraphs
            .get_mut(para)
            .ok_or_else(|| HwpError::RenderError("문단 범위 초과".into()))?;

        if ctrl_idx >= paragraph.controls.len() {
            return Ok(r#"{"ok":false,"error":"컨트롤 인덱스 범위 초과"}"#.to_string());
        }

        // Bookmark인지 확인
        if !matches!(&paragraph.controls[ctrl_idx], Control::Bookmark(_)) {
            return Ok(r#"{"ok":false,"error":"해당 컨트롤이 책갈피가 아닙니다."}"#.to_string());
        }

        if self.active_field.as_ref().is_some_and(|active| {
            active.section_idx == sec
                && active
                    .cell_path
                    .as_ref()
                    .is_some_and(|path| path.first().is_some_and(|&(table, _, _)| table > ctrl_idx))
        }) {
            // 현재 셀 활성 주소에는 본문 부모 문단 번호가 없어 호스트를 판별할 수 없다.
            return Err(HwpError::InvalidField(
                "셀 누름틀 편집을 끝낸 뒤 책갈피를 삭제하세요.".into(),
            ));
        }
        // [hwpx-cowork] 2026-12-03 원시 슬롯은 저장기와 같은 셈(`inline_control::remove_slot` — 필드 시작·끝,
        // 자동 번호, 덧말 슬롯까지 센다)으로 뗀다. 종전 셈은 앞에 하이퍼링크·누름틀·날짜 코드가 있으면
        // '원시 슬롯 위치를 확인할 수 없습니다'로 지우지 못했다(감사 edit-view-insert D2②).
        let paragraph = &mut self.document.sections[sec].paragraphs[para];
        crate::document_core::inline_control::remove_slot(paragraph, ctrl_idx)?;
        if let Some(active) = self.active_field.as_mut() {
            if active.section_idx == sec
                && active.para_idx == para
                && active.cell_path.is_none()
                && active.control_idx > ctrl_idx
            {
                active.control_idx -= 1;
            }
        }

        // 원본 스트림 무효화 — 비우지 않으면 삭제한 책갈피가 저장 시 원본 바이트로 되살아난다.
        if let Some(s) = self.document.sections.get_mut(sec) {
            s.raw_stream = None;
        }
        self.recompose_changed(sec, LayoutChange::Paragraph(para));

        Ok(r#"{"ok":true}"#.to_string())
    }

    /// 책갈피 이름 변경
    pub fn rename_bookmark_native(
        &mut self,
        sec: usize,
        para: usize,
        ctrl_idx: usize,
        new_name: &str,
    ) -> Result<String, HwpError> {
        if new_name.trim().is_empty() {
            return Ok(r#"{"ok":false,"error":"책갈피 이름을 입력하세요."}"#.to_string());
        }

        // 중복 검사 (자기 자신 제외)
        let existing = self.collect_bookmarks();
        if existing.iter().any(|b| {
            b.name == new_name && !(b.sec == sec && b.para == para && b.ctrl_idx == ctrl_idx)
        }) {
            return Ok(
                r#"{"ok":false,"error":"같은 이름의 책갈피가 이미 등록되어 있습니다."}"#
                    .to_string(),
            );
        }

        let section = self
            .document
            .sections
            .get_mut(sec)
            .ok_or_else(|| HwpError::RenderError("구역 범위 초과".into()))?;
        let paragraph = section
            .paragraphs
            .get_mut(para)
            .ok_or_else(|| HwpError::RenderError("문단 범위 초과".into()))?;

        if ctrl_idx >= paragraph.controls.len() {
            return Ok(r#"{"ok":false,"error":"컨트롤 인덱스 범위 초과"}"#.to_string());
        }

        if let Control::Bookmark(ref mut bm) = paragraph.controls[ctrl_idx] {
            bm.name = new_name.to_string();
            // CTRL_DATA도 갱신
            if ctrl_idx < paragraph.ctrl_data_records.len() {
                paragraph.ctrl_data_records[ctrl_idx] = Some(build_bookmark_ctrl_data(new_name));
            }
            // 원본 스트림 무효화 — 비우지 않으면 이름 변경이 저장 시 옛 이름으로 되돌아간다.
            // add/delete 와 달리 이 함수는 recompose_section 도 호출하지 않았다 — 무효화와
            // 함께 추가한다(다른 뮤테이터와 동일하게 편집 후 구성/커서를 갱신).
            if let Some(s) = self.document.sections.get_mut(sec) {
                s.raw_stream = None;
            }
            self.recompose_changed(sec, LayoutChange::Paragraph(para));
            Ok(r#"{"ok":true}"#.to_string())
        } else {
            Ok(r#"{"ok":false,"error":"해당 컨트롤이 책갈피가 아닙니다."}"#.to_string())
        }
    }

    /// [hwpx-cowork] 2026-12-03 새 책갈피 이름을 받을 수 없으면 거절 JSON 을 돌려준다(본문·경로판 공용).
    fn new_bookmark_name_refusal(&self, name: &str) -> Option<String> {
        if name.trim().is_empty() {
            return Some(r#"{"ok":false,"error":"책갈피 이름을 입력하세요."}"#.to_string());
        }
        if self.collect_bookmarks().iter().any(|b| b.name == name) {
            return Some(
                r#"{"ok":false,"error":"같은 이름의 책갈피가 이미 등록되어 있습니다."}"#
                    .to_string(),
            );
        }
        None
    }

    /// [hwpx-cowork] 2026-12-03 경로판 편집 뒤 마무리(칸·글상자 문단 다시 조판·쪽 다시 나눔) — 누름틀 경로판과 같은 차례.
    fn finish_bookmark_path_edit(
        &mut self,
        sec: usize,
        parent_para: usize,
        path: &[(usize, usize, usize)],
        reflow: bool,
    ) {
        if reflow {
            let inner = path.last().map(|entry| entry.2).unwrap_or(0);
            self.reflow_cell_paragraph_by_path(sec, parent_para, path, inner);
            self.recalculate_cell_paragraph_vpos_by_path(sec, parent_para, path, inner, None);
        }
        self.mark_cell_control_dirty(sec, parent_para, path[0].0);
        if let Some(section) = self.document.sections.get_mut(sec) {
            section.raw_stream = None;
        }
        self.mark_section_dirty_from(sec, parent_para);
        self.paginate_if_needed();
        self.invalidate_page_tree_cache();
    }

    /// [hwpx-cowork] 2026-12-03 표 칸·글상자(중첩 포함) 캐럿 자리에 책갈피를 넣는다.
    /// 한/글 2022 는 표 칸·글상자 안에도 책갈피를 넣는다. 종전 편집기는 본문 API 만 불러
    /// 칸 캐럿에서 [넣기]를 누르면 같은 번호의 본문 문단에 들어갔다(감사 edit-view-insert D2①).
    pub fn add_bookmark_by_path_native(
        &mut self,
        sec: usize,
        parent_para: usize,
        path: &[(usize, usize, usize)],
        char_offset: usize,
        name: &str,
    ) -> Result<String, HwpError> {
        if path.is_empty() {
            return Err(HwpError::RenderError("경로가 비어있습니다".into()));
        }
        if let Some(refused) = self.new_bookmark_name_refusal(name) {
            return Ok(refused);
        }
        let insert_idx = {
            let paragraph = self.get_cell_paragraph_mut_by_path(sec, parent_para, path)?;
            insert_bookmark_control(paragraph, char_offset, name)
        };
        if let Some(active) = self.active_field.as_mut() {
            if active.section_idx == sec
                && active.para_idx == parent_para
                && active.cell_path.as_deref() == Some(path)
                && active.control_idx >= insert_idx
            {
                active.control_idx += 1;
            }
        }
        self.finish_bookmark_path_edit(sec, parent_para, path, true);
        Ok(r#"{"ok":true}"#.to_string())
    }

    /// [hwpx-cowork] 2026-12-03 표 칸·글상자 안 책갈피 지우기(목록의 `path`·`ctrlIdx`).
    pub fn delete_bookmark_by_path_native(
        &mut self,
        sec: usize,
        parent_para: usize,
        path: &[(usize, usize, usize)],
        ctrl_idx: usize,
    ) -> Result<String, HwpError> {
        if path.is_empty() {
            return Err(HwpError::RenderError("경로가 비어있습니다".into()));
        }
        // 활성 누름틀이 이 문단 안쪽(더 깊은 경로)에 있으면 주소를 고칠 수 없으니 막는다.
        if self.active_field.as_ref().is_some_and(|active| {
            active.section_idx == sec
                && active.para_idx == parent_para
                && active.cell_path.as_ref().is_some_and(|ap| {
                    ap.len() > path.len() && ap[..path.len()] == *path && ap[path.len()].0 > ctrl_idx
                })
        }) {
            return Err(HwpError::InvalidField(
                "셀 누름틀 편집을 끝낸 뒤 책갈피를 삭제하세요.".into(),
            ));
        }
        {
            let paragraph = self.get_cell_paragraph_mut_by_path(sec, parent_para, path)?;
            if ctrl_idx >= paragraph.controls.len() {
                return Ok(r#"{"ok":false,"error":"컨트롤 인덱스 범위 초과"}"#.to_string());
            }
            if !matches!(&paragraph.controls[ctrl_idx], Control::Bookmark(_)) {
                return Ok(r#"{"ok":false,"error":"해당 컨트롤이 책갈피가 아닙니다."}"#.to_string());
            }
            crate::document_core::inline_control::remove_slot(paragraph, ctrl_idx)?;
        }
        if let Some(active) = self.active_field.as_mut() {
            if active.section_idx == sec
                && active.para_idx == parent_para
                && active.cell_path.as_deref() == Some(path)
                && active.control_idx > ctrl_idx
            {
                active.control_idx -= 1;
            }
        }
        self.finish_bookmark_path_edit(sec, parent_para, path, true);
        Ok(r#"{"ok":true}"#.to_string())
    }

    /// [hwpx-cowork] 2026-12-03 표 칸·글상자 안 책갈피 이름 바꾸기.
    pub fn rename_bookmark_by_path_native(
        &mut self,
        sec: usize,
        parent_para: usize,
        path: &[(usize, usize, usize)],
        ctrl_idx: usize,
        new_name: &str,
    ) -> Result<String, HwpError> {
        if path.is_empty() {
            return Err(HwpError::RenderError("경로가 비어있습니다".into()));
        }
        if new_name.trim().is_empty() {
            return Ok(r#"{"ok":false,"error":"책갈피 이름을 입력하세요."}"#.to_string());
        }
        let same = |b: &BookmarkInfo| {
            b.sec == sec
                && b.para == parent_para
                && b.ctrl_idx == ctrl_idx
                && b.path.as_deref() == Some(path)
        };
        if self
            .collect_bookmarks()
            .iter()
            .any(|b| b.name == new_name && !same(b))
        {
            return Ok(
                r#"{"ok":false,"error":"같은 이름의 책갈피가 이미 등록되어 있습니다."}"#
                    .to_string(),
            );
        }
        {
            let paragraph = self.get_cell_paragraph_mut_by_path(sec, parent_para, path)?;
            let Some(Control::Bookmark(bm)) = paragraph.controls.get_mut(ctrl_idx) else {
                return Ok(r#"{"ok":false,"error":"해당 컨트롤이 책갈피가 아닙니다."}"#.to_string());
            };
            bm.name = new_name.to_string();
            if ctrl_idx < paragraph.ctrl_data_records.len() {
                paragraph.ctrl_data_records[ctrl_idx] = Some(build_bookmark_ctrl_data(new_name));
            }
        }
        self.finish_bookmark_path_edit(sec, parent_para, path, false);
        Ok(r#"{"ok":true}"#.to_string())
    }

    /// 하이퍼링크 대상 검사: 점 책갈피 컨트롤과 블록 책갈피 필드(`%bmk`) 이름을 모두 본다.
    pub(crate) fn has_bookmark_named(&self, name: &str) -> bool {
        self.collect_bookmarks().iter().any(|b| b.name == name)
            || self.collect_all_fields().iter().any(|f| {
                f.field.field_type == crate::model::control::FieldType::Bookmark
                    && f.field.ctrl_data_name.as_deref() == Some(name)
            })
    }

    /// 내부: 모든 책갈피 수집 (중첩 구조 포함)
    /// [hwpx-cowork] 2026-12-15 문서 안 책갈피 이름들(책갈피 부호 + 블록 책갈피 필드) — 붙여넣기가 같은 이름 책갈피를 빼는 데 쓴다
    /// (clipboard.rs `drop_pasted_bookmarks`). 한/글 2022 실측(save-cmp `out/h-sel2.json` codes_hangul_fields p10 cut): 같은 이름 'bm1' 의
    /// 책갈피 필드가 있는 문서에서는 잘라 붙인 책갈피 부호도 붙지 않는다(codes_hangul_all p10 — 필드 없음 — 은 붙는다).
    pub(crate) fn bookmark_names(&self) -> std::collections::HashSet<String> {
        let mut names: std::collections::HashSet<String> =
            self.collect_bookmarks().into_iter().map(|b| b.name).collect();
        for section in &self.document.sections {
            collect_field_bookmark_names(&section.paragraphs, &mut names);
        }
        names
    }

    fn collect_bookmarks(&self) -> Vec<BookmarkInfo> {
        let mut result = vec![];
        for (sec_idx, section) in self.document.sections.iter().enumerate() {
            collect_bookmarks_from_paragraphs(
                &section.paragraphs,
                sec_idx,
                None,
                &BookmarkListLoc::Body,
                &mut result,
            );
        }
        result
    }
}

/// 문단 목록에서 책갈피를 재귀적으로 수집 (표 셀, 글상자 등 중첩 구조 포함)
///
/// `host_para`: 중첩 구조의 경우 소속 최상위 문단 인덱스. None이면 최상위 레벨.
/// `loc`: [hwpx-cowork] 2026-12-03 이 목록에 닿는 경로(마지막 항목의 문단 자리는 목록 안 번호로 채운다).
fn collect_bookmarks_from_paragraphs(
    paragraphs: &[crate::model::paragraph::Paragraph],
    sec: usize,
    host_para: Option<usize>,
    loc: &BookmarkListLoc,
    result: &mut Vec<BookmarkInfo>,
) {
    for (para_idx, para) in paragraphs.iter().enumerate() {
        // 최상위 레벨이면 para_idx 사용, 중첩이면 호스트 문단 인덱스 유지
        let effective_para = host_para.unwrap_or(para_idx);
        // 이 문단까지의 경로(본문이면 빈 경로)
        let own_path: Option<Vec<(usize, usize, usize)>> = match loc {
            BookmarkListLoc::Body => Some(Vec::new()),
            BookmarkListLoc::Path(prefix) => {
                let mut path = prefix.clone();
                if let Some(last) = path.last_mut() {
                    last.2 = para_idx;
                }
                Some(path)
            }
            BookmarkListLoc::Pathless => None,
        };
        let child = |ctrl_idx: usize, slot: usize| match &own_path {
            Some(path) => {
                let mut next = path.clone();
                next.push((ctrl_idx, slot, 0));
                BookmarkListLoc::Path(next)
            }
            None => BookmarkListLoc::Pathless,
        };
        let positions = find_control_text_positions(para);
        for (ctrl_idx, ctrl) in para.controls.iter().enumerate() {
            match ctrl {
                Control::Bookmark(bm) => {
                    let inner = positions.get(ctrl_idx).copied().unwrap_or(0);
                    let nested = host_para.is_some();
                    result.push(BookmarkInfo {
                        name: bm.name.clone(),
                        sec,
                        para: effective_para,
                        ctrl_idx,
                        // 중첩 구조 내 책갈피: 호스트 문단 시작점으로 이동(종전 그대로)
                        char_pos: if nested { 0 } else { inner },
                        path: own_path.clone().filter(|p| !p.is_empty()),
                        nested,
                        inner_char_pos: inner,
                    });
                }
                Control::Table(t) => {
                    for (cell_idx, cell) in t.cells.iter().enumerate() {
                        collect_bookmarks_from_paragraphs(
                            &cell.paragraphs,
                            sec,
                            Some(effective_para),
                            &child(ctrl_idx, cell_idx),
                            result,
                        );
                    }
                }
                // [hwpx-cowork] 2026-12-03 글상자 안 책갈피도 모은다(종전에는 빠져 목록·하이퍼링크 대상 검사에 없었다).
                Control::Shape(shape) => {
                    let mut tb = 0;
                    while let Some(text_box) =
                        crate::document_core::helpers::get_textbox_at(shape, tb)
                    {
                        collect_bookmarks_from_paragraphs(
                            &text_box.paragraphs,
                            sec,
                            Some(effective_para),
                            &child(ctrl_idx, tb),
                            result,
                        );
                        tb += 1;
                    }
                }
                // [hwpx-cowork] 2026-12-03 그림 캡션 안 책갈피(편집기의 캡션 캐럿 경로 = (그림, 0, 문단))
                Control::Picture(pic) => {
                    if let Some(caption) = pic.caption.as_ref() {
                        collect_bookmarks_from_paragraphs(
                            &caption.paragraphs,
                            sec,
                            Some(effective_para),
                            &child(ctrl_idx, 0),
                            result,
                        );
                    }
                }
                Control::Header(h) => {
                    collect_bookmarks_from_paragraphs(
                        &h.paragraphs,
                        sec,
                        Some(effective_para),
                        &BookmarkListLoc::Pathless,
                        result,
                    );
                }
                Control::Footer(f) => {
                    collect_bookmarks_from_paragraphs(
                        &f.paragraphs,
                        sec,
                        Some(effective_para),
                        &BookmarkListLoc::Pathless,
                        result,
                    );
                }
                Control::Footnote(n) => {
                    collect_bookmarks_from_paragraphs(
                        &n.paragraphs,
                        sec,
                        Some(effective_para),
                        &BookmarkListLoc::Pathless,
                        result,
                    );
                }
                Control::Endnote(n) => {
                    collect_bookmarks_from_paragraphs(
                        &n.paragraphs,
                        sec,
                        Some(effective_para),
                        &BookmarkListLoc::Pathless,
                        result,
                    );
                }
                Control::HiddenComment(hc) => {
                    collect_bookmarks_from_paragraphs(
                        &hc.paragraphs,
                        sec,
                        Some(effective_para),
                        &BookmarkListLoc::Pathless,
                        result,
                    );
                }
                _ => {}
            }
        }
    }
}

/// [hwpx-cowork] 2026-12-15 블록 책갈피 필드(필드 종류 BOOKMARK)의 이름을 모은다 — 책갈피 부호 목록(`collect_bookmarks_from_paragraphs`)과
/// 같은 그릇(표 칸·글상자·그림 캡션·머리말·꼬리말·각주·미주·숨은 설명)을 따라간다.
fn collect_field_bookmark_names(paragraphs: &[Paragraph], names: &mut std::collections::HashSet<String>) {
    use crate::model::control::FieldType;
    for para in paragraphs {
        for ctrl in &para.controls {
            match ctrl {
                Control::Field(f) if f.field_type == FieldType::Bookmark => {
                    if let Some(name) = f.ctrl_data_name.as_ref().filter(|n| !n.is_empty()) {
                        names.insert(name.clone());
                    }
                }
                Control::Table(t) => {
                    for cell in &t.cells {
                        collect_field_bookmark_names(&cell.paragraphs, names);
                    }
                }
                Control::Shape(shape) => {
                    let mut tb = 0;
                    while let Some(text_box) = crate::document_core::helpers::get_textbox_at(shape, tb) {
                        collect_field_bookmark_names(&text_box.paragraphs, names);
                        tb += 1;
                    }
                }
                Control::Picture(pic) => {
                    if let Some(caption) = pic.caption.as_ref() {
                        collect_field_bookmark_names(&caption.paragraphs, names);
                    }
                }
                Control::Header(h) => collect_field_bookmark_names(&h.paragraphs, names),
                Control::Footer(f) => collect_field_bookmark_names(&f.paragraphs, names),
                Control::Footnote(n) => collect_field_bookmark_names(&n.paragraphs, names),
                Control::Endnote(n) => collect_field_bookmark_names(&n.paragraphs, names),
                Control::HiddenComment(hc) => collect_field_bookmark_names(&hc.paragraphs, names),
                _ => {}
            }
        }
    }
}

/// [hwpx-cowork] 2026-12-03 문단에 책갈피 컨트롤을 넣고 그 컨트롤 번호를 돌려준다(본문·경로판 공용).
/// 책갈피도 스트림에서 8유닛을 차지한다. 글자별 배열에 항목을 끼우지 않고 뒤 글자와
/// 같은 축의 참조를 함께 민다. 삭제와 같은 이유로 저장 줄 경계는 새 조판 결과를 쓴다.
fn insert_bookmark_control(paragraph: &mut Paragraph, char_offset: usize, name: &str) -> usize {
    let insert_idx = find_control_insert_index(paragraph, char_offset);
    paragraph.controls.insert(
        insert_idx,
        Control::Bookmark(Bookmark {
            name: name.to_string(),
        }),
    );
    // CTRL_DATA 레코드 생성 (ParameterSet: 책갈피 이름)
    let ctrl_data = build_bookmark_ctrl_data(name);
    if paragraph.ctrl_data_records.len() >= insert_idx {
        paragraph
            .ctrl_data_records
            .insert(insert_idx, Some(ctrl_data));
    }
    paragraph.shift_for_inline_control_insert(insert_idx, char_offset);
    paragraph.char_count += 8;
    paragraph.stored_text_partition_dirty = true;
    insert_idx
}

/// 문단 내 char_offset에 해당하는 컨트롤 삽입 위치를 결정
fn find_control_insert_index(
    para: &crate::model::paragraph::Paragraph,
    char_offset: usize,
) -> usize {
    let positions = find_control_text_positions(para);
    // char_offset보다 큰 위치를 가진 첫 번째 컨트롤의 인덱스
    for (i, &pos) in positions.iter().enumerate() {
        if pos > char_offset {
            return i;
        }
    }
    para.controls.len()
}

/// 책갈피 CTRL_DATA 바이너리 생성 (ParameterSet 형식)
///
/// 구조: ps_id(2) + count(2) + dummy(2) + item_id(2) + item_type(2) + name_len(2) + name(UTF-16LE)
fn build_bookmark_ctrl_data(name: &str) -> Vec<u8> {
    let utf16: Vec<u16> = name.encode_utf16().collect();
    let mut data = Vec::with_capacity(12 + utf16.len() * 2);
    data.extend_from_slice(&0x021Bu16.to_le_bytes()); // ps_id
    data.extend_from_slice(&1i16.to_le_bytes()); // count = 1
    data.extend_from_slice(&0u16.to_le_bytes()); // dummy
    data.extend_from_slice(&0x4000u16.to_le_bytes()); // item_id
    data.extend_from_slice(&1u16.to_le_bytes()); // item_type = String
    data.extend_from_slice(&(utf16.len() as u16).to_le_bytes()); // name_len
    for &ch in &utf16 {
        data.extend_from_slice(&ch.to_le_bytes());
    }
    data
}

/// JSON 문자열 이스케이프
fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    //! 책갈피 추가/삭제/이름변경의 raw_stream 무효화 회귀 테스트.
    //!
    //! serialize_section(serializer/body_text.rs)은 raw_stream 이 Some 이면 IR 을 무시하고
    //! 원본 바이트를 그대로 반환한다. HWP5 파서는 모든 섹션에 raw_stream 을 채우므로
    //! (parser/mod.rs), 세 뮤테이터가 raw_stream 을 비우지 않으면 — 책갈피 추가·삭제·
    //! 이름변경만 하고 저장하는 워크플로에서 — 편집이 저장 시 통째로 유실된다.
    //! recompose_section 은 화면만 갱신할 뿐 raw_stream 을 건드리지 않는다.
    //! 누름틀 set_field_value_*(field_query.rs)·양식 set_form_value_*(form_query.rs)는
    //! 같은 불변식을 이미 지킨다.

    use crate::document_core::DocumentCore;
    use crate::model::control::{Bookmark, Control};
    use crate::model::document::{Document, Section};
    use crate::model::paragraph::Paragraph;
    use crate::serializer::body_text::serialize_section;

    const SENTINEL: u8 = 0xAB;

    fn core_from(doc: Document) -> DocumentCore {
        let mut core = DocumentCore::new_empty();
        core.document = doc;
        core.composed = vec![Vec::new()];
        core.dirty_sections = vec![true];
        core.dirty_paragraphs = vec![None];
        core
    }

    /// 파싱된 문서를 흉내낸다 — 섹션이 원본 스트림 바이트를 물고 있는 상태.
    fn doc_with_raw_stream(paragraphs: Vec<Paragraph>) -> Document {
        let mut doc = Document::default();
        doc.sections.push(Section {
            paragraphs,
            raw_stream: Some(vec![SENTINEL; 64]),
            ..Default::default()
        });
        doc
    }

    fn text_para(text: &str) -> Paragraph {
        let mut p = Paragraph {
            text: text.to_string(),
            char_offsets: (0..text.chars().count() as u32).collect(),
            char_count: text.chars().count() as u32,
            ..Default::default()
        };
        p.has_para_text = true;
        p
    }

    fn para_with_bookmark(name: &str) -> Paragraph {
        let mut p = Paragraph {
            // 책갈피 8유닛 + 문단 끝 1유닛
            char_count: 9,
            ..Default::default()
        };
        p.controls.push(Control::Bookmark(Bookmark {
            name: name.to_string(),
        }));
        p
    }

    #[test]
    fn add_bookmark_invalidates_raw_stream() {
        let mut core = core_from(doc_with_raw_stream(vec![text_para("안녕하세요")]));
        let r = core
            .add_bookmark_native(0, 0, 2, "중간지점")
            .expect("호출 성공");
        assert!(r.contains(r#""ok":true"#), "전제: 책갈피 추가 성공 ({r})");

        assert!(
            core.document.sections[0].raw_stream.is_none(),
            "raw_stream 이 남으면 추가한 책갈피가 저장 시 사라진다"
        );
        let out = serialize_section(&core.document.sections[0]);
        assert_ne!(
            out,
            vec![SENTINEL; 64],
            "직렬화가 원본 바이트를 반환하면 유실"
        );
    }

    #[test]
    fn delete_bookmark_invalidates_raw_stream() {
        let mut core = core_from(doc_with_raw_stream(vec![para_with_bookmark("삭제대상")]));
        let r = core.delete_bookmark_native(0, 0, 0).expect("호출 성공");
        assert!(r.contains(r#""ok":true"#), "전제: 책갈피 삭제 성공 ({r})");

        assert!(
            core.document.sections[0].raw_stream.is_none(),
            "raw_stream 이 남으면 삭제한 책갈피가 저장 시 되살아난다"
        );
    }

    #[test]
    fn rename_bookmark_invalidates_raw_stream() {
        let mut core = core_from(doc_with_raw_stream(vec![para_with_bookmark("옛이름")]));
        let r = core
            .rename_bookmark_native(0, 0, 0, "새이름")
            .expect("호출 성공");
        assert!(r.contains(r#""ok":true"#), "전제: 이름 변경 성공 ({r})");

        // 이름은 IR 에 반영됐고,
        match &core.document.sections[0].paragraphs[0].controls[0] {
            Control::Bookmark(b) => assert_eq!(b.name, "새이름"),
            _ => panic!("책갈피여야 함"),
        }
        // raw_stream 은 무효화돼야 한다 — 남으면 저장 시 옛 이름으로 되돌아간다.
        assert!(
            core.document.sections[0].raw_stream.is_none(),
            "raw_stream 이 남으면 이름 변경이 저장 시 옛 이름으로 되돌아간다"
        );
    }
}
