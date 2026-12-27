//! [hwpx-cowork] 글상자 높이 자동 늘림 — 한/글 2022 실측 규칙을 문서 조판 준비 때 한 번 적용한다.
//!
//! 한/글은 글이 넘치는 글상자(사각형 그리기 개체 + 글상자)를 크기 고정(`sz protect`)이 꺼져 있으면
//! **아래로 늘려** 그린다(2026-11-03 조판 회귀 M·A 묶음):
//!
//! ```text
//!   높이 = max(지정 높이, 위 안 여백 + 마지막 줄 vpos + 그 줄 높이 + 아래 안 여백)
//! ```
//!
//! * 6000HU 글상자, 안 여백 283, 4줄(마지막 줄 vpos 5940, 높이 1100) → 7606HU. 안 여백 0 → 7040. 글 두 배 → 13546.
//! * `protect="1"` 이면 늘리지 않는다. 글이 짧아도 줄이지 않는다(지정 높이 유지). 세로 가운데 정렬도 같다.
//! * 한/글 재저장본은 `sz height` 를 지정 높이(6000) 그대로 두고 `curSz height="7606"`·`scaMatrix e5` 에
//!   늘어난 값을 적는다. 이 단계는 저장 줄(또는 저장 줄이 없으면 엔진 줄 나눔)로 높이를 **다시 계산해 설정**하므로
//!   재저장본에서도 두 번 늘지 않는다.
//!
//! 개체 높이(`common.height`)를 읽는 조판 경로가 수백 곳이라, 쪽 나눔 전에 IR 의 높이 값을 갱신한다.
//! 저장 때는 `CommonObjAttr::auto_grow_base_height` 로 지정 높이를 되살려 `hp:sz` 에 쓴다(한/글과 같게).

use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::document::Document;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::shape::{RectangleShape, ShapeObject};
use crate::renderer::composer::{reflow_line_segs, ParagraphBox};
use crate::renderer::list_layout::{
    cell_line_grid, is_linked, keeps_stored_lines, lay_linked_boxes, lay_text_box, linked_box_overflow, ListCx, ListMemo,
};
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::{hwpunit_to_px, px_to_hwpunit};

impl DocumentCore {
    /// [hwpx-cowork] 2026-11-04 글상자 안 문단의 저장 줄(lineseg)을 버린다 — 한/글 2022 는 HWPX 를 열 때
    /// 글상자(drawText) 안 저장 줄을 믿지 않고 다시 조판한다(변수 검정 글상자 b156~b161·b164·c186·c187·h201:
    /// 줄 1개만·6줄·vertpos 5000·줄 높이 4000·폭 40000 으로 바꿔도 한/글은 같은 2줄로 그리고 재저장 때 고쳐 적음).
    /// 엔진은 그 값을 그대로 써서 글이 잘리거나 늘어났다. 저장 줄 없는 글상자(생성 문서)와 같은 경로(그릴 때
    /// 조판)로 보낸다. 세로쓰기 글상자는 규칙을 재지 않았으므로 그대로 둔다.
    #[allow(dead_code)] // 아직 켜지 않음 — document.rs 의 주석(실문서A 표지 글상자) 참고
    pub(crate) fn drop_textbox_stored_linesegs(document: &mut Document) {
        for section in &mut document.sections {
            drop_tb_segs_in_paragraphs(&mut section.paragraphs, false);
            for master in &mut section.section_def.master_pages {
                drop_tb_segs_in_paragraphs(&mut master.paragraphs, false);
            }
        }
    }

