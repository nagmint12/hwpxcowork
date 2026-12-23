//! [hwpx-cowork] 조판 부호 — 캐럿 옆 부호 찾기·지우기, 새 번호로 시작 넣기/고치기.
//!
//! 한/글에서 자동 번호(표·그림 번호 등)·새 번호로 시작·쪽 번호 위치·감추기·책갈피 같은 조판 부호는 글자 흐름의 한 자리다.
//! 표·그림 같은 개체도 부호 하나다. Backspace·Delete 가 부호에 닿으면 한/글처럼 '[그림] 을 지울까요?' 로 묻고 지운다
//! (묻기는 편집기 몫 — 조판 부호 보기가 켜져 있으면 묻지 않는다).
//! rhwp 는 글자 지우기(`delete_text_at`)가 컨트롤을 건드리지 않아 부호를 지울 길이 없었다(자동 번호 자리표만 지워져
//! 번호가 한 칸 옮겨 갔다). 자리 계산·빼기는 [`Paragraph::code_slots`]·[`Paragraph::remove_code_control`].
//!
//! 대상 문단은 JSON 으로 받는다: `{"sec":구역,"para":본문 문단, "cellPath":[{controlIndex,cellIndex,cellParaIndex}…]}` —
//! cellPath 가 있으면 para 는 그 표·그림·글상자를 품은 본문 문단이고 경로 끝 문단이 대상이다(표 캡션은 cellIndex 65534).

use crate::document_core::layout_coordinator::LayoutChange;
use crate::document_core::helpers::{json_str, json_u32, json_usize};
use crate::document_core::DocumentCore;
use crate::error::HwpError;
use crate::model::control::{AutoNumberType, Control, NewNumber};
use crate::model::event::DocumentEvent;
use crate::model::paragraph::{CodeSlot, Paragraph};

/// 조판 부호 편집 대상 문단
pub(crate) struct CodeTarget {
    pub sec: usize,
    pub para: usize,
    pub path: Vec<(usize, usize, usize)>,
}

impl CodeTarget {
    pub(crate) fn from_json(json: &str) -> Result<Self, HwpError> {
        let sec = json_usize(json, "sec")?;
        let para = json_usize(json, "para")?;
        let path = match json_array(json, "cellPath") {
            Some(arr) => DocumentCore::parse_cell_path(&arr)?,
            None => Vec::new(),
        };
        Ok(Self { sec, para, path })
    }
}

/// `"key": [ … ]` 의 배열 글(대괄호 포함). 없으면 None
fn json_array(json: &str, key: &str) -> Option<String> {
    let pat = format!("\"{}\"", key);
    let at = json.find(&pat)? + pat.len();
    let rest = &json[at..];
    let colon = rest.find(':')?;
    let rest = rest[colon + 1..].trim_start();
    if !rest.starts_with('[') {
        return None;
    }
    let mut depth = 0i32;
    for (i, ch) in rest.char_indices() {
        match ch {
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(rest[..=i].to_string());
                }
            }
            _ => {}
        }
    }
    None
}

/// [hwpx-cowork] 자동 번호가 보이는 글(번호 형식 + 앞뒤 장식 문자) — 캡션 그리기·복사 글이 같은 값을 쓴다
pub(crate) fn auto_number_text(an: &crate::model::control::AutoNumber) -> String {
    use crate::renderer::{format_number, NumberFormat};
    let mut s = String::new();
    if an.prefix_char != '\0' {
        s.push(an.prefix_char);
    }
    s.push_str(&format_number(an.assigned_number, NumberFormat::from_hwp_format(an.format)));
    if an.suffix_char != '\0' {
        s.push(an.suffix_char);
    }
    s
}

/// [hwpx-cowork] 문단 글에서 자동 번호 자리표(공백 한 칸)를 보이는 번호로 바꾼 글 — 복사한 글(바깥에 붙일 글자)이 '[표 1]' 이 되게
/// (종전에는 자리표 그대로 '[표  ]')
pub(crate) fn text_with_auto_numbers(para: &Paragraph) -> String {
    let slots: Vec<(usize, String)> = para
        .code_slots()
        .into_iter()
        .filter(|s| s.placeholder)
        .filter_map(|s| match para.controls.get(s.control_idx) {
            Some(Control::AutoNumber(an)) => Some((s.char_pos, auto_number_text(an))),
            _ => None,
        })
        .collect();
    if slots.is_empty() {
        return para.text.clone();
    }
    let mut out = String::with_capacity(para.text.len() + 8);
    for (i, ch) in para.text.chars().enumerate() {
        match slots.iter().find(|(p, _)| *p == i) {
            Some((_, n)) => out.push_str(n),
            None => out.push(ch),
        }
    }
    out
}

/// [hwpx-cowork] 원문 문단의 글자 범위 [start, end) 를 보이는 글로(자동 번호 자리표 → 번호). 자른 사본은 메모 필드 경계가 바뀌어
/// 자리표를 찾지 못하므로 복사 글은 원문에서 센다
pub(crate) fn text_range_with_auto_numbers(para: &Paragraph, start: usize, end: usize) -> String {
    let slots: Vec<(usize, String)> = para
        .code_slots()
        .into_iter()
        .filter(|s| s.placeholder)
        .filter_map(|s| match para.controls.get(s.control_idx) {
            Some(Control::AutoNumber(an)) => Some((s.char_pos, auto_number_text(an))),
            _ => None,
        })
        .collect();
    let mut out = String::new();
    for (i, ch) in para.text.chars().enumerate().skip(start).take(end.saturating_sub(start)) {
        match slots.iter().find(|(p, _)| *p == i) {
            Some((_, n)) => out.push_str(n),
            None => out.push(ch),
        }
    }
    out
}

fn num_type_name(t: AutoNumberType) -> &'static str {
    match t {
        AutoNumberType::Page => "PAGE",
        AutoNumberType::Footnote => "FOOTNOTE",
        AutoNumberType::Endnote => "ENDNOTE",
        AutoNumberType::Picture => "PICTURE",
        AutoNumberType::Table => "TABLE",
        AutoNumberType::Equation => "EQUATION",
        AutoNumberType::TotalPage => "TOTAL_PAGE",
    }
}

fn parse_num_type(s: &str) -> Option<AutoNumberType> {
    Some(match s {
        "PAGE" => AutoNumberType::Page,
        "FOOTNOTE" => AutoNumberType::Footnote,
        "ENDNOTE" => AutoNumberType::Endnote,
        "PICTURE" | "FIGURE" => AutoNumberType::Picture,
        "TABLE" => AutoNumberType::Table,
        "EQUATION" => AutoNumberType::Equation,
        _ => return None,
    })
}

/// 부호 하나의 JSON(찾기 결과·목록 공용)
fn code_json(para: &Paragraph, slot: &CodeSlot) -> String {
    let (kind, num_type, number) = match para.controls.get(slot.control_idx) {
        Some(Control::AutoNumber(a)) => ("autoNum", Some(a.number_type), Some(a.assigned_number)),
        Some(Control::NewNumber(n)) => ("newNum", Some(n.number_type), Some(n.number)),
        Some(Control::PageNumberPos(_)) => ("pageNum", None, None),
        Some(Control::PageHide(_)) => ("pageHiding", None, None),
        Some(Control::Bookmark(_)) => ("bookmark", None, None),
        Some(Control::IndexMark(_)) => ("indexMark", None, None),
        Some(Control::PageNumCtrl(_)) => ("pageNumCtrl", None, None),
        _ => ("other", None, None),
    };
    let mut out = format!(
        "\"codeIndex\":{},\"kind\":\"{}\",\"charPos\":{},\"placeholder\":{}",
        slot.control_idx, kind, slot.char_pos, slot.placeholder
    );
    if let Some(t) = num_type {
        out.push_str(&format!(",\"numType\":\"{}\"", num_type_name(t)));
    }
    if let Some(n) = number {
        out.push_str(&format!(",\"number\":{}", n));
    }
    if let Some(Control::Bookmark(b)) = para.controls.get(slot.control_idx) {
        out.push_str(&format!(
            ",\"name\":\"{}\"",
            crate::document_core::helpers::json_escape(&b.name)
        ));
    }
    if let Some(label) = para.controls.get(slot.control_idx).and_then(hangul_label) {
        out.push_str(&format!(",\"label\":\"{}\"", label));
    }
    out
}

/// 한/글이 부르는 부호 이름(지우기 창 '[그림] 을 지울까요?' 의 이름) — HWPCtrl 실측 이름표(`control_identity`)를 쓴다.
/// 이름표에 없는 부호(찾아보기 표식 등)는 None(편집기가 제 이름을 쓴다)
fn hangul_label(ctrl: &Control) -> Option<&'static str> {
    let (_, _, name) = crate::document_core::queries::hwpctrl_sets::control_identity(ctrl);
    (!name.is_empty()).then_some(name)
}

/// 개체(표·그림·도형·수식) 갈래 이름 — 편집기가 고를 지우기 API
fn object_type(ctrl: &Control) -> Option<&'static str> {
    Some(match ctrl {
        Control::Table(_) => "table",
        Control::Picture(_) => "picture",
        Control::Equation(_) => "equation",
        Control::Shape(_) => "shape",
        _ => return None,
    })
}

/// 캐럿(논리 자리 `off` — 글자 + 글자처럼 취급한 개체·각주를 한 칸씩 센 자리) 옆 개체.
/// 글자처럼 취급한 개체는 캐럿 앞 칸(Backspace)·뒤 칸(Delete). 자리를 차지하는(글자처럼 취급하지 않은) 개체의 부호는
/// 글자 흐름에서 폭이 없어 캐럿 자리 틈에 있는데, 한/글은 숨은 부호 뒤에 캐럿을 둔다 — Backspace 만 그 부호를 지운다
/// (표 아래 빈 줄에서 Backspace = '[표] 를 지울까요?', Delete 는 다음 문단 합치기).
fn object_at(para: &Paragraph, off: usize, backward: bool) -> Option<(usize, bool, usize)> {
    let positions = para.logical_control_positions();
    let mut floating = None;
    for (ci, ctrl) in para.controls.iter().enumerate() {
        if object_type(ctrl).is_none() {
            continue;
        }
        let Some(&at) = positions.get(ci) else { continue };
        if ctrl.is_treat_as_char_object() {
            if (backward && off > 0 && at + 1 == off) || (!backward && at == off) {
                return Some((ci, true, at));
            }
        } else if backward && at == off {
            floating = Some((ci, false, at)); // 같은 틈에 여럿이면 캐럿에 가장 가까운 것(마지막)
        }
    }
    floating
}

impl DocumentCore {
    fn code_target_para(&self, t: &CodeTarget) -> Result<&Paragraph, HwpError> {
        if t.path.is_empty() {
            self.document
                .sections
                .get(t.sec)
                .and_then(|s| s.paragraphs.get(t.para))
                .ok_or_else(|| HwpError::RenderError(format!("문단 {}/{} 없음", t.sec, t.para)))
        } else {
            self.resolve_paragraph_by_path(t.sec, t.para, &t.path)
        }
    }

    fn code_target_para_mut(&mut self, t: &CodeTarget) -> Result<&mut Paragraph, HwpError> {
        if t.path.is_empty() {
            self.document
                .sections
                .get_mut(t.sec)
                .and_then(|s| s.paragraphs.get_mut(t.para))
                .ok_or_else(|| HwpError::RenderError(format!("문단 {}/{} 없음", t.sec, t.para)))
        } else {
            self.get_cell_paragraph_mut_by_path(t.sec, t.para, &t.path)
        }
    }

