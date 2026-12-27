//! [hwpx-cowork] 2026-12-24 새 길로 짠 표의 칸 안 각주(9b) — 모으기와 한 각주를 남은 자리에 놓기. 대기열과 쪽을 넘는 차례는 `state/record_notes.rs`.
//!
//! 한/글 2022 는 남은 자리보다 큰 각주를 줄에서 나눈다. 표는 제 칸의 각주 때문에 밀리지도 줄지도 않고, 표 뒤 본문만 그 영역을 피한다(`q13_notes`·
//! `q17_notes2`). 옛 등록(`register_unqueued_table_cells`)은 자리를 보지 않고 모두 이 쪽에 두어 각주가 표를 덮는다(공개 간장 문서
//! 0/250: 표 아래끝 69,013, 옛 각주 영역 68,215 부터 — 한/글은 한 줄만 두어 69,400 부터).
use crate::model::footnote::Footnote;
use crate::model::paragraph::Paragraph;
use crate::model::table::Table;
use crate::renderer::composer::ComposedParagraph;
use crate::renderer::layout::LayoutEngine;
use crate::renderer::pagination::{table_cell_footnotes, FootnoteFragment, FootnoteRef, FootnoteSource};
use crate::renderer::render_normalization::RenderNormalizationOverlay;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::state::record_notes::RecordNote;
use crate::renderer::typeset::{TypesetEngine, TypesetState};
use std::sync::Arc;

/// 각주 하나를 재고 나누는 데 드는 것 전부. 쪽은 구역의 문단·스타일을 모르는 자리에서도 바뀌므로 각주가 스스로 들고 있는다.
#[derive(Clone)]
pub(in crate::renderer::typeset) struct NoteText {
    paragraphs: Vec<Paragraph>,
    /// 폭 `width`(px)로 지은 줄. 쪽마다 남은 줄을 나눌 때 다시 짓지 않는다.
    lines: Vec<ComposedParagraph>,
    width: f64,
    env: Arc<NoteEnv>,
}
struct NoteEnv {
    styles: Arc<ResolvedStyleSet>,
    /// 본문 각주면 구역의 줄 격자. 표 칸의 각주는 격자를 쓰지 않는다(그리는 쪽 `layout_footnote_area` 와 같은 가름).
    grid: Option<i32>,
    column_spacing: Option<i32>,
    normalization: Arc<RenderNormalizationOverlay>,
}
impl std::fmt::Debug for NoteText {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "NoteText({})", self.paragraphs.len())
    }
}
impl NoteEnv {
    /// 그리는 쪽과 같은 셈을 하는 배치 엔진(`BodyFootnoteMeasure::configured_layout` 과 같은 채움).
    fn layout(&self, st: &TypesetState) -> LayoutEngine {
        let layout = LayoutEngine::new(st.layout.dpi);
        if let Some(spacing) = self.column_spacing {
            layout.set_section_column_spacing_hu(spacing);
        }
        layout.set_layout_profile(st.profile);
        layout.prime_column_layout_env(&st.layout);
        layout.set_render_normalization_overlay(self.normalization.clone());
        if let Some(grid) = self.grid {
            layout.set_section_line_grid_hu(grid);
        }
        layout
    }
}

impl TypesetEngine {
    /// 표의 칸(안쪽 표까지)에 든 각주를 문서 차례로. 표 첫 조각을 놓은 자리가 받아 대기열에 넣는다.
    pub(in crate::renderer::typeset) fn record_cell_notes(
        &self,
        st: &TypesetState,
        table: &Table,
        (para_idx, control): (usize, usize),
        styles: &ResolvedStyleSet,
    ) -> Vec<RecordNote> {
        let notes = table_cell_footnotes(table);
        if notes.is_empty() {
            return Vec::new();
        }
        let env = self.note_env(styles, None);
        let layout = env.layout(st);
        let source = |path: &[_]| FootnoteSource::table_cell_path(para_idx, control, path);
        notes.into_iter().map(|(path, footnote)| waiting(st, &layout, &env, footnote, source(&path))).collect()
    }

    /// [hwpx-cowork] 2026-12-27 글상자(묶음 안의 것까지)에 든 각주를 문서 차례로. 표와 한 문단인 글상자의 각주는 문단 뒤의 조판 부호 차례가 걷지 않아 어느 쪽에도 없었다.
    pub(in crate::renderer::typeset) fn record_shape_notes(
        &self,
        st: &TypesetState,
        shape: &crate::model::shape::ShapeObject,
        (para_index, shape_control_index): (usize, usize),
        styles: &ResolvedStyleSet,
    ) -> Vec<RecordNote> {
        let mut notes = Vec::new();
        for tb_index in 0..shape.textbox_shape_count() {
            let Some(text) = shape.textbox_shape_at(tb_index).and_then(|own| own.drawing()?.text_box.as_ref()) else { continue };
            for (tb_para_index, para) in text.paragraphs.iter().enumerate() {
                for (tb_control_index, control) in para.controls.iter().enumerate() {
                    if let crate::model::control::Control::Footnote(note) = control {
                        notes.push((&**note, FootnoteSource::ShapeTextBox { para_index, shape_control_index, tb_index, tb_para_index, tb_control_index }));
                    }
                }
            }
        }
        if notes.is_empty() {
            return Vec::new();
        }
        let env = self.note_env(styles, None);
        let layout = env.layout(st);
        notes.into_iter().map(|(note, source)| waiting(st, &layout, &env, note, source)).collect()
    }