    /// 문서의 모든 글상자(본문·표 칸·머리말·꼬리말·각주·미주·바탕쪽·글상자 안)에 자동 늘림을 적용한다.
    ///
    /// [hwpx-cowork] 2026-12-26 표가 든 글상자의 높이는 새 고리로 짠 목록의 사용 높이에서 낸다 — 적힌 높이보다 자란 표를 세고, 그리기와
    /// 같은 함수(`lay_text_box`)라 둘이 어긋나지 않는다.
    pub(crate) fn grow_overflowing_textboxes(
        document: &mut Document,
        styles: &ResolvedStyleSet,
        dpi: f64,
        memo: Option<&ListMemo>,
    ) {
        let hwpx = document.layout_profile().hwpx_container();
        let stored_lines = keeps_stored_lines(&document.doc_info);
        let lists = styles.for_lists();
        for section in &mut document.sections {
            // [hwpx-cowork] X1: 구역 줄 격자 공급의 실제 구역 걸음을 글상자 목록 측정에 전달한다.
            let grid = if hwpx {
                crate::renderer::typeset::paragraph::grid::section_line_grid(&section.section_def)
            } else {
                0
            };
            let refs = RelRefs::of(&section.section_def.page_def, grid);
            let _tabs = lists.section_tab_scope(section.section_def.default_tab_spacing, dpi);
            let cx = ListCx {
                styles: &lists,
                dpi,
                line_grid: cell_line_grid(&section.paragraphs),
                space_columns: i32::from(section.section_def.column_spacing),
                stored_lines,
                memo,
                depth: 0,
            };
            let boxes = Boxes { cx: &cx, framed: true };
            grow_in_paragraphs(&mut section.paragraphs, styles, dpi, refs, boxes);
            // [hwpx-cowork] 2026-12-26 연결된 글상자는 사슬째 짜야 높이를 안다(마지막 상자만 자란다). 안에 든 글상자가 다 자란 뒤에 짠다.
            let linked = lay_linked_boxes(&cx, &section.paragraphs);
            for ((para, control), share) in linked {
                let Some(Control::Shape(shape)) = section.paragraphs[para].controls.get_mut(control) else { continue };
                let ShapeObject::Rectangle(rect) = shape.as_mut() else { continue };
                if let Some(text) = &mut rect.drawing.text_box {
                    text.linked_height = Some(share.needed());
                }
                grow_rectangle(rect, styles, dpi, refs, boxes);
            }
            for master in &mut section.section_def.master_pages {
                grow_in_paragraphs(&mut master.paragraphs, styles, dpi, refs, boxes);
            }
        }
    }
}

/// [hwpx-cowork] 2026-12-26 표가 든 글상자를 새 고리로 짤 문맥.
#[derive(Clone, Copy)]
struct Boxes<'a> {
    cx: &'a ListCx<'a>,
    /// 본문이 놓는 개체를 그리기가 쪽 개체로 놓을 수 있는 자리인가(`lay_text_box`). 표의 칸 안에서는 아니다.
    framed: bool,
}

fn grow_in_paragraphs(paragraphs: &mut [Paragraph], styles: &ResolvedStyleSet, dpi: f64, refs: RelRefs, boxes: Boxes<'_>) {
    // 칸·캡션·주석 안의 글상자는 본문이 놓는 개체의 자리를 모른다.
    let inner = Boxes { framed: false, ..boxes };
    for para in paragraphs {
        for ctrl in &mut para.controls {
            match ctrl {
                Control::Shape(shape) => {
                    // 묶음 자식은 묶음 배율이 얽혀 규칙을 확인하지 않았으므로 건드리지 않는다.
                    if let ShapeObject::Rectangle(rect) = shape.as_mut() {
                        if let Some(tb) = rect.drawing.text_box.as_mut() {
                            grow_in_paragraphs(&mut tb.paragraphs, styles, dpi, refs, boxes);
                        }
                        // [hwpx-cowork] 캡션 안 글상자도 같은 규칙(조판 회귀 A 캡션: 한/글 7606).
                        if let Some(cap) = rect.drawing.caption.as_mut() {
                            grow_in_paragraphs(&mut cap.paragraphs, styles, dpi, refs, inner);
                        }
                        grow_rectangle(rect, styles, dpi, refs, boxes);
                    }
                }
                Control::Table(table) => {
                    for cell in &mut table.cells {
                        grow_in_paragraphs(&mut cell.paragraphs, styles, dpi, refs, inner);
                    }
                    // [hwpx-cowork] 표 캡션 안 글상자 — 캡션 높이·뒤 문단이 늘어난 높이를 따른다.
                    if let Some(cap) = table.caption.as_mut() {
                        grow_in_paragraphs(&mut cap.paragraphs, styles, dpi, refs, inner);
                    }
                }
                Control::Picture(pic) => {
                    if let Some(cap) = pic.caption.as_mut() {
                        grow_in_paragraphs(&mut cap.paragraphs, styles, dpi, refs, inner);
                    }
                }
                Control::Header(h) => grow_in_paragraphs(&mut h.paragraphs, styles, dpi, refs, boxes),
                Control::Footer(f) => grow_in_paragraphs(&mut f.paragraphs, styles, dpi, refs, boxes),
                Control::Footnote(n) => grow_in_paragraphs(&mut n.paragraphs, styles, dpi, refs, inner),
                Control::Endnote(n) => grow_in_paragraphs(&mut n.paragraphs, styles, dpi, refs, inner),
                _ => {}
            }
        }
    }
}