    /// 자동 번호를 다시 매긴다 — HWPX 는 열 때와 같이 캡션 번호(그림·표·수식)만 한/글 셈으로,
    /// 그 밖의 형식은 종전 rhwp 셈(쪽·각주 번호 포함)으로.
    pub(crate) fn renumber_auto_numbers(&mut self) {
        if self.source_format == crate::parser::FileFormat::Hwpx {
            crate::parser::assign_caption_auto_numbers(&mut self.document);
        } else {
            crate::parser::assign_auto_numbers(&mut self.document);
        }
    }

    /// [hwpx-cowork] 각주·미주를 넣거나 빼거나 모양을 바꾼 뒤 — HWPX 는 열 때와 같은 한/글 셈(문서 차례·구역 이어서)으로
    /// 다시 매긴다. 편집 경로의 셈(구역마다 1부터)은 앞 구역에 이어지는 번호를 놓친다.
    pub(crate) fn renumber_notes_hwpx(&mut self) {
        if self.source_format != crate::parser::FileFormat::Hwpx {
            return;
        }
        let changed = crate::parser::assign_note_numbers(&mut self.document);
        // 다른 구역의 본문 표시 번호·미주 목록은 조합·쪽 나눔에 구워져 있다 — 바뀐 구역과 (미주 목록을 싣는) 마지막 구역을 다시.
        let last = changed.len().saturating_sub(1);
        if changed.iter().any(|c| *c) {
            for (idx, c) in changed.iter().enumerate() {
                if *c || idx == last {
                    self.recompose_note_owners(idx);
                }
            }
        }
    }

    // [hwpx-cowork] 한/글 순서로 새 번호를 매겨도 실제 조합이 바뀌는 본문은
    // 각주·미주 표식을 가진 문단(표·글상자 안 표식의 최외곽 소유 문단 포함)이다.
    pub(crate) fn recompose_note_owners(&mut self, section: usize) {
        fn owns_note(paragraph: &crate::model::paragraph::Paragraph) -> bool {
            paragraph.controls.iter().any(|control| match control {
                Control::Footnote(_) | Control::Endnote(_) => true,
                Control::Table(table) => table.cells.iter().any(|cell| cell.paragraphs.iter().any(owns_note)),
                Control::Shape(shape) => shape.drawing().and_then(|d| d.text_box.as_ref())
                    .is_some_and(|text| text.paragraphs.iter().any(owns_note)),
                _ => false,
            })
        }
        // 각주 모양은 쪽 전체의 각주 자리를 바꾼다 — 앞에서부터.
        self.mark_section_dirty_from(section, 0);
        for index in 0..self.document.sections[section].paragraphs.len() {
            if owns_note(&self.document.sections[section].paragraphs[index]) {
                self.recompose_paragraph(section, index);
            }
        }
    }

    /// 부호를 넣거나 뺀 문단을 다시 조판한다. `renumber` 면 캡션 번호(그림·표·수식)를 문서 차례로 다시 매긴다
    /// (HWPX 를 열 때와 같은 규칙 — 한/글은 번호를 열 때마다 다시 매긴다).
    pub(super) fn after_code_edit(&mut self, t: &CodeTarget, renumber: bool) {
        if renumber {
            crate::parser::assign_caption_auto_numbers(&mut self.document);
        }
        self.document.sections[t.sec].raw_stream = None;
        if t.path.is_empty() {
            let stored_end_for_reset = crate::renderer::composer::paragraph_flow_end(
                &self.document.sections[t.sec].paragraphs[t.para],
            );
            self.reflow_paragraph(t.sec, t.para);
            let doc_hwp3_layout = self.document.layout_profile().hwp3_layout();
            crate::renderer::composer::recalculate_section_vpos(
                &mut self.document.sections[t.sec].paragraphs,
                t.para,
                None,
                stored_end_for_reset,
                &self.styles,
                self.dpi,
                doc_hwp3_layout,
            );
            self.recompose_changed(t.sec, LayoutChange::From(t.para));
            self.event_log.push(DocumentEvent::TextDeleted {
                section: t.sec,
                para: t.para,
                offset: 0,
                count: 0,
            });
        } else {
            let (outer_ctrl, outer_cell, _) = t.path[0];
            let cell_para = t.path[t.path.len() - 1].2;
            self.reflow_cell_paragraph_by_path(t.sec, t.para, &t.path, cell_para);
            self.mark_cell_control_dirty(t.sec, t.para, outer_ctrl);
            self.mark_section_dirty_from(t.sec, t.para);
            if renumber {
                // 다른 캡션의 번호 글자 폭이 바뀔 수 있다
                self.recompose_changed(t.sec, LayoutChange::From(t.para));
            }
            self.event_log.push(DocumentEvent::CellTextChanged {
                section: t.sec,
                para: t.para,
                ctrl: outer_ctrl,
                cell: outer_cell,
            });
        }
        self.paginate_if_needed();
        self.invalidate_page_tree_cache();
    }

    /// 캐럿(`charOffset`) 옆의 조판 부호 — `direction` 이 `backward`(Backspace)면 캐럿 앞 글자가 자동 번호 자리표이거나
    /// 캐럿 자리 틈에 있는 부호(가장 가까운 것 = 마지막), `forward`(Delete)면 캐럿 뒤 글자가 자리표이거나 캐럿 자리 틈의
    /// 첫 부호. Backspace 를 문단 맨 앞에서 누르면 부호보다 문단 합치기가 먼저다(부호는 합친 문단으로 옮겨 간다).
    /// 부호가 없으면 개체(표·그림·도형·수식 — [`object_at`]): `kind:"object"`, `objectType`, `inline`.
    /// `charOffset` 는 캐럿의 논리 자리(글자처럼 취급한 개체·각주도 한 칸). `label` 은 한/글이 부르는 이름.
    /// → `{"found":false}` | `{"found":true,"codeIndex","kind","charPos","placeholder","numType"?,"number"?,"name"?,"label"?}`
    pub fn code_control_at_native(&self, json: &str) -> Result<String, HwpError> {
        let t = CodeTarget::from_json(json)?;
        let logical = json_usize(json, "charOffset")?;
        let backward = json_str(json, "direction").as_deref() != Some("forward");
        let para = self.code_target_para(&t)?;
        // 캐럿 자리는 논리 자리(글자처럼 취급한 개체도 한 칸)다 — 부호 자리(글자 번호)와 견줄 때는 글자 번호로
        let off = if para.controls.iter().any(Control::is_logical_inline) {
            crate::document_core::helpers::logical_to_text_offset(para, logical).0
        } else {
            logical
        };
        let slots = para.code_slots();
        let hit = if backward {
            slots
                .iter()
                .find(|s| s.placeholder && off > 0 && s.char_pos + 1 == off)
                .or_else(|| {
                    if off == 0 {
                        None
                    } else {
                        slots.iter().filter(|s| !s.placeholder && s.char_pos == off).last()
                    }
                })
        } else {
            slots
                .iter()
                .find(|s| s.placeholder && s.char_pos == off)
                .or_else(|| slots.iter().find(|s| !s.placeholder && s.char_pos == off))
        };
        if let Some(s) = hit {
            return Ok(format!("{{\"found\":true,{}}}", code_json(para, s)));
        }
        // [hwpx-cowork] 메모 부호 — 붙은 글이 없는 메모(글을 지우고 남은 메모)는 캐럿 자리 틈에 있다(Backspace·Delete 모두).
        // 붙은 글이 있는 메모는 조판 부호 보기가 켜져 있을 때만 — 끝 표지 바로 뒤 Backspace, 시작 표지 바로 앞 Delete
        // (보기가 꺼져 있으면 글자 지우기 그대로 — 메모가 붙은 글을 모두 지우면 메모도 빠진다: delete_text_with_codes)
        // 문단 맨 앞 Backspace 는 다른 부호처럼 문단 합치기가 먼저다(메모는 합친 문단으로 옮겨 간다)
        let memos = if backward && off == 0 { Vec::new() } else { para.memo_slots() };
        let memo_hit = memos
            .iter()
            .find(|&&(_, s, e)| s == e && s == off)
            .or_else(|| {
                if !self.show_control_codes {
                    None
                } else if backward {
                    memos.iter().find(|&&(_, s, e)| s < e && e == off)
                } else {
                    memos.iter().find(|&&(_, s, e)| s < e && s == off)
                }
            });
        if let Some(&(ci, s, e)) = memo_hit {
            return Ok(format!(
                "{{\"found\":true,\"codeIndex\":{},\"kind\":\"memo\",\"charPos\":{},\"memoEnd\":{},\"placeholder\":false,\"label\":\"메모\",\"memoCount\":{}}}",
                ci,
                s,
                e,
                memos.iter().filter(|m| m.1 == m.2 && m.1 == off).count().max(1)
            ));
        }
        // [hwpx-cowork] 개체 부호(표·그림·도형·수식) — 한/글처럼 글자 지우기가 아니라 '[그림] 을 지울까요?' 로 지운다
        Ok(match object_at(para, logical, backward) {
            Some((ci, inline, at)) => {
                let ctrl = &para.controls[ci];
                format!(
                    "{{\"found\":true,\"codeIndex\":{},\"kind\":\"object\",\"objectType\":\"{}\",\"inline\":{},\"charPos\":{},\"placeholder\":false,\"label\":\"{}\"}}",
                    ci,
                    object_type(ctrl).unwrap_or("shape"),
                    inline,
                    at,
                    hangul_label(ctrl).unwrap_or("개체")
                )
            }
            None => "{\"found\":false}".to_string(),
        })
    }

    /// 대상 문단의 지울 수 있는 조판 부호 목록 → `[{codeIndex,kind,charPos,placeholder,…}]`
    pub fn code_controls_native(&self, json: &str) -> Result<String, HwpError> {
        let t = CodeTarget::from_json(json)?;
        let para = self.code_target_para(&t)?;
        let items: Vec<String> = para
            .code_slots()
            .iter()
            .map(|s| format!("{{{}}}", code_json(para, s)))
            .collect();
        Ok(format!("[{}]", items.join(",")))
    }

    /// [hwpx-cowork] 한/글 찾아가기의 부호 위치. 지울 수 있는 번호 부호 목록만 검색하면
    /// 메모와 표·그림·도형·수식이 빠진다. 화면과 같은 논리 위치를 틈과 인라인 칸에서 찾는다.
    pub fn code_navigation_offset_native(&self, json: &str) -> Result<Option<usize>, HwpError> {
        use crate::model::code_gaps::GapCodeItem;
        let target = CodeTarget::from_json(json)?;
        let kind = json_str(json, "kind")
            .ok_or_else(|| HwpError::InvalidField("찾을 조판 부호 종류가 없습니다".into()))?;
        let para = self.code_target_para(&target)?;
        let gap_offset = para
            .gap_codes()
            .into_iter()
            .find(|gap| gap.kind == kind.as_str() && matches!(gap.item, GapCodeItem::Control(_)))
            .map(|gap| gap.logical);
        let slot_offset = if matches!(kind.as_str(), "object" | "autoNum") {
            para.slot_labels()
                .into_iter()
                .filter(|slot| {
                    let control = &para.controls[slot.control_idx];
                    if kind == "object" {
                        object_type(control).is_some()
                    } else {
                        matches!(control, Control::AutoNumber(_))
                    }
                })
                .map(|slot| slot.logical)
                .min()
        } else {
            None
        };
        Ok(gap_offset.into_iter().chain(slot_offset).min())
    }