    /// 표가 달린 줄의 본문 각주 하나. 칸 안 각주와 같은 대기열에 부호 차례대로 선다.
    pub(in crate::renderer::typeset) fn record_line_note(
        &self,
        st: &TypesetState,
        footnote: &Footnote,
        (para_index, control_index): (usize, usize),
        styles: &ResolvedStyleSet,
        line_grid: i32,
    ) -> RecordNote {
        let env = self.note_env(styles, Some(line_grid));
        waiting(st, &env.layout(st), &env, footnote, FootnoteSource::Body { para_index, control_index })
    }

    fn note_env(&self, styles: &ResolvedStyleSet, grid: Option<i32>) -> Arc<NoteEnv> {
        Arc::new(NoteEnv {
            styles: self.record_note_styles(styles),
            grid,
            column_spacing: self.section_column_spacing_hu.get(),
            normalization: self.render_normalization.clone(),
        })
    }

    /// 문단을 다 놓았는데 아무도 등록하지 않은 글자처럼 표의 칸 안 각주를 문단 끝 줄 아래에 놓는다. 표의 줄이 앞 쪽에 있으면 각주가 한 쪽 늦을 수 있다.
    pub(in crate::renderer::typeset) fn leave_unclaimed_cell_notes(
        &self,
        st: &mut TypesetState,
        para: &Paragraph,
        at: (usize, usize),
        table: &Table,
        styles: &ResolvedStyleSet,
    ) {
        let own = self.record_cell_notes(st, table, at, styles);
        if own.is_empty() || st.has_fragment_queued_table_footnotes(at.0, at.1) || st.knows_cell_notes(at) {
            return;
        }
        let gap = para.line_segs.last().map_or(0, |seg| seg.line_spacing.max(0));
        let after = styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0.0, |s| s.spacing_after.max(0.0));
        st.queue_record_notes(own);
        st.step_record_notes_below(st.current_height - crate::renderer::hwpunit_to_px(gap, self.dpi) - after);
    }

    /// 구역 스타일의 사본. 각주 든 표마다 베끼지 않게 엔진이 하나를 쥔다(`record_styles` 와 같은 열쇠).
    fn record_note_styles(&self, styles: &ResolvedStyleSet) -> Arc<ResolvedStyleSet> {
        let key = (std::ptr::from_ref(styles) as usize, styles.section_tab_key());
        let mut kept = self.record_note_styles.borrow_mut();
        match kept.as_ref().filter(|(known, _)| *known == key) {
            Some((_, own)) => own.clone(),
            None => {
                let own = Arc::new(styles.clone());
                *kept = Some((key, own.clone()));
                own
            }
        }
    }
}

fn waiting(st: &TypesetState, layout: &LayoutEngine, env: &Arc<NoteEnv>, footnote: &Footnote, source: FootnoteSource) -> RecordNote {
    let (paragraphs, width) = (&footnote.paragraphs, st.footnote_area_width());
    let lines = layout.compose_note_lines(paragraphs, &env.styles, width, None);
    RecordNote {
        height: layout.note_lines_content_height((paragraphs, &lines), &env.styles, width, None, 0.0, env.grid.is_some()),
        full: FootnoteRef { column_index: 0, number: footnote.number, source, fragment: None },
        text: Arc::new(NoteText { paragraphs: paragraphs.clone(), lines, width, env: env.clone() }),
    }
}

impl RecordNote {
    /// `fits` 가 받는 가장 긴 앞 조각과 나머지(각각 높이와 함께). 다 들거나 한 줄도 안 들면 `None`.
    pub(in crate::renderer::typeset) fn split(&self, st: &TypesetState, fits: &dyn Fn(f64) -> bool) -> Option<(FootnoteFragment, f64, FootnoteFragment, f64)> {
        let (paragraphs, env) = (&self.text.paragraphs, &self.text.env);
        let width = st.footnote_area_width();
        let layout = env.layout(st);
        // 폭이 다른 단에서는 줄이 달라진다.
        let made = (width != self.text.width).then(|| layout.compose_note_lines(paragraphs, &env.styles, width, None));
        let lines = made.as_deref().unwrap_or(&self.text.lines);
        layout.split_waiting_note((paragraphs, lines), self.full.fragment, env.grid.is_some(), &env.styles, width, fits)
    }
}

/// `bottom` 아래에 들어가는 만큼 이 쪽에 두고 남은 것을 돌려준다. 단 맨 위인데 한 줄도 안 들면 통째로 둔다 — 다음 쪽도 같다.
pub(in crate::renderer::typeset) fn place_note(st: &mut TypesetState, note: RecordNote, bottom: f64) -> Option<RecordNote> {
    let separator = note.full.fragment.is_none_or(|part| part.draw_separator);
    let fits = |height: f64| st.footnote_fragment_fits_body_bottom(height, separator, false, bottom, false);
    let alone = bottom <= 0.5 && st.current_items.is_empty() && !st.current_page_has_footnotes();
    if fits(note.height) {
        st.record_current_footnote(note.full);
        st.add_footnote_fragment_height(note.height, separator);
        return None;
    }
    match note.split(st, &fits) {
        Some((head, head_height, tail, tail_height)) => {
            st.record_current_footnote(FootnoteRef { fragment: Some(head), ..note.full.clone() });
            st.add_footnote_fragment_height(head_height, head.draw_separator);
            Some(RecordNote { full: FootnoteRef { fragment: Some(tail), ..note.full }, height: tail_height, text: note.text })
        }
        None if alone => {
            st.record_current_footnote(note.full);
            st.add_footnote_fragment_height(note.height, separator);
            None
        }
        None => Some(note),
    }
}