/// `inside_tb` = 이 문단들이 글상자 안 문단인가(그러면 저장 줄을 비운다).
fn drop_tb_segs_in_paragraphs(paragraphs: &mut [Paragraph], inside_tb: bool) {
    for para in paragraphs {
        if inside_tb {
            para.line_segs.clear();
        }
        for ctrl in &mut para.controls {
            match ctrl {
                Control::Shape(shape) => drop_tb_segs_in_shape(shape.as_mut()),
                Control::Table(table) => {
                    for cell in &mut table.cells {
                        drop_tb_segs_in_paragraphs(&mut cell.paragraphs, false);
                    }
                }
                Control::Header(h) => drop_tb_segs_in_paragraphs(&mut h.paragraphs, false),
                Control::Footer(f) => drop_tb_segs_in_paragraphs(&mut f.paragraphs, false),
                Control::Footnote(n) => drop_tb_segs_in_paragraphs(&mut n.paragraphs, false),
                Control::Endnote(n) => drop_tb_segs_in_paragraphs(&mut n.paragraphs, false),
                _ => {}
            }
        }
    }
}

fn drop_tb_segs_in_shape(shape: &mut ShapeObject) {
    if let ShapeObject::Group(g) = shape {
        for child in &mut g.children {
            drop_tb_segs_in_shape(child);
        }
        return;
    }
    if let Some(tb) = shape.drawing_mut().and_then(|d| d.text_box.as_mut()) {
        let vertical = tb.list_attr & 0x07 != 0 || tb.vertical_all;
        drop_tb_segs_in_paragraphs(&mut tb.paragraphs, !vertical);
    }
}

/// 상대 크기 기준 길이(HU): 종이·쪽(본문) 폭·높이. 단·문단 기준 폭은 본문 폭으로 근사.
#[derive(Clone, Copy)]
struct RelRefs {
    paper_w: f64,
    paper_h: f64,
    body_w: f64,
    body_h: f64,
    line_grid: i32,
}

impl RelRefs {
    fn of(pd: &crate::model::page::PageDef, line_grid: i32) -> Self {
        let paper_w = pd.width as f64;
        let paper_h = pd.height as f64;
        let body_w = paper_w - pd.margin_left as f64 - pd.margin_right as f64 - pd.margin_gutter as f64;
        let body_h = paper_h
            - pd.margin_top as f64
            - pd.margin_bottom as f64
            - pd.margin_header as f64
            - pd.margin_footer as f64;
        Self { paper_w, paper_h, body_w: body_w.max(0.0), body_h: body_h.max(0.0), line_grid }
    }
    fn width_hu(&self, c: crate::model::shape::SizeCriterion, v: u32) -> u32 {
        use crate::model::shape::SizeCriterion as C;
        match c {
            C::Absolute => v,
            C::Paper => (self.paper_w * v as f64 / 10000.0).round() as u32,
            C::Page | C::Column | C::Para => (self.body_w * v as f64 / 10000.0).round() as u32,
        }
    }
    fn height_hu(&self, c: crate::model::shape::SizeCriterion, v: u32) -> u32 {
        use crate::model::shape::SizeCriterion as C;
        match c {
            C::Paper => (self.paper_h * v as f64 / 10000.0).round() as u32,
            C::Page => (self.body_h * v as f64 / 10000.0).round() as u32,
            _ => v,
        }
    }
}

fn usable_segs(para: &Paragraph) -> bool {
    !para.line_segs.is_empty()
        && !(para.line_segs.len() == 1 && para.line_segs[0].is_missing_lineseg_placeholder())
        && para.line_segs.iter().any(|s| s.line_height > 0)
}