    /// 조판 부호 `codeIndex`(컨트롤 번호 — cellPath 의 controlIndex 와 겹치지 않게 다른 이름) 를 뺀다 → `{"ok":true,"charOffset":뺀 자리}`(캐럿을 둘 글자 번호)
    pub fn delete_code_control_native(&mut self, json: &str) -> Result<String, HwpError> {
        let t = CodeTarget::from_json(json)?;
        let ci = json_usize(json, "codeIndex")?;
        let renumber;
        let slot = {
            let para = self.code_target_para_mut(&t)?;
            renumber = matches!(
                para.controls.get(ci),
                Some(Control::AutoNumber(_) | Control::NewNumber(_))
            );
            para.remove_code_control(ci).ok_or_else(|| {
                HwpError::RenderError(format!("지울 수 있는 조판 부호가 아닙니다(컨트롤 {})", ci))
            })?
        };
        self.after_code_edit(&t, renumber);
        Ok(crate::document_core::helpers::json_ok_with(&format!(
            "\"charOffset\":{}",
            slot.char_pos
        )))
    }

    /// 새 번호로 시작 — `codeIndex` 가 새 번호 부호면 그 종류·번호를 고치고, 없으면 `charOffset` 자리에 새로 넣는다.
    /// `numType`: PAGE·FOOTNOTE·ENDNOTE·PICTURE·TABLE·EQUATION, `number`: 1~65535. → `{"ok":true,"codeIndex":n}`
    pub fn set_new_number_native(&mut self, json: &str) -> Result<String, HwpError> {
        let t = CodeTarget::from_json(json)?;
        let number_type = parse_num_type(json_str(json, "numType").as_deref().unwrap_or("PAGE"))
            .ok_or_else(|| HwpError::InvalidField("번호 종류(numType)가 올바르지 않습니다".into()))?;
        let number = json_u32(json, "number").unwrap_or(1);
        if number == 0 || number > 65535 {
            return Err(HwpError::InvalidField("번호는 1~65535 입니다".into()));
        }
        let existing = json_usize(json, "codeIndex").ok();
        let control_idx = {
            let para = self.code_target_para_mut(&t)?;
            match existing {
                Some(ci) => match para.controls.get_mut(ci) {
                    Some(Control::NewNumber(n)) => {
                        n.number_type = number_type;
                        n.number = number as u16;
                        ci
                    }
                    _ => {
                        return Err(HwpError::RenderError(format!(
                            "컨트롤 {} 이(가) 새 번호가 아닙니다",
                            ci
                        )))
                    }
                },
                None => {
                    let char_offset = json_usize(json, "charOffset")?.min(para.text.chars().count());
                    // 그 자리 틈의 컨트롤들 뒤(컨트롤 차례 = 스트림 차례). 단 그 자리 글자가 자동 번호 자리표면 그 번호 앞
                    // (새 틈은 그 글자 앞에 생긴다)
                    let insert_idx = {
                        let positions = para.control_text_positions();
                        let ph: Vec<usize> = para
                            .code_slots()
                            .iter()
                            .filter(|s| s.placeholder && s.char_pos == char_offset)
                            .map(|s| s.control_idx)
                            .collect();
                        positions
                            .iter()
                            .enumerate()
                            .position(|(i, &p)| p > char_offset || ph.contains(&i))
                            .unwrap_or(para.controls.len())
                    };
                    para.align_ctrl_data_records();
                    para.controls.insert(
                        insert_idx,
                        Control::NewNumber(NewNumber { number_type, number: number as u16 }),
                    );
                    para.ctrl_data_records.insert(insert_idx, None);
                    para.shift_for_inline_control_insert(insert_idx, char_offset);
                    para.char_count += 8;
                    para.control_mask |= 1u32 << 0x0012;
                    para.has_para_text = true;
                    insert_idx
                }
            }
        };
        if existing.is_none() && t.path.is_empty() {
            self.shift_active_field_for_control_insert(t.sec, t.para, control_idx);
        }
        self.after_code_edit(&t, true);
        Ok(crate::document_core::helpers::json_ok_with(&format!(
            "\"codeIndex\":{}",
            control_idx
        )))
    }
}

// ─── [hwpx-cowork] 조판 부호 틈 — 캐럿 틈 자리·지우기 대상(한/글 2022 실측, 2026-10-30) ─────────────
//
// 캐럿 = (논리 자리 L, 틈 자리 j). 틈 자리 j 는 L 바로 앞 틈의 부호 가운데 캐럿 앞에 있는 개수(0..=n, 없으면 n — 틈 끝 = 다음 글자 바로 앞).
// 조판 부호 보기를 켜면 캐럿이 틈 안 모든 자리에 서고, 끄면 숨은 부호 앞에는 서지 않는다(n 이거나 뒤 부호가 늘 보이는 부호인 자리).

/// 틈 부호 하나의 JSON
fn gap_code_json(para: &Paragraph, g: &crate::model::code_gaps::GapCode) -> String {
    use crate::document_core::helpers::json_escape;
    use crate::model::code_gaps::GapCodeItem;
    let ci = g.item.control_idx();
    let mut out = format!(
        "{{\"codeIndex\":{},\"item\":\"{}\",\"kind\":\"{}\",\"label\":\"{}\",\"mark\":\"{}\",\"hidden\":{},\"charPos\":{}",
        ci,
        if matches!(g.item, GapCodeItem::FieldEnd(_)) { "fieldEnd" } else { "control" },
        g.kind,
        json_escape(&g.name),
        json_escape(&g.label),
        g.hidden,
        g.text_pos
    );
    if let Some(ctrl) = para.controls.get(ci) {
        if let Some(t) = object_type(ctrl) {
            out.push_str(&format!(",\"objectType\":\"{}\",\"inline\":false", t));
        }
        if let Control::Header(h) = ctrl {
            out.push_str(&format!(",\"isHeader\":true,\"applyTo\":{}", apply_code(h.apply_to)));
        }
        if let Control::Footer(f) = ctrl {
            out.push_str(&format!(",\"isHeader\":false,\"applyTo\":{}", apply_code(f.apply_to)));
        }
    }
    out.push('}');
    out
}

fn apply_code(a: crate::model::header_footer::HeaderFooterApply) -> u8 {
    use crate::model::header_footer::HeaderFooterApply;
    match a {
        HeaderFooterApply::Both => 0,
        HeaderFooterApply::Even => 1,
        HeaderFooterApply::Odd => 2,
    }
}

impl DocumentCore {
    fn code_view_on(&self, json: &str) -> bool {
        crate::document_core::helpers::json_bool(json, "codes").unwrap_or(self.show_control_codes)
    }

    /// 문단에 글머리표·번호·개요 머리가 있는가(한/글: 그런 문단 머리의 숨은 부호 뒤 Backspace 는 문단을 합치지 않고 부호를 묻는다)
    fn code_para_numbered(&self, para: &Paragraph) -> bool {
        self.styles
            .para_styles
            .get(para.para_shape_id as usize)
            .is_some_and(|ps| !matches!(ps.head_type, crate::model::style::HeadType::None))
    }

    /// [hwpx-cowork] 캐럿 자리 `charOffset`(논리) 바로 앞 틈의 부호들
    /// → `{"logical":L,"codes":[{codeIndex,item,kind,label,mark,hidden,charPos,objectType?}],"numbered":bool,"codesView":bool}`
    pub fn code_gap_native(&self, json: &str) -> Result<String, HwpError> {
        let t = CodeTarget::from_json(json)?;
        let logical = json_usize(json, "charOffset")?;
        let para = self.code_target_para(&t)?;
        let codes: Vec<String> = para.gap_codes_at(logical).iter().map(|g| gap_code_json(para, g)).collect();
        Ok(format!(
            "{{\"logical\":{},\"len\":{},\"codes\":[{}],\"numbered\":{},\"codesView\":{}}}",
            logical,
            crate::document_core::helpers::navigable_text_len(para),
            codes.join(","),
            self.code_para_numbered(para),
            self.code_view_on(json)
        ))
    }