fn grow_rectangle(rect: &mut RectangleShape, styles: &ResolvedStyleSet, dpi: f64, refs: RelRefs, boxes: Boxes<'_>) {
    // 편집으로 글이 줄거나 크기 고정을 켜면 보관한 지정 높이로 되돌린다(늘림은 늘 지정 높이 기준).
    let Some(needed) = needed_textbox_height(rect, styles, dpi, refs, boxes) else {
        restore_base_height(rect);
        return;
    };
    let base = rect.common.auto_grow_base_height.unwrap_or(rect.common.height);
    // [hwpx-cowork] 2026-11-04 상대 높이(1/100 %)는 실제 길이로 견준다. 늘린 높이는 HU 라서
    // 렌더(`resolve_object_size`)는 `auto_grow_base_height` 가 있으면 높이를 절대값으로 읽는다
    // — 종전엔 늘린 3646HU 를 다시 % 로 읽어 30698 로 그렸다(textbox 검정 b214·b215).
    let base_actual = refs.height_hu(rect.common.height_criterion, base);
    if needed as u32 <= base_actual {
        restore_base_height(rect);
        return;
    }
    // [hwpx-cowork] 늘어난 높이를 조판 높이로. 지정 높이는 저장용으로 보관(두 번째 호출도 같은 결과).
    rect.common.auto_grow_base_height = Some(base);
    rect.common.height = needed as u32;
    rect.drawing.shape_attr.current_height = needed as u32;
}

fn restore_base_height(rect: &mut RectangleShape) {
    if let Some(base) = rect.common.auto_grow_base_height.take() {
        rect.common.height = base;
        rect.drawing.shape_attr.current_height = base;
    }
}

/// 늘림이 필요한 글상자면 필요 높이(HU), 대상이 아니면 `None`.
fn needed_textbox_height(rect: &RectangleShape, styles: &ResolvedStyleSet, dpi: f64, refs: RelRefs, boxes: Boxes<'_>) -> Option<i32> {
    let common = &rect.common;
    if common.size_protect || common.height == 0 || common.width == 0 {
        return None;
    }
    let tb = rect.drawing.text_box.as_ref()?;
    // [hwpx-cowork] 2026-12-26 연결된 글상자는 마지막 상자만 자란다(한/글 2022 실측 `k3_chain`: 앞 상자 8,000 그대로, 글이 넘친 마지막 상자 4,000 → 15,526). 받는 상자는 제 글이 없으니 먼저 본다.
    if let Some(height) = tb.linked_height.filter(|_| is_linked(tb)) {
        return (height > 0).then_some(height);
    }
    // 세로쓰기 글상자는 늘림 축이 다르다 — 확인하지 않았으므로 제외.
    if tb.list_attr & 0x07 != 0 || tb.paragraphs.iter().all(|p| p.text.is_empty() && p.controls.is_empty()) {
        return None;
    }
    // 사슬째 짜지 못한 연결된 상자(번호를 모르는 것도)는 글이 넘어갔다고 안 때만 그대로 둔다. 모르면 제 상자에 다 그리므로 늘려야 글이 잘리지 않는다.
    if linked_box_overflow(tb).is_some() {
        return None;
    }
    let margin_l = i32::from(tb.margin_left).max(0);
    let margin_r = i32::from(tb.margin_right).max(0);
    let margin_t = i32::from(tb.margin_top).max(0);
    let margin_b = i32::from(tb.margin_bottom).max(0);
    // [hwpx-cowork] 2026-11-04 상대 폭(1/100 %)은 실제 폭으로(종전: 5000 = 50% 를 5000HU 로 읽어 좁은 상자로 줄 나눔, b207~b210).
    let inner_w_hu = refs.width_hu(common.width_criterion, common.width) as i32 - margin_l - margin_r;
    if inner_w_hu <= 0 {
        return None;
    }
    // [hwpx-cowork] 2026-12-26 표가 든 글상자는 그리기와 같은 목록에서 높이를 낸다(11단계).
    let width = refs.width_hu(common.width_criterion, common.width) as i32;
    if let Some(laid) = lay_text_box(boxes.cx, rect, width, boxes.framed) {
        return Some(laid.needed());
    }
    // [hwpx-cowork] X1: 글상자 격자 목록은 그리기와 같은 마지막 줄 걸음까지 소비한다.
    if let Some(grid) = crate::renderer::composer::prepare_textbox_grid(
        tb, &tb.paragraphs, hwpunit_to_px(inner_w_hu, dpi), styles, dpi, refs.line_grid,
    ) {
        return Some(grid.height_hu.saturating_add(margin_t).saturating_add(margin_b));
    }
    // [hwpx-cowork] 2026-12-26 연결이 없는 상자(`boxes` 가 있을 때만 안다)에 넘어갔던 글의 줄이 남아 있으면 그리기는 문단을 차례로 쌓는다 — 높이도 쌓은 높이다. 저장 줄의 꼴로 '넘어간
    // 글'이라 보고 늘리지 않으면 쌓은 글이 상자 아래에서 잘려 안 보인다(번호를 0 으로 적어 온 BookReview 의 글 379자).
    let starts = || tb.paragraphs.iter().filter_map(|p| Some(p.line_segs.first()?.vertical_pos));
    let piled = starts().zip(starts().skip(1)).any(|(above, below)| below < above);
    let all_stored = !piled && tb.paragraphs.iter().all(usable_segs);
    let content_hu = if all_stored {
        // 저장 줄(한/글 재저장본 등): 글상자 안 vpos 는 첫 문단부터 이어진 값이다.
        // 연결 글상자 넘김(뒤 문단 vpos 가 앞 문단 끝보다 작아짐)이 보이면 손대지 않는다.
        // 쪽 기준 vpos 스트림도 있으므로 첫 줄 vpos 를 원점으로 뺀다.
        //
        // [hwpx-cowork] 2026-11-27 R8fix-3: 첫 문단 첫 줄이 그 문단 자기 위아래 개체 띠에 밀려 띠 아래끝에 있으면(목록 원점 0 —
        // 개체 띠와 줄 상자 겹침) 그 vpos 는 쪽 기준 스트림이 아니다 — 원점을 0 으로 둔다. 그리고 문단마다 문단 기준 개체 아래끝(저장 줄 없는
        // 갈래와 같은 `list_object_boxes`)도 센다(목록 높이 = max(글 흐름 끝, 개체 아래끝)). 한/글 2022
        // 기준값 r8cgrow(재저장본 = 처음 시험지와 같음): 그림 위 글 7666·표 아래 글 4666(종전 저장 줄 갈래 6563·3563 — 원점을
        // 밀린 첫 줄로 잡아 그림 높이를 뺐다).
        let first_para = &tb.paragraphs[0];
        let first_line = &first_para.line_segs[0];
        let pushed_by_own_band = list_object_boxes(first_para, inner_w_hu)
            .0
            .is_some_and(|(top, bottom)| {
                top < first_line.line_height && (first_line.vertical_pos - bottom).abs() <= 8
            });
        let origin = if pushed_by_own_band { 0 } else { first_line.vertical_pos };
        let mut end = origin;
        let mut objects_end = 0i32;
        for (i, p) in tb.paragraphs.iter().enumerate() {
            let first = &p.line_segs[0];
            let last: &LineSeg = p.line_segs.last().unwrap();
            end = end.max(last.vertical_pos.saturating_add(last.line_height));
            let (_, objects_bottom) = list_object_boxes(p, inner_w_hu);
            if objects_bottom > 0 {
                // 문단 위(앞 간격 전) = 첫 줄 vpos − 앞 간격(첫 문단은 목록 원점). 첫 줄이 자기 띠에 밀렸으면 그 문단 위는 띠 전.
                let before = if i == 0 {
                    0
                } else {
                    styles
                        .para_styles
                        .get(p.para_shape_id as usize)
                        .map_or(0, |s| px_to_hwpunit(s.spacing_before, dpi))
                };
                let pushed = list_object_boxes(p, inner_w_hu)
                    .0
                    .filter(|&(top, _)| top < first.line_height)
                    .map_or(0, |(_, bottom)| bottom);
                let top = if i == 0 {
                    0
                } else if pushed > 0 && first.vertical_pos - origin >= pushed {
                    first.vertical_pos - origin - pushed
                } else {
                    first.vertical_pos - origin - before
                };
                objects_end = objects_end.max(top + objects_bottom);
            }
        }
        (end - origin).max(objects_end)
    } else {
        // 저장 줄이 없으면(스크립트로 만든 HWPX) 렌더와 같은 상자로 줄을 나눠 높이를 잰다(IR 은 바꾸지 않음).
        //
        // [hwpx-cowork] 2026-11-26 R8C-2: 글상자 목록(그리기 글 목록)도 목록 조판이라 내용 높이 = 글 흐름 끝과 목록에
        // 놓인 문단 기준 개체 아래끝 가운데 큰 값이다 — 위아래·어울림·글 앞·글 뒤 모두 센다. 위아래 개체 띠에 걸린 첫 줄부터
        // 띠 아래로 밀리고(칸·글상자 그리기와 같은 개체 띠와 줄 상자 겹침 규칙 — `ObjectHostBand`·`reflow_push`), 개체가 글보다 길면 다음
        // 문단은 max(글 끝 + 줄 간격 + 아래 간격, 띠 끝). 한/글 2022 값 r8cgrow(지정 2000, 안 여백 283): 위아래 그림 아래 글
        // 7666·빈 앵커 그림 6566·글 아래 그림 7566·오프셋 그림 줄 0·7000·8980 → 10646·어울림 6566·표 4666·글 앞/뒤 그림
        // 6566·오프셋 20000 그림 24566 — 종전은 글줄만 세어 늘지 않거나 덜 늘었다(R6A 남은 것: 오프셋 90000 한/글 96566 / 26000).
        // 쪽·종이 기준 개체(그릇을 벗어남)와 글자처럼 개체는 세지 않는다. 안쪽 표 높이는 선언 높이(재지 않음).
        let inner_w_px = hwpunit_to_px(inner_w_hu, dpi);
        let n = tb.paragraphs.len();
        let mut y = 0i32; // 문단 위(앞 간격 전)
        let mut content = 0i32;
        let mut lead = 0i32; // 이 문단의 앞 간격(첫 문단은 종전처럼 0)
        for (i, p) in tb.paragraphs.iter().enumerate() {
            let style = styles.para_styles.get(p.para_shape_id as usize);
            let mut q = p.clone();
            if !usable_segs(&q) {
                q.line_segs.clear();
                reflow_line_segs(&mut q, ParagraphBox::content_for_style(inner_w_px, style, dpi), styles, dpi);
            }
            let (band, objects_bottom) = list_object_boxes(p, inner_w_hu);
            let (text_end, trailing) = match (q.line_segs.first(), q.line_segs.last()) {
                (Some(first), Some(last)) => {
                    let mut push = 0i32;
                    if let Some((top, bottom)) = band.filter(|_| !p.text.is_empty()) {
                        for seg in &q.line_segs {
                            let line_top = lead + seg.vertical_pos - first.vertical_pos;
                            if line_top < bottom && line_top + seg.line_height > top {
                                push = bottom - line_top;
                                break;
                            }
                        }
                    }
                    // [hwpx-cowork] 2026-12-26 줄 간격이 음수(100% 아래)면 다음 문단은 줄 아래끝보다 위에서 시작한다(한/글 2022 실측 `k3_chain` 의 num0_80: 상자 7,826).
                    let trailing = last.line_spacing;
                    (lead + push + last.vertical_pos - first.vertical_pos + last.line_height, trailing)
                }
                _ => (lead, 0),
            };
            let band_bottom = band.map_or(0, |b| b.1);
            content = content.max(y + text_end.max(band_bottom).max(objects_bottom));
            if i + 1 < n {
                let after = style.map(|s| px_to_hwpunit(s.spacing_after, dpi)).unwrap_or(0);
                y += (text_end + trailing + after).max(band_bottom);
                lead = tb
                    .paragraphs
                    .get(i + 1)
                    .and_then(|np| styles.para_styles.get(np.para_shape_id as usize))
                    .map(|s| px_to_hwpunit(s.spacing_before, dpi))
                    .unwrap_or(0);
            }
        }
        content
    };
    Some(margin_t + content_hu + margin_b)
}