    /// [hwpx-cowork] 2026-12-15 읽기 전용 필드(`FieldType::hangul_read_only` — 문서 정보·날짜 코드·문서 날짜·파일 경로) 안·옆 편집, 그리고 표지 옆
    /// 지우기로 풀리는 다른 필드(`hangul_unwraps_at_marker` — 하이퍼링크·상호 참조·계산식·책갈피·사용자 정보·메일 머지·개인 정보) — 한/글 2022
    /// 실측(숨은 한/글 HAction, 조판 부호 보기 켬·끔 같음, `artifacts/caret-codes-20261215/save-cmp/out/h-all.json` p12, `out/h-fields.json` p33~p41): 필드 안에서 글자 넣기·Tab·Enter·글자 지우기는 아무 일도 하지 않고,
    /// 시작 표지 바로 뒤 Backspace·바로 앞 Delete, 끝 표지 바로 뒤 Backspace·바로 앞 Delete 는 필드를 풀어 글만 남긴다.
    /// 입력 `{sec,para,cellPath?,charOffset(논리),gap?(틈 자리, 없으면 틈 끝),direction: insert|backward|forward}`
    /// → `{"act":"none"}` | `{"act":"block"}` | `{"act":"unwrap","codeIndex":n,"label":"…","caret":{"charOffset","gap"}}`
    pub fn read_only_field_edit_native(&self, json: &str) -> Result<String, HwpError> {
        use crate::model::code_gaps::GapCodeItem;
        use crate::model::control::FieldType;
        let t = CodeTarget::from_json(json)?;
        let logical = json_usize(json, "charOffset")?;
        let dir = json_str(json, "direction").unwrap_or_default();
        let para = self.code_target_para(&t)?;
        let read_only = |ci: usize| {
            matches!(para.controls.get(ci), Some(Control::Field(f)) if f.field_type.hangul_read_only())
        };
        // [hwpx-cowork] 2026-12-15 표지 옆 지우기로 풀리는 필드는 읽기 전용 넷보다 넓다(`FieldType::hangul_unwraps_at_marker` — 하이퍼링크·상호 참조·
        // 계산식·책갈피·사용자 정보·메일 머지·개인 정보도, h-fields p25~p45). 안 글자 지우기를 막는 것은 읽기 전용 넷뿐
        let unwraps = |ci: usize| {
            matches!(para.controls.get(ci), Some(Control::Field(f)) if f.field_type.hangul_unwraps_at_marker())
        };
        if !para.field_ranges.iter().any(|r| unwraps(r.control_idx)) {
            return Ok(r#"{"act":"none"}"#.to_string());
        }
        let gap = para.gap_codes_at(logical);
        let n = gap.len();
        let j = crate::document_core::helpers::json_i32(json, "gap")
            .filter(|v| *v >= 0)
            .map(|v| (v as usize).min(n))
            .unwrap_or(n);
        let text_pos = crate::document_core::helpers::logical_to_text_offset(para, logical).0;
        let sides = para.caret_code_sides(logical, text_pos, Some(j));
        let inside = para.field_ranges.iter().any(|fr| {
            let (begin_before, end_after) = sides.field(fr);
            read_only(fr.control_idx) && begin_before && end_after
        });
        // 캐럿 바로 옆 표지 — 뒤로 지우기는 틈 안 앞 부호, 앞으로 지우기는 틈 안 뒤 부호(틈 머리·끝이면 글자)
        let neighbour = match dir.as_str() {
            "backward" => j.checked_sub(1).map(|k| (gap[k].item, k)),
            "forward" => (j < n).then(|| (gap[j].item, j)),
            _ => None,
        };
        let marker = neighbour.and_then(|(item, k)| match item {
            GapCodeItem::Control(ci) | GapCodeItem::FieldEnd(ci) if unwraps(ci) => Some((ci, k)),
            _ => None,
        });
        if let Some((ci, k)) = marker {
            // label = 지우기 창 이름(그 필드 종류의 한/글 이름 — 문서 정보·날짜 코드·파일 경로)
            return Ok(format!(
                "{{\"act\":\"unwrap\",\"codeIndex\":{},\"label\":\"{}\",\"caret\":{{\"charOffset\":{},\"gap\":{}}}}}",
                ci, crate::document_core::helpers::json_escape(&gap[k].name), logical, k
            ));
        }
        // 틈 안의 다른 부호는 종전 부호 지우기 길(이 판정 밖), 글자·글 넣기는 필드 안이면 막는다
        let blocked = inside && (dir == "insert" || neighbour.is_none());
        Ok(if blocked { r#"{"act":"block"}"# } else { r#"{"act":"none"}"# }.to_string())
    }

    /// [hwpx-cowork] 2026-12-15 캐럿이 설 수 없는 필드(상호 참조·개인 정보) 안인가 — 한/글 2022 실측(숨은 한/글, 조판 부호 보기 켬·끔 같음,
    /// `artifacts/caret-codes-20261215/save-cmp/out/h-sel2.json` codes_hangul_fields p27·p45): 두 필드는 캐럿 멈출 자리가 [시작] 앞과 [끝] 뒤뿐이다
    /// (가나[상호 참조 시작]마바[상호 참조 끝]다라 → 0·1·2·끝 뒤·…, 하이퍼링크·계산식 등 다른 필드는 안 글 사이에도 선다).
    /// 입력 `{"sec","para","cellPath"?,"charOffset","gap"?}` → `{"inside":false}` | `{"inside":true,"before":{"charOffset","gap"},
    /// "after":{"charOffset","gap"}}` — before = [시작] 바로 앞, after = [끝] 바로 뒤(gap -1 = 틈 끝).
    pub fn caret_atomic_field_native(&self, json: &str) -> Result<String, HwpError> {
        use crate::model::code_gaps::GapCodeItem;
        use crate::model::control::FieldType;
        let t = CodeTarget::from_json(json)?;
        let logical = json_usize(json, "charOffset")?;
        let para = self.code_target_para(&t)?;
        let atomic = |ci: usize| {
            matches!(para.controls.get(ci), Some(Control::Field(f))
                if matches!(f.field_type, FieldType::CrossRef | FieldType::PrivateInfoSecurity))
        };
        if !para.field_ranges.iter().any(|r| atomic(r.control_idx)) {
            return Ok(r#"{"inside":false}"#.to_string());
        }
        let codes = para.gap_codes();
        // 틈마다 부호 수 · 부호마다 (논리 자리, 틈 안 차례)
        let mut count: std::collections::HashMap<usize, usize> = std::collections::HashMap::new();
        let mut at: Vec<(usize, usize)> = Vec::with_capacity(codes.len());
        for g in &codes {
            let r = count.entry(g.logical).or_insert(0);
            at.push((g.logical, *r));
            *r += 1;
        }
        let n_at = |l: usize| count.get(&l).copied().unwrap_or(0);
        let j = crate::document_core::helpers::json_i32(json, "gap")
            .filter(|v| *v >= 0)
            .map(|v| (v as usize).min(n_at(logical)))
            .unwrap_or(n_at(logical));
        let here = (logical, j);
        for (k, g) in codes.iter().enumerate() {
            let GapCodeItem::Control(ci) = g.item else { continue };
            if !atomic(ci) {
                continue;
            }
            let Some(e) = codes.iter().position(|h| matches!(h.item, GapCodeItem::FieldEnd(c) if c == ci)) else { continue };
            let begin = at[k];
            let end = at[e];
            // 안 = [시작] 뒤 ~ [끝] 앞(둘 다 포함)
            if here > begin && here <= end {
                let after_gap = if end.1 + 1 >= n_at(end.0) { -1 } else { (end.1 + 1) as i64 };
                return Ok(format!(
                    "{{\"inside\":true,\"before\":{{\"charOffset\":{},\"gap\":{}}},\"after\":{{\"charOffset\":{},\"gap\":{}}}}}",
                    begin.0, begin.1, end.0, after_gap
                ));
            }
        }
        Ok(r#"{"inside":false}"#.to_string())
    }

    /// [hwpx-cowork] Backspace(backward)·Delete(forward) 가 지울 부호 — 한/글 2022 실측 규칙.
    /// 입력 `{sec,para,cellPath?,charOffset(논리),gap?(틈 자리, 없으면 틈 끝),direction,codes?(조판 부호 보기)}`.
    ///  · 보기 켬: 틈 안 바로 앞(뒤) 부호. 틈 머리(끝)이면 칸 — 글자처럼 취급한 개체·자동 번호 자리표.
    ///  · 보기 끔: 숨은 부호는 건너뛴다(늘 보이는 부호 — 메모·누름틀 — 만 대상). 단 글머리표 문단의 첫 자리(숨은 부호 뒤) Backspace 는
    ///    그 부호를 묻는다(표 아래 빈 줄 → [표] 를 지울까요?, 2026-10-30 재실측).
    ///  · 문단 첫 자리(틈 머리) Backspace·문단 끝(틈 끝) Delete 는 부호가 아니다(문단 합치기 — 부호는 따라간다).
    /// → `{"found":false}` | `{"found":true,"source":"gap"|"slot",codeIndex,item?,kind,label,objectType?,inline,charPos,
    ///    "caret":{"charOffset","gap"},"memoCount"?}` — caret 은 [지움] 뒤 캐럿 자리
    pub fn code_delete_target_native(&self, json: &str) -> Result<String, HwpError> {
        use crate::model::code_gaps::GapCodeItem;
        let t = CodeTarget::from_json(json)?;
        let logical = json_usize(json, "charOffset")?;
        let backward = json_str(json, "direction").as_deref() != Some("forward");
        let codes_on = self.code_view_on(json);
        let para = self.code_target_para(&t)?;
        let all = para.gap_codes();
        let gap: Vec<&crate::model::code_gaps::GapCode> = all.iter().filter(|g| g.logical == logical).collect();
        let n = gap.len();
        let explicit_gap = crate::document_core::helpers::json_i32(json, "gap").filter(|v| *v >= 0);
        let j = explicit_gap.map(|v| (v as usize).min(n)).unwrap_or(n);
        // 보기를 끈 채 틈 자리를 모르는 캐럿(누르기·Home/End·글 넣기 뒤 — 부호를 헤아려 온 자리가 아니다)에서는 글 붙은 메모·필드
        // 표지를 지우기 대상으로 보지 않는다 — 글자 넣기가 그 표지 안쪽에 들어가는 자리라서(종전 규칙: 붙은 글이 있는 메모는 글자 지우기).
        // 화살표로 표지 앞뒤에 선 캐럿(틈 자리를 아는 캐럿)은 한/글처럼 묻는다.
        let field_with_text = |g: &crate::model::code_gaps::GapCode| {
            matches!(g.kind, "memo" | "field" | "clickHere")
                && para
                    .field_ranges
                    .iter()
                    .any(|r| r.control_idx == g.item.control_idx() && r.start_char_idx < r.end_char_idx)
        };
        let visible_off = |g: &crate::model::code_gaps::GapCode| !g.hidden && (explicit_gap.is_some() || !field_with_text(g));
        let hit_idx: Option<usize> = if backward {
            if codes_on {
                j.checked_sub(1)
            } else {
                (0..j).rev().find(|&i| visible_off(gap[i])).or_else(|| {
                    // 글머리표 문단의 첫 자리: 숨은 부호 뒤에서도 그 부호를 묻는다(한/글 실측 — 문단을 합치지 않는다)
                    (logical == 0 && j > 0 && self.code_para_numbered(para)).then(|| j - 1)
                })
            }
        } else if codes_on {
            (j < n).then_some(j)
        } else {
            (j..n).find(|&i| visible_off(gap[i]))
        };
        if let Some(h) = hit_idx {
            let g = gap[h];
            // 지울 묶음: 메모는 시작·끝 표지째(글 없는 메모가 같은 자리에 여럿이면 모두 — 종전 규칙)
            let ci = g.item.control_idx();
            let empty_memo = |c: usize| {
                para.field_ranges.iter().any(|r| r.control_idx == c && r.start_char_idx == r.end_char_idx)
                    && gap.iter().any(|o| o.kind == "memo" && o.item.control_idx() == c)
            };
            let mut removed: Vec<usize> = vec![ci];
            let mut memo_count = 1usize;
            if g.kind == "memo" && empty_memo(ci) {
                for o in gap.iter() {
                    let oc = o.item.control_idx();
                    if o.kind == "memo" && oc != ci && empty_memo(oc) && !removed.contains(&oc) {
                        removed.push(oc);
                    }
                }
                memo_count = removed.len();
            }
            let before_caret = gap
                .iter()
                .enumerate()
                .filter(|(i, o)| *i < j && removed.contains(&o.item.control_idx()))
                .count();
            let caret_gap = j - before_caret;
            let mut out = format!(
                "{{\"found\":true,\"source\":\"gap\",\"gapIndex\":{},\"caret\":{{\"charOffset\":{},\"gap\":{}}}",
                h, logical, caret_gap
            );
            out.push(',');
            let body = gap_code_json(para, g);
            out.push_str(&body[1..body.len() - 1]);
            if g.kind == "memo" {
                out.push_str(&format!(
                    ",\"memoCount\":{},\"memoEnd\":{}",
                    memo_count,
                    matches!(g.item, GapCodeItem::FieldEnd(_))
                ));
            }
            if !out.contains("\"inline\"") {
                out.push_str(",\"inline\":false");
            }
            out.push('}');
            return Ok(out);
        }
        // 틈 안 부호가 아니면 칸 — 캐럿이 틈 머리(backward)·틈 끝(forward)일 때만
        if codes_on && ((backward && j > 0) || (!backward && j < n)) {
            return Ok("{\"found\":false}".to_string());
        }
        let off = if para.controls.iter().any(Control::is_logical_inline) {
            crate::document_core::helpers::logical_to_text_offset(para, logical).0
        } else {
            logical
        };
        // 자동 번호 자리표
        let slots = para.code_slots();
        let ph = if backward {
            slots.iter().find(|s| s.placeholder && off > 0 && s.char_pos + 1 == off)
        } else {
            slots.iter().find(|s| s.placeholder && s.char_pos == off)
        };
        let count_gap = |l: usize| all.iter().filter(|g| g.logical == l).count();
        if let Some(s) = ph {
            let caret = if backward {
                let l = logical.saturating_sub(1);
                format!("{{\"charOffset\":{},\"gap\":{}}}", l, count_gap(l))
            } else {
                format!("{{\"charOffset\":{},\"gap\":{}}}", logical, j)
            };
            return Ok(format!(
                "{{\"found\":true,\"source\":\"slot\",{},\"inline\":true,\"caret\":{}}}",
                code_json(para, s),
                caret
            ));
        }
        // 글자처럼 취급한 개체
        if let Some((ci, true, at)) = object_at(para, logical, backward) {
            let ctrl = &para.controls[ci];
            let caret = if backward {
                format!("{{\"charOffset\":{},\"gap\":{}}}", at, count_gap(at))
            } else {
                format!("{{\"charOffset\":{},\"gap\":{}}}", logical, j)
            };
            return Ok(format!(
                "{{\"found\":true,\"source\":\"slot\",\"codeIndex\":{},\"kind\":\"object\",\"objectType\":\"{}\",\"inline\":true,\"charPos\":{},\"placeholder\":false,\"label\":\"{}\",\"caret\":{}}}",
                ci,
                object_type(ctrl).unwrap_or("shape"),
                at,
                crate::model::code_gaps::object_code_name(ctrl).unwrap_or("개체"),
                caret
            ));
        }
        // [hwpx-cowork] 2026-12-15 글자 겹치기·덧말 — 글자처럼 한 칸(논리 자리)을 차지하는 컨트롤. 한/글 2022 실측(save-cmp `out/h-fx.json` p8,
        // 보기 켬·끔 같음): 그 칸 앞 Delete·뒤 Backspace 는 컨트롤째 지운다. 종전에는 대상이 없어 편집기가 글자 지우기로 가서, 논리 자리를
        // 글자 번호로 읽은 엔진이 겹친 글자 뒤 글자('다')를 지웠고 되돌리면 겹친 글자가 한 칸 밀려 돌아왔다. 덧말은 같은 꼴(한/글 미측정).
        let positions = para.logical_control_positions();
        for (ci, ctrl) in para.controls.iter().enumerate() {
            let (object_type, label) = match ctrl {
                Control::CharOverlap(_) => ("charOverlap", "글자 겹치기"),
                Control::Ruby(_) => ("ruby", "덧말"),
                _ => continue,
            };
            let Some(&at) = positions.get(ci) else { continue };
            if !((backward && logical > 0 && at + 1 == logical) || (!backward && at == logical)) {
                continue;
            }
            let caret = if backward {
                format!("{{\"charOffset\":{},\"gap\":{}}}", at, count_gap(at))
            } else {
                format!("{{\"charOffset\":{},\"gap\":{}}}", logical, j)
            };
            return Ok(format!(
                "{{\"found\":true,\"source\":\"slot\",\"codeIndex\":{},\"kind\":\"object\",\"objectType\":\"{}\",\"inline\":true,\"charPos\":{},\"placeholder\":false,\"label\":\"{}\",\"caret\":{}}}",
                ci, object_type, at, label, caret
            ));
        }
        Ok("{\"found\":false}".to_string())
    }

    /// [hwpx-cowork] 캐럿이 틈 자리 `gap` 에 설 때의 캐럿 사각형(본문 문단) — 그 자리 뒤 부호 표지의 왼쪽 끝.
    /// 틈 끝(gap ≥ 부호 수)이거나 표지를 못 찾으면 보통 캐럿 사각형.
    pub fn code_gap_caret_native(&self, sec: usize, para_idx: usize, logical: usize, gap: usize) -> Result<String, HwpError> {
        use crate::renderer::render_tree::{FieldMarkerType, RenderNode, RenderNodeType};
        let base = self.get_cursor_rect_native(sec, para_idx, logical)?;
        let para = self.document.sections.get(sec).and_then(|s| s.paragraphs.get(para_idx));
        let n = para.map(|p| p.gap_codes_at(logical).len()).unwrap_or(0);
        if gap >= n || !self.show_control_codes {
            return Ok(base);
        }
        // [hwpx-cowork] 2026-12-15 빈 누름틀 안(시작·끝 표지 사이)은 [끝] 앞이 아니라 [시작] 바로 뒤 — 두 표지 사이에 안내문이
        // 그려지고, 친 글은 안내문 자리(누름틀 머리)에 놓인다. 한/글 2022 조판 부호 보기 캐럿 자리 실측(누름틀 안 첫 자리 = [누름틀
        // 시작] 표지 바로 뒤, `artifacts/codes-audit-20261202/3-hangul-reference.md`)과 같다.
        let inside_empty = para.is_some_and(|p| p.gap_is_inside_empty_field(logical, gap));
        let page = crate::document_core::helpers::json_u32(&base, "pageIndex").unwrap_or(0);
        fn find(node: &RenderNode, sec: usize, para: usize, logical: usize, gap: usize, right: bool) -> Option<(f64, f64, f64)> {
            if let RenderNodeType::TextRun(tr) = &node.node_type {
                if tr.section_index == Some(sec)
                    && tr.para_index == Some(para)
                    && tr.cell_context.is_none()
                    && tr.field_marker == FieldMarkerType::CodeLabel(logical, gap)
                {
                    let x = if right { node.bbox.x + node.bbox.width } else { node.bbox.x };
                    return Some((x, node.bbox.y, node.bbox.height));
                }
            }
            node.children.iter().find_map(|c| find(c, sec, para, logical, gap, right))
        }
        let target_gap = if inside_empty { gap - 1 } else { gap };
        let find_on_page = |p: u32| -> Option<(u32, f64, f64, f64)> {
            let tree = self.build_page_tree_cached(p).ok()?;
            find(&tree.root, sec, para_idx, logical, target_gap, inside_empty)
                .map(|(x, y, h)| (p, x, y, h))
        };
        // [hwpx-cowork] 2026-12-15 부호 표지가 줄바꿈·쪽바꿈으로 base 캐럿과 다른 줄/앞 쪽에 놓인 경우에도
        // 표지 자체의 (pageIndex, y, height)를 써서 캐럿과 선택 사각형이 어긋나지 않게 한다.
        let label = find_on_page(page).or_else(|| page.checked_sub(1).and_then(find_on_page));
        match label {
            Some((found_page, x, ly, lh)) => {
                let base_y = crate::document_core::helpers::json_f64(&base, "y").unwrap_or(0.0);
                let base_h = crate::document_core::helpers::json_f64(&base, "height").unwrap_or(16.0);
                let (y, h) = if lh > 0.5 { (ly, lh) } else { (base_y, base_h) };
                Ok(format!("{{\"pageIndex\":{},\"x\":{:.1},\"y\":{:.1},\"height\":{:.1}}}", found_page, x, y, h))
            }
            None => Ok(base),
        }
    }

    /// [hwpx-cowork] 조판 부호 보기에서 (x, y) 가 부호 표지 위면 그 표지 앞/뒤 캐럿 자리 → 적중 JSON(`codeGap` 포함). 아니면 None.
    pub(crate) fn code_label_hit(&self, page_num: u32, x: f64, y: f64) -> Option<String> {
        use crate::renderer::render_tree::{FieldMarkerType, RenderNode, RenderNodeType};
        if !self.show_control_codes {
            return None;
        }
        let tree = self.build_page_tree_cached(page_num).ok()?;
        // (구역, 문단, 표지, 상자, 칸 문맥)
        type Hit = (usize, usize, FieldMarkerType, f64, f64, f64, f64, Option<crate::renderer::layout::CellContext>);
        fn find(node: &RenderNode, x: f64, y: f64) -> Option<Hit> {
            if let RenderNodeType::TextRun(tr) = &node.node_type {
                if matches!(tr.field_marker, FieldMarkerType::CodeLabel(..) | FieldMarkerType::SlotLabel(_))
                    && x >= node.bbox.x
                    && x < node.bbox.x + node.bbox.width
                    && y >= node.bbox.y
                    && y < node.bbox.y + node.bbox.height
                {
                    return Some((
                        tr.section_index?,
                        tr.para_index?,
                        tr.field_marker,
                        node.bbox.x,
                        node.bbox.y,
                        node.bbox.width,
                        node.bbox.height,
                        tr.cell_context.clone(),
                    ));
                }
            }
            node.children.iter().find_map(|c| find(c, x, y))
        }
        let (sec, para, marker, bx, by, bw, bh, cell) = find(&tree.root, x, y)?;
        let right_half = x >= bx + bw / 2.0;
        let (logical, gap) = match marker {
            FieldMarkerType::CodeLabel(l, i) => (l, if right_half { i + 1 } else { i }),
            // 칸 뒤 표지(개체·번호 뒤)는 개체와 한 부호 — 누르면 그 개체 뒤(다음 틈 머리)
            FieldMarkerType::SlotLabel(l) => (l + 1, 0),
            _ => return None,
        };
        let mut cx = match marker {
            FieldMarkerType::CodeLabel(..) if !right_half => bx,
            _ => bx + bw,
        };
        // [hwpx-cowork] 2026-12-15 빈 누름틀의 [끝] 왼쪽 절반 = 누름틀 안 — 그 캐럿은 [시작] 표지 바로 뒤(`code_gap_caret_native`)
        let target_para = match &cell {
            Some(ctx) => {
                let path: Vec<(usize, usize, usize)> =
                    ctx.path.iter().map(|e| (e.control_index, e.cell_index, e.cell_para_index)).collect();
                self.resolve_paragraph_by_path(sec, ctx.parent_para_index, &path).ok()
            }
            None => self.document.sections.get(sec).and_then(|s| s.paragraphs.get(para)),
        };
        if let FieldMarkerType::CodeLabel(l, i) = marker {
            if !right_half && target_para.is_some_and(|p| p.gap_is_inside_empty_field(l, i)) {
                fn begin_right(node: &RenderNode, sec: usize, para: usize, want: FieldMarkerType, cell: &Option<crate::renderer::layout::CellContext>) -> Option<f64> {
                    if let RenderNodeType::TextRun(tr) = &node.node_type {
                        let same_cell = match (&tr.cell_context, cell) {
                            (None, None) => true,
                            (Some(a), Some(b)) => {
                                a.parent_para_index == b.parent_para_index
                                    && a.path.len() == b.path.len()
                                    && a.path.iter().zip(&b.path).all(|(x, y)| {
                                        x.control_index == y.control_index
                                            && x.cell_index == y.cell_index
                                            && x.cell_para_index == y.cell_para_index
                                    })
                            }
                            _ => false,
                        };
                        if tr.section_index == Some(sec) && tr.para_index == Some(para) && same_cell && tr.field_marker == want {
                            return Some(node.bbox.x + node.bbox.width);
                        }
                    }
                    node.children.iter().find_map(|c| begin_right(c, sec, para, want, cell))
                }
                if let Some(x) = begin_right(&tree.root, sec, para, FieldMarkerType::CodeLabel(l, i - 1), &cell) {
                    cx = x;
                }
            }
        }
        // [hwpx-cowork] 2026-12-15 칸·캡션·글상자 안 표지: 글상자 소유 여부(`isTextBox`)까지 일반 칸 적중(cursor_rect.rs:2626)과 같게 싣는다.
        let cell_fields = match &cell {
            Some(ctx) => match ctx.path.first() {
                Some(outer) => {
                    let entries: Vec<String> = ctx
                        .path
                        .iter()
                        .map(|e| format!("{{\"controlIndex\":{},\"cellIndex\":{},\"cellParaIndex\":{}}}", e.control_index, e.cell_index, e.cell_para_index))
                        .collect();
                    let is_tb = self
                        .document
                        .sections
                        .get(sec)
                        .and_then(|s| s.paragraphs.get(ctx.parent_para_index))
                        .and_then(|p| p.controls.get(outer.control_index))
                        .and_then(|control| match control {
                            Control::Shape(shape) => super::super::helpers::get_textbox_at(shape, outer.cell_index),
                            _ => None,
                        })
                        .is_some();
                    let tb_str = if is_tb { ",\"isTextBox\":true" } else { "" };
                    format!(
                        ",\"parentParaIndex\":{},\"controlIndex\":{},\"cellIndex\":{},\"cellParaIndex\":{},\"cellPath\":[{}]{}",
                        ctx.parent_para_index,
                        outer.control_index,
                        outer.cell_index,
                        outer.cell_para_index,
                        entries.join(","),
                        tb_str
                    )
                }
                None => return None,
            },
            None => String::new(),
        };
        // [hwpx-cowork] 2026-12-15 칸 안 표지 클릭 시에도 캐럿 x 를 cellBounds 안으로 맞춘다
        // (`code_gap_caret_at_native` 의 `rect_with_xyh` 와 같은 규칙 — 표지가 칸 폭을 넘어도 적중 캐럿 = 그린 캐럿).
        if let Some(ref ctx) = cell {
            let path: Vec<(usize, usize, usize)> = ctx
                .path
                .iter()
                .map(|e| (e.control_index, e.cell_index, e.cell_para_index))
                .collect();
            let path_json = Self::format_path_json(&path);
            if let Ok(base) = self.get_cursor_rect_by_path_native(sec, ctx.parent_para_index, &path_json, logical) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&base) {
                    if let Some(b) = v.get("cellBounds") {
                        let bx0 = b.get("x").and_then(|z| z.as_f64()).unwrap_or(cx);
                        let bw0 = b.get("w").and_then(|z| z.as_f64()).unwrap_or(0.0).max(0.0);
                        cx = cx.clamp(bx0, bx0 + bw0);
                    }
                }
            }
        }
        // [hwpx-cowork] 2026-12-15 틈 끝(gap >= n)은 codeGap 을 싣지 않는다(snap_hit_to_caret_stop·cursor.ts 와 같은 규약).
        // isCodeLabel:true 를 실어 겹친 떠 있는 개체(선/그림/차트)나 snap 이 조판 부호 표지 클릭을 가로채지 않게 한다.
        let gap_n = target_para.map(|p| p.gap_codes_at(logical).len()).unwrap_or(0);
        let gap_field = if gap < gap_n {
            format!(",\"codeGap\":{}", gap)
        } else {
            String::new()
        };
        Some(format!(
            "{{\"sectionIndex\":{},\"paragraphIndex\":{},\"charOffset\":{}{}{},\"isCodeLabel\":true,\"cursorRect\":{{\"pageIndex\":{},\"x\":{:.1},\"y\":{:.1},\"height\":{:.1}}}}}",
            sec, para, logical, gap_field, cell_fields, page_num, cx, by, bh
        ))
    }
}

// ─── [hwpx-cowork] 틈 가운데 글 넣기 · 칸/캡션 틈 캐럿 (2026-10-30 한/글 실측) ─────────────

impl DocumentCore {
    /// [hwpx-cowork] 캐럿 자리의 조판 부호 틈에 글 넣기 — 한/글처럼 캐럿 앞 부호 뒤·뒤 부호 앞에 들어간다([메모 시작] 뒤·[메모 끝] 앞이면
    /// 메모 안, 틈 끝(gap = 부호 수)이면 모든 부호 뒤 — 메모 끝 뒤·선 뒤). gap 이 없으면 기본 캐럿: 글 붙은 필드 끝이 없는 틈은 틈 끝,
    /// 있으면 보통 넣기(종전). 입력 `{sec,para,cellPath?,charOffset(논리),gap?,text}` → `{"ok":true,"charOffset","gapInsert":bool}`.
    /// 본문·칸·경로 칸 넣기 경로(필드·리플로우)를 그대로 쓴다.
    /// [hwpx-cowork] 2026-12-15 글 넣기(입력·붙여넣기)의 틈 자리 — 캐럿이 틈 자리를 모를 때(None) 보기에 따라 정한다.
    /// 붙여넣기(`paste_internal_native`)도 입력과 같은 자리에 넣어야 해서 `insert_text_at_code_gap_native` 에서 떼어 냈다.
    pub(crate) fn insert_gap_at(&self, t: &CodeTarget, para: &crate::model::paragraph::Paragraph, logical: usize, gap: Option<usize>) -> Option<usize> {
        // [hwpx-cowork] 2026-12-15 조판 부호 보기에서 틈 자리를 모르는 캐럿은 틈 끝(모든 표지 뒤)에 그려진다(`get_cursor_rect_native`·
        // `cell_caret_past_labels`) — 친 글도 틈 끝(n)이다. 예전에는 '틈 자리를 모르면' 갈래(메모 끝이 든 틈 = 보통 넣기로 메모를 늘림,
        // 하이퍼링크 시작이 든 틈 = 링크 밖, 빈 누름틀 = 그 자리 첫 빈 누름틀 안)가 보기와 상관없이 걸려, 캐럿은 [메모 끝]·[하이퍼링크
        // 시작]·[누름틀 끝] 표지 뒤에 그려지는데 글은 그 표지 앞에 들어갔다. 빈 누름틀이 지금 들어가 있는 누름틀(안내문을 눌러 들어감 —
        // `setActiveField`)이면 누름틀 안. 보기를 끄면 표지가 그려지지 않고 폭 없는 멈출 자리가 겹치므로 예전 갈래 그대로.
        use crate::model::code_gaps::GapCodeItem;
        let active = |ci: usize| {
            self.active_field.as_ref().is_some_and(|af| {
                af.section_idx == t.sec
                    && af.para_idx == t.para
                    && af.control_idx == ci
                    && match &af.cell_path {
                        None => t.path.is_empty(),
                        Some(p) => p.as_slice() == t.path.as_slice(),
                    }
            })
        };
        if gap.is_some() {
            return gap;
        }
        let codes = para.gap_codes_at(logical);
        let n = codes.len();
        if let Some((inside, ci)) = para.empty_clickhere_inside_gap(logical) {
            if active(ci) {
                return Some(inside);
            }
        }
        if self.show_control_codes {
            return (n > 0).then_some(n);
        }
        // [hwpx-cowork] 2026-12-15 보기를 끈 편집기 — 필드 끝 표지가 든 틈에서 그 필드에 들어가 있지 않은 캐럿(끝 표지 뒤로 나온 캐럿 —
        // 편집기가 `clearActiveField` 로 알린다)은 틈 끝: 친 글·Tab·붙여넣기가 필드 뒤에 들어간다. 한/글 2022 실측(조판 부호 보기 끔,
        // codes_hangul_all p11 빈 누름틀 뒤 · p12 문서 정보 뒤 · p7 메모 끝 뒤 — 입력·한글 조합·Tab 모두 필드 끝 뒤). 예전에는 보통 넣기의
        // 필드 붙음 규칙으로 빈 누름틀 안·문서 정보 글 끝(필드 안)에 들어갔다. 지금 들어가 있는 필드의 끝이면 예전 그대로(필드 안).
        let ends: Vec<usize> = codes
            .iter()
            .filter_map(|g| match g.item {
                GapCodeItem::FieldEnd(ci) => Some(ci),
                _ => None,
            })
            .collect();
        if !ends.is_empty() && !ends.iter().any(|&ci| active(ci)) {
            return Some(n);
        }
        None
    }

    pub fn insert_text_at_code_gap_native(&mut self, json: &str) -> Result<String, HwpError> {
        let t = CodeTarget::from_json(json)?;
        let logical = json_usize(json, "charOffset")?;
        let gap = crate::document_core::helpers::json_i32(json, "gap").filter(|v| *v >= 0).map(|v| v as usize);
        let text = json_str(json, "text").unwrap_or_default();
        let (plan, text_offset, after_control) = {
            let para = self.code_target_para(&t)?;
            let (k, after) = crate::document_core::helpers::logical_to_text_offset(para, logical);
            let gap = self.insert_gap_at(&t, para, logical, gap);
            (para.code_gap_insert(logical, gap), k, after)
        };
        let gap_insert = plan.is_some();
        crate::model::code_gaps::set_pending_gap_insert(plan);
        let r = if t.path.is_empty() {
            self.insert_text_at_caret_native(t.sec, t.para, text_offset, after_control, &text)
        } else if t.path.len() == 1 {
            let (ci, cell, cpi) = t.path[0];
            self.insert_text_in_cell_native(t.sec, t.para, ci, cell, cpi, text_offset, &text)
        } else {
            self.insert_text_in_cell_by_path(t.sec, t.para, &t.path, text_offset, &text)
        };
        crate::model::code_gaps::set_pending_gap_insert(None);
        r?;
        Ok(format!(
            "{{\"ok\":true,\"charOffset\":{},\"gapInsert\":{}}}",
            logical + text.chars().count(),
            gap_insert
        ))
    }

    /// [hwpx-cowork] 틈 자리 캐럿 사각형 — 본문·표 칸·캡션·글상자 공용. 입력 `{sec,para,cellPath?,charOffset,gap}`.
    /// 틈 자리 뒤 부호 표지의 왼쪽 끝(보기 켬), 그 밖에는 보통 캐럿 사각형. → `{pageIndex,x,y,height}`
    pub fn code_gap_caret_at_native(&self, json: &str) -> Result<String, HwpError> {
        let t = CodeTarget::from_json(json)?;
        let logical = json_usize(json, "charOffset")?;
        let gap = json_usize(json, "gap").unwrap_or(usize::MAX);
        if t.path.is_empty() {
            return self.code_gap_caret_native(t.sec, t.para, logical, gap);
        }
        let path_json = Self::format_path_json(&t.path);
        let base = self.get_cursor_rect_by_path_native(t.sec, t.para, &path_json, logical)?;
        let target = self.code_target_para(&t)?;
        let n = target.gap_codes_at(logical).len();
        if !self.show_control_codes {
            return Ok(base);
        }
        // [hwpx-cowork] 2026-12-15 빈 누름틀 안은 [시작] 표지 바로 뒤(본문 `code_gap_caret_native` 와 같은 규칙)
        let inside_empty = target.gap_is_inside_empty_field(logical, gap.min(n));
        // [hwpx-cowork] 2026-12-15 칸 사각형(cellBounds)은 남긴다 — 편집기가 칸 밖으로 넘친 캐럿을 칸 안에 그린다
        Ok(match self.cell_code_label_rect(t.para, &t.path, logical, gap.min(n), n, inside_empty, &base) {
            Some((x, y, h)) => rect_with_xyh(&base, x, y, h),
            None => base,
        })
    }

    /// [hwpx-cowork] 2026-12-15 표 칸·캡션·글상자 문단의 기본 캐럿(틈 끝)도 본문(`get_cursor_rect_native`)처럼
    /// 그 자리 틈 부호 표지와 앞 칸 뒤 표지의 오른쪽에 둔다(조판 부호 보기 켬일 때만).
    /// 칸 안 틈 끝 캐럿이 표지 왼쪽에 그려져, 캐럿 오른쪽에 보이는 [책갈피] 가 Backspace 로 지워지던 어긋남.
    pub(crate) fn cell_caret_past_labels(
        &self,
        para: usize,
        path: &[(usize, usize, usize)],
        logical: usize,
        base: String,
    ) -> String {
        if !self.show_control_codes || path.is_empty() {
            return base;
        }
        match self.cell_code_label_rect(para, path, logical, usize::MAX, 0, false, &base) {
            Some((x, _, _)) => rect_with_x(&base, x),
            None => base,
        }
    }

    /// `cell_caret_past_labels` 의 경로 JSON 판(getCursorRectByPath·Near)
    pub(crate) fn cell_caret_past_labels_by_path(&self, para: usize, path_json: &str, logical: usize, base: String) -> String {
        if !self.show_control_codes {
            return base;
        }
        match Self::parse_cell_path(path_json) {
            Ok(path) => self.cell_caret_past_labels(para, &path, logical, base),
            Err(_) => base,
        }
    }

    /// 칸 문단(para·path)의 자리 logical 에서 틈 gap(<n) = 그 부호 표지의 (왼쪽 x, y, height),
    /// gap ≥ n(틈 끝) = 그 자리 틈 부호 표지와 앞 칸 뒤 표지의 오른쪽 끝(보통 캐럿보다 오른쪽일 때만).
    /// [hwpx-cowork] 2026-12-15 칸 안에서 표지가 다음 줄로 줄바꿈된 경우에도 gap < n 표지를 찾아 (x, y, h)를 반환한다.
    fn cell_code_label_rect(
        &self,
        para: usize,
        path: &[(usize, usize, usize)],
        logical: usize,
        gap: usize,
        n: usize,
        inside_empty: bool,
        base: &str,
    ) -> Option<(f64, f64, f64)> {
        use crate::renderer::render_tree::{FieldMarkerType, RenderNode, RenderNodeType, TextRunNode};
        let page = crate::document_core::helpers::json_u32(base, "pageIndex")?;
        let y = crate::document_core::helpers::json_f64(base, "y")?;
        let h = crate::document_core::helpers::json_f64(base, "height").unwrap_or(16.0);
        let base_x = crate::document_core::helpers::json_f64(base, "x")?;
        let tree = self.build_page_tree_cached(page).ok()?;
        let same_cell = |tr: &TextRunNode| {
            tr.cell_context.as_ref().is_some_and(|ctx| {
                ctx.parent_para_index == para
                    && ctx.path.len() == path.len()
                    && ctx.path.iter().zip(path.iter()).all(|(e, &(ci, cell, cpi))| {
                        e.control_index == ci && e.cell_index == cell && e.cell_para_index == cpi
                    })
            })
        };
        fn walk<'a>(node: &'a RenderNode, out: &mut Vec<(&'a TextRunNode, f64, f64, f64, f64)>) {
            if let RenderNodeType::TextRun(tr) = &node.node_type {
                if matches!(tr.field_marker, FieldMarkerType::CodeLabel(..) | FieldMarkerType::SlotLabel(_)) {
                    out.push((tr, node.bbox.x, node.bbox.y, node.bbox.width, node.bbox.height));
                }
            }
            for c in &node.children {
                walk(c, out);
            }
        }
        let mut labels = Vec::new();
        walk(&tree.root, &mut labels);
        let mid = y + h / 2.0;
        let all_mine: Vec<_> = labels.into_iter().filter(|(tr, ..)| same_cell(tr)).collect();
        let on_line = |ly: f64, lh: f64| mid >= ly - 1.0 && mid <= ly + lh + 1.0;
        if inside_empty {
            let want = FieldMarkerType::CodeLabel(logical, gap - 1);
            all_mine
                .iter()
                .find(|(tr, _, ly, _, lh)| tr.field_marker == want && on_line(*ly, *lh))
                .or_else(|| all_mine.iter().find(|(tr, ..)| tr.field_marker == want))
                .map(|l| (l.1 + l.3, l.2, l.4))
        } else if gap < n {
            let want = FieldMarkerType::CodeLabel(logical, gap);
            all_mine
                .iter()
                .find(|(tr, _, ly, _, lh)| tr.field_marker == want && on_line(*ly, *lh))
                .or_else(|| all_mine.iter().find(|(tr, ..)| tr.field_marker == want))
                .map(|l| (l.1, l.2, l.4))
        } else {
            all_mine
                .iter()
                .filter(|(tr, _, ly, _, lh)| {
                    on_line(*ly, *lh)
                        && match tr.field_marker {
                            FieldMarkerType::CodeLabel(l, _) => l == logical,
                            FieldMarkerType::SlotLabel(l) => l + 1 == logical,
                            _ => false,
                        }
                })
                .map(|l| l.1 + l.3)
                .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))))
                .filter(|r| *r > base_x + 0.5)
                .map(|r| (r, y, h))
        }
    }
}

/// [hwpx-cowork] 2026-12-15 캐럿 사각형 JSON 의 x(와 선택적으로 y·height)를 바꾼다.
/// 칸 사각형(cellBounds)이 있으면 칸 캐럿과 같게 x 를 칸 안으로 줄이고 넘침(cellOverflowed)을 적는다.
fn rect_with_xyh(base: &str, x: f64, y: f64, h: f64) -> String {
    let Ok(mut v) = serde_json::from_str::<serde_json::Value>(base) else { return base.to_string() };
    let Some(obj) = v.as_object_mut() else { return base.to_string() };
    let mut nx = x;
    if let Some(b) = obj.get("cellBounds") {
        let bx = b.get("x").and_then(|z| z.as_f64()).unwrap_or(x);
        let bw = b.get("w").and_then(|z| z.as_f64()).unwrap_or(0.0).max(0.0);
        nx = x.clamp(bx, bx + bw);
        if (x - nx).abs() > 0.01 {
            obj.insert("cellOverflowed".into(), serde_json::Value::Bool(true));
        }
    }
    obj.insert("x".into(), serde_json::json!((nx * 10.0).round() / 10.0));
    if h > 0.5 {
        obj.insert("y".into(), serde_json::json!((y * 10.0).round() / 10.0));
        obj.insert("height".into(), serde_json::json!((h * 10.0).round() / 10.0));
    }
    serde_json::to_string(&v).unwrap_or_else(|_| base.to_string())
}