/// [hwpx-cowork] 2026-11-27 R8fix-3: 글상자 목록 문단의 문단 기준 떠 있는 개체(글자처럼 아님) — 줄을 막는 위아래 개체 띠
/// [가장 위 윗끝, 아래끝)(`list_object_blocks_lines` — 위아래, 옆 자리 < 1440HU 어울림)와 모든 개체의 아래끝(문단 위에서 HU).
/// 저장 줄 있는·없는 두 갈래가 같은 값을 쓴다(R8C-2 한/글 r8cgrow).
fn list_object_boxes(p: &Paragraph, inner_w_hu: i32) -> (Option<(i32, i32)>, i32) {
    let objects: Vec<&crate::model::shape::CommonObjAttr> = p
        .controls
        .iter()
        .filter_map(|ctrl| match ctrl {
            Control::Picture(pic) => Some(&pic.common),
            Control::Shape(shape) => Some(shape.common()),
            Control::Table(table) => Some(&table.common),
            _ => None,
        })
        .filter(|c| !c.treat_as_char && matches!(c.vert_rel_to, crate::model::shape::VertRelTo::Para))
        .collect();
    let box_of = |c: &crate::model::shape::CommonObjAttr| {
        let top = crate::renderer::float_placement::topbottom_flow_vertical_offset_hu(c);
        let bottom = top + i32::from(c.margin.top) + c.height as i32 + i32::from(c.margin.bottom);
        (top, bottom)
    };
    let band = objects
        .iter()
        .filter(|c| crate::renderer::float_placement::list_object_blocks_lines(c, i64::from(inner_w_hu)))
        .map(|c| box_of(c))
        .reduce(|a, b| (a.0.min(b.0), a.1.max(b.1)));
    let objects_bottom = objects.iter().map(|c| box_of(c).1).max().unwrap_or(0);
    (band, objects_bottom)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (문단, 개체) 위치와 글상자 사각형의 (조판 높이, 보관한 지정 높이).
    fn textbox(doc: &DocumentCore) -> (usize, usize, u32, Option<u32>) {
        for (pi, para) in doc.document().sections[0].paragraphs.iter().enumerate() {
            for (ci, ctrl) in para.controls.iter().enumerate() {
                if let Control::Shape(shape) = ctrl {
                    if let ShapeObject::Rectangle(rect) = shape.as_ref() {
                        if rect.drawing.text_box.is_some() {
                            return (pi, ci, rect.common.height, rect.common.auto_grow_base_height);
                        }
                    }
                }
            }
        }
        panic!("글상자 없음");
    }

    #[test]
    fn textbox_grows_on_edit_and_shrinks_back_to_declared_height() {
        // 6000HU 글상자(안 여백 283)에 넘치는 글 4줄 — 한/글 2022 는 7606HU 로 늘려 그린다.
        let mut doc =
            DocumentCore::from_bytes(include_bytes!("../../../samples/hwpx/textbox_autogrow_overflow.hwpx")).unwrap();
        let (pi, ci, h, base) = textbox(&doc);
        assert_eq!((h, base), (7606, Some(6000)), "열 때 늘림");

        // 글을 거의 다 지우면 지정 높이로 줄어든다.
        let len = doc.document().sections[0].paragraphs[pi].controls[ci]
            .clone();
        let text_len = match &len {
            Control::Shape(s) => match s.as_ref() {
                ShapeObject::Rectangle(r) => r.drawing.text_box.as_ref().unwrap().paragraphs[0].text.chars().count(),
                _ => unreachable!(),
            },
            _ => unreachable!(),
        };
        let removed: String = match &len {
            Control::Shape(s) => match s.as_ref() {
                ShapeObject::Rectangle(r) => r.drawing.text_box.as_ref().unwrap().paragraphs[0].text.chars().skip(3).collect(),
                _ => unreachable!(),
            },
            _ => unreachable!(),
        };
        doc.delete_text_in_cell_native(0, pi, ci, 0, 0, 3, text_len - 3).unwrap();
        let (_, _, h, base) = textbox(&doc);
        assert_eq!((h, base), (6000, None), "지운 뒤 지정 높이");

        // 되돌리기(편집기는 역명령으로 되살린다) — 같은 글을 다시 넣으면 다시 늘어난다.
        doc.insert_text_in_cell_native(0, pi, ci, 0, 0, 3, &removed).unwrap();
        let (_, _, h, base) = textbox(&doc);
        assert_eq!((h, base), (7606, Some(6000)), "다시 넣은 뒤 늘림");

        // 더 넣으면 줄 수만큼 더 늘고, 저장 sz 는 지정 높이 그대로다.
        doc.insert_text_in_cell_native(0, pi, ci, 0, 0, 0, &removed).unwrap();
        let (_, _, h, base) = textbox(&doc);
        assert!(h > 7606 && base == Some(6000), "더 넣으면 더 늘림: {h}");
    }
}