fn rect_with_x(base: &str, x: f64) -> String {
    rect_with_xyh(base, x, 0.0, 0.0)
}

// ─── [hwpx-cowork] 2026-12-03 캡션 번호 넣기(한/글 빠른 메뉴 캡션 > 캡션 번호 넣기, 메뉴 대조 감사 picture.md '없음') ───
//
// 캡션 안 캐럿 자리에 그 개체의 번호 종류(그림·표·수식) 자동 번호(`atno`) 하나를 끼운다. 꼴은 새 캡션
// (`object_ops::common::fill_new_caption_paragraph` — 한/글 캡션 넣기와 같은 꼴)·쪽 번호 넣기(`insert_auto_number_at_cursor`)와
// 같다: 자리표 글자 한 칸 + 컨트롤 몫 일곱 = 8칸. 번호는 열 때와 같은 셈(`assign_caption_auto_numbers`)으로 다시 매긴다.
// 대상 JSON 은 조판 부호와 같다(`{"sec","para","cellPath":[…],"charOffset"}` — 경로 끝 항목이 캡션을 가진 개체, 표 캡션은 cellIndex 65534).
impl DocumentCore {
    pub fn insert_caption_number_native(&mut self, json: &str) -> Result<String, HwpError> {
        use crate::model::control::AutoNumber;
        use crate::model::shape::ObjectNumberingType as N;
        let t = CodeTarget::from_json(json)?;
        let Some(&(owner_ci, owner_cell, _)) = t.path.last() else {
            return Err(HwpError::InvalidField("캡션 안이 아닙니다".into()));
        };
        let numbering = {
            let owner_para: &crate::model::paragraph::Paragraph = if t.path.len() == 1 {
                self.document
                    .sections
                    .get(t.sec)
                    .and_then(|s| s.paragraphs.get(t.para))
                    .ok_or_else(|| HwpError::RenderError(format!("문단 {}/{} 없음", t.sec, t.para)))?
            } else {
                &*self.get_cell_paragraph_mut_by_path(t.sec, t.para, &t.path[..t.path.len() - 1])?
            };
            match owner_para.controls.get(owner_ci) {
                Some(Control::Table(tb)) if owner_cell == 65534 && tb.caption.is_some() => tb.common.numbering_type,
                Some(Control::Picture(p)) if p.caption.is_some() => p.common.numbering_type,
                _ => return Err(HwpError::InvalidField("캡션 안이 아닙니다".into())),
            }
        };
        let number_type = match numbering {
            N::Picture => AutoNumberType::Picture,
            N::Table => AutoNumberType::Table,
            N::Equation => AutoNumberType::Equation,
            N::None => return Err(HwpError::InvalidField("이 개체는 번호 종류가 없습니다(개체 속성 > 번호 종류)".into())),
        };
        let char_offset = json_usize(json, "charOffset")?;
        let caret = {
            let para = self.code_target_para_mut(&t)?;
            let char_idx = char_offset.min(para.text.chars().count());
            // 컨트롤은 글자 차례대로 — 앞선 컨트롤 수가 끼울 자리다(쪽 번호 넣기와 같다).
            let control_index = para.control_text_positions().iter().filter(|p| **p < char_idx).count();
            para.align_ctrl_data_records();
            para.insert_text_at(char_idx, " ");
            para.controls.insert(control_index, Control::AutoNumber(AutoNumber { number_type, ..Default::default() }));
            para.ctrl_data_records.insert(control_index, None);
            para.char_count += 7; // 글자 한 칸은 insert_text_at 이 셌다 — 컨트롤 몫 일곱(합 8칸)
            para.control_mask |= 1u32 << 0x0012;
            para.has_para_text = true;
            char_idx + 1
        };
        self.after_code_edit(&t, true);
        self.paginate_if_needed();
        Ok(crate::document_core::helpers::json_ok_with(&format!("\"charOffset\":{}", caret)))
    }
}

// ─── [hwpx-cowork] 누른 자리 → 가장 가까운 캐럿 멈출 자리 (2026-12-15 사용자 보고) ─────────────

/// 본문 적중 꼴(구역·문단·자리·틈·캐럿 사각형뿐)인가 — 칸·글상자·각주·개체 적중은 맞추지 않는다
fn plain_body_hit(raw: &str) -> bool {
    const KEYS: [&str; 9] = ["sectionIndex", "paragraphIndex", "charOffset", "codeGap", "cursorRect", "pageIndex", "x", "y", "height"];
    hit_has_only_keys(raw, &KEYS)
}

/// [hwpx-cowork] 2026-12-15 표 칸·글상자 문단 적중(머리말·각주 등 다른 갈래 표지가 없는 것)인가
fn plain_cell_hit(raw: &str) -> bool {
    const KEYS: [&str; 15] = [
        "sectionIndex", "paragraphIndex", "charOffset", "codeGap", "cursorRect", "pageIndex", "x", "y", "height",
        "parentParaIndex", "controlIndex", "cellIndex", "cellParaIndex", "cellPath", "isTextBox",
    ];
    raw.contains("\"cellPath\"") && hit_has_only_keys(raw, &KEYS)
}

fn hit_has_only_keys(raw: &str, keys: &[&str]) -> bool {
    if !raw.contains("\"cursorRect\"") {
        return false;
    }
    let b = raw.as_bytes();
    let mut i = 0;
    while let Some(p) = raw[i..].find('"') {
        let s = i + p + 1;
        let Some(q) = raw[s..].find('"') else { return false };
        let key = &raw[s..s + q];
        let after = s + q + 1;
        if after < b.len() && b[after] == b':' && !keys.contains(&key) {
            return false;
        }
        i = after;
    }
    true
}

impl DocumentCore {
    /// [hwpx-cowork] 2026-12-15 표 칸 문단 적중도 본문(`snap_hit_to_caret_stop`)처럼 그 줄의 캐럿 멈출 자리 가운데 누른 x 에 가장 가까운
    /// 자리로 맞춘다 — 칸 문단에 조판 부호가 있을 때만(없으면 적중 그대로). 오른쪽 맞춘 칸 문단([메모 시작][메모 끝] 만 든 빈 줄 등)의
    /// 왼쪽을 누르면 틈 끝(모든 표지 뒤)으로 가던 것: 줄 머리 멈출 자리는 [메모 시작] 앞이다.
    fn snap_cell_hit_to_caret_stop(&self, x: f64, raw: String) -> String {
        use crate::document_core::helpers::{json_f64, json_i32, json_u32};
        if !plain_cell_hit(&raw) {
            return raw;
        }
        let (Some(sec), Some(ppi), Some(off)) = (json_u32(&raw, "sectionIndex"), json_u32(&raw, "parentParaIndex"), json_u32(&raw, "charOffset")) else {
            return raw;
        };
        let Some(path_arr) = json_array(&raw, "cellPath") else { return raw };
        let Ok(path) = Self::parse_cell_path(&path_arr) else { return raw };
        let t = CodeTarget { sec: sec as usize, para: ppi as usize, path };
        let Ok(para) = self.code_target_para(&t) else { return raw };
        let all_codes = para.gap_codes();
        if all_codes.is_empty() {
            return raw;
        }
        let off = off as usize;
        let (Some(rx), Some(ry), Some(rh)) = (json_f64(&raw, "x"), json_f64(&raw, "y"), json_f64(&raw, "height")) else {
            return raw;
        };
        let rpage = json_u32(&raw, "pageIndex").unwrap_or(0);
        let codes_on = self.show_control_codes;
        let caret = |o: usize, b: usize| -> Option<(f64, f64, f64)> {
            let json = format!("{{\"sec\":{},\"para\":{},\"cellPath\":{},\"charOffset\":{},\"gap\":{}}}", t.sec, t.para, path_arr, o, b);
            let r = self.code_gap_caret_at_native(&json).ok()?;
            // 칸 캐럿 JSON 은 앞에 칸 사각형(cellBounds {x,y,w,h})을 실을 수 있다 — 글 찾기(json_f64)는 그 x 를 먼저 읽으므로 짜임으로 읽는다
            let v: serde_json::Value = serde_json::from_str(&r).ok()?;
            if v.get("pageIndex").and_then(|p| p.as_u64()).map(|p| p as u32).unwrap_or(rpage) != rpage {
                return None;
            }
            Some((v.get("x")?.as_f64()?, v.get("y")?.as_f64()?, v.get("height")?.as_f64()?))
        };
        let raw_n = para.gap_codes_at(off).len();
        let raw_gap = json_i32(&raw, "codeGap").filter(|v| *v >= 0).map(|v| v as usize).filter(|g| *g < raw_n);
        let raw_x = caret(off, raw_gap.unwrap_or(raw_n))
            .filter(|(_, cy, ch)| *cy < ry + rh - 0.5 && cy + ch > ry + 0.5)
            .map(|(cx, _, _)| cx)
            .unwrap_or(rx);
        let mut cands: Vec<(usize, Option<usize>, f64, f64, f64)> = vec![(off, raw_gap, raw_x, ry, rh)];
        let len = crate::document_core::helpers::navigable_text_len(para);
        let mut offsets: Vec<usize> = (off.saturating_sub(1)..=(off + 1).min(len)).collect();
        offsets.extend(all_codes.iter().map(|g| g.logical));
        offsets.push(0);
        offsets.push(len);
        offsets.sort_unstable();
        offsets.dedup();
        for o in offsets {
            let codes: Vec<&crate::model::code_gaps::GapCode> = all_codes.iter().filter(|g| g.logical == o).collect();
            let n = codes.len();
            for b in 0..=n {
                if !(codes_on || b == n || !codes[b].hidden) {
                    continue;
                }
                let Some((cx, cy, ch)) = caret(o, b) else { continue };
                cands.push((o, if b == n { None } else { Some(b) }, cx, cy, ch));
            }
        }
        let same_line = |c: &(usize, Option<usize>, f64, f64, f64)| c.3 < ry + rh - 0.5 && c.3 + c.4 > ry + 0.5;
        let mut best = 0usize;
        for (i, c) in cands.iter().enumerate().skip(1) {
            if same_line(c) && (c.2 - x).abs() + 0.05 < (cands[best].2 - x).abs() {
                best = i;
            }
        }
        if best == 0 && (raw_x - rx).abs() < 0.05 {
            return raw;
        }
        let (o, g, cx, cy, ch) = cands[best];
        let gap = g.map(|g| format!(",\"codeGap\":{}", g)).unwrap_or_default();
        let (Some(pi), Some(ci), Some(cell), Some(cpi)) = (
            json_u32(&raw, "paragraphIndex"),
            json_u32(&raw, "controlIndex"),
            json_u32(&raw, "cellIndex"),
            json_u32(&raw, "cellParaIndex"),
        ) else {
            return raw;
        };
        let tb_str = if raw.contains("\"isTextBox\":true") { ",\"isTextBox\":true" } else { "" };
        format!(
            "{{\"sectionIndex\":{},\"paragraphIndex\":{},\"charOffset\":{}{},\"parentParaIndex\":{},\"controlIndex\":{},\"cellIndex\":{},\"cellParaIndex\":{},\"cellPath\":{}{},\"cursorRect\":{{\"pageIndex\":{},\"x\":{:.1},\"y\":{:.1},\"height\":{:.1}}}}}",
            sec, pi, o, gap, ppi, ci, cell, cpi, path_arr, tb_str, rpage, cx, cy, ch
        )
    }

    /// [hwpx-cowork] 2026-12-15 사용자 보고 — 첫 줄([쪽 번호 위치][머리말] + 글 + 글자처럼 표)에서 누른 자리와 캐럿·편집 자리가 달랐다:
    /// 조판 부호 보기에서 줄 왼쪽 여백·앞 글자의 뒤쪽 반을 누르면 틈 끝(모든 표지 뒤)으로 가 Backspace 가 [머리말] 을 묻고,
    /// 글자처럼 표 왼쪽 빈 곳을 누르면 표 뒤로 갔다. 본문 적중을 그 줄의 캐럿 멈출 자리 가운데 누른 x 에 가장 가까운 자리로 맞춘다 —
    /// 멈출 자리 = 적중 자리와 앞뒤 한 자리(글자처럼 개체 앞뒤)의 조판 부호 틈(보기 켬: 모든 자리, 끔: 틈 끝과 늘 보이는 부호 앞 —
    /// 편집기 cursor.ts codeGapStops 와 같은 규칙), 같은 줄 = 적중 캐럿 사각형과 세로로 겹치는 자리. 틈 자리가 부호 수 이상이면 틈 끝(없앰).
    /// 한/글 2022 는 누른 x 에서 가장 가까운 캐럿 자리에 선다(표지 앞쪽 반 = 표지 앞 — 2026-10-30 실측 codes_view.test.mjs).
    pub(crate) fn snap_hit_to_caret_stop(&self, page: u32, x: f64, _y: f64, raw: String) -> String {
        use crate::document_core::helpers::{json_f64, json_i32, json_u32, navigable_text_len};
        // [hwpx-cowork] 2026-12-15 code_label_hit 가 직접 맞춘 조판 부호 표지 적중(이미 틈 끝 정규화·빈 누름틀 규칙 반영)은
        // 거리 기반 snap 으로 덮어쓰지 않는다.
        if raw.contains("\"isCodeLabel\":true") {
            return raw;
        }
        if !plain_body_hit(&raw) {
            return self.snap_cell_hit_to_caret_stop(x, raw);
        }
        let (Some(sec), Some(pi), Some(off)) = (json_u32(&raw, "sectionIndex"), json_u32(&raw, "paragraphIndex"), json_u32(&raw, "charOffset")) else {
            return raw;
        };
        let (sec, pi, off) = (sec as usize, pi as usize, off as usize);
        let Some(para) = self.document.sections.get(sec).and_then(|s| s.paragraphs.get(pi)) else {
            return raw;
        };
        let (Some(rx), Some(ry), Some(rh)) = (json_f64(&raw, "x"), json_f64(&raw, "y"), json_f64(&raw, "height")) else {
            return raw;
        };
        let rpage = json_u32(&raw, "pageIndex").unwrap_or(page);
        let raw_gap = json_i32(&raw, "codeGap").filter(|v| *v >= 0).map(|v| v as usize);
        let raw_n = para.gap_codes_at(off).len();
        let raw_gap_ok = raw_gap.filter(|g| *g < raw_n);
        let len = navigable_text_len(para);
        let codes_on = self.show_control_codes;
        let rect_of = |s: &str| -> Option<(f64, f64, f64)> {
            if json_u32(s, "pageIndex").unwrap_or(rpage) != rpage {
                return None;
            }
            Some((json_f64(s, "x")?, json_f64(s, "y")?, json_f64(s, "height")?))
        };
        // 적중의 x 는 그 자리의 캐럿 사각형으로 다시 잰다 — 적중 사각형이 표지 앞(틈 머리)을 가리키면서 틈 자리를 싣지 않는 일이
        // 있다(틈 끝 캐럿은 표지 뒤). 다른 줄이면(줄 끝·다음 줄 머리가 같은 자리) 적중 사각형 그대로.
        let raw_rect = match raw_gap_ok {
            Some(b) => self.code_gap_caret_native(sec, pi, off, b),
            None => self.get_cursor_rect_native(sec, pi, off),
        };
        let raw_x = raw_rect
            .ok()
            .as_deref()
            .and_then(rect_of)
            .filter(|(_, cy, ch)| *cy < ry + rh - 0.5 && cy + ch > ry + 0.5)
            .map(|(cx, _, _)| cx)
            .unwrap_or(rx);
        // (자리, 틈, x, y, 높이) — 맨 앞이 적중 그대로(같은 거리면 적중을 남긴다)
        let mut cands: Vec<(usize, Option<usize>, f64, f64, f64)> = vec![(off, raw_gap_ok, raw_x, ry, rh)];
        // 살필 자리: 문단의 모든 자리(긴 문단은 적중 앞뒤 한 자리 + 부호가 든 자리 + 문단 끝)
        let offsets: Vec<usize> = if len <= 600 {
            (0..=len).collect()
        } else {
            let mut v: Vec<usize> = (off.saturating_sub(1)..=(off + 1).min(len)).collect();
            v.extend(para.gap_codes().iter().map(|g| g.logical));
            v.push(len);
            v.sort_unstable();
            v.dedup();
            v
        };
        let all_codes = para.gap_codes();
        for o in offsets {
            let codes: Vec<&crate::model::code_gaps::GapCode> = all_codes.iter().filter(|g| g.logical == o).collect();
            let n = codes.len();
            for b in 0..=n {
                if !(codes_on || b == n || !codes[b].hidden) {
                    continue;
                }
                let rect = if b == n { self.get_cursor_rect_native(sec, pi, o) } else { self.code_gap_caret_native(sec, pi, o, b) };
                let Some((cx, cy, ch)) = rect.ok().as_deref().and_then(rect_of) else { continue };
                cands.push((o, if b == n { None } else { Some(b) }, cx, cy, ch));
            }
        }
        let same_line = |c: &(usize, Option<usize>, f64, f64, f64)| c.3 < ry + rh - 0.5 && c.3 + c.4 > ry + 0.5;
        let mut best = 0usize;
        for (i, c) in cands.iter().enumerate().skip(1) {
            if same_line(c) && (c.2 - x).abs() + 0.05 < (cands[best].2 - x).abs() {
                best = i;
            }
        }
        if best == 0 && raw_gap == raw_gap_ok && (raw_x - rx).abs() < 0.05 {
            return raw;
        }
        let (o, g, cx, cy, ch) = cands[best];
        let gap = g.map(|g| format!(",\"codeGap\":{}", g)).unwrap_or_default();
        format!(
            "{{\"sectionIndex\":{},\"paragraphIndex\":{},\"charOffset\":{}{},\"cursorRect\":{{\"pageIndex\":{},\"x\":{:.1},\"y\":{:.1},\"height\":{:.1}}}}}",
            sec, pi, o, gap, rpage, cx, cy, ch
        )
    }
}
