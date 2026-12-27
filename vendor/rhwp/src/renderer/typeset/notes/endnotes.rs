//! 구역·문서 끝 미주.
//!
//! [hwpx-cowork] 2026-12-27 미주도 본문과 같은 흐름이다 — 한/글은 미주 목록도 본문과 같은 단 고리로 채운다. 미주의 문단을 본문 뒤에 이은 목록으로 보고 같은 고리가 놓으며,
//! 여기서는 그 목록을 짓고 미주마다 시작하는 자리만 정한다. 자리는 한/글 2022 시험지 `b10_endnotes`(63사례)에서 쟀다.
//! 1. 미주 영역은 본문의 내용 끝(끝 글줄의 아래끝. 자리차지 개체가 더 내려가 있으면 그 아래끝. 줄간격과 문단 아래 간격은 뺀다)에서 구분선 위 여백과 아래 여백을 더한 데서
//!    시작한다. 선은 위 여백 끝에 긋고, 굵기는 자리를 차지하지 않는다.
//! 2. 끝 쪽에 각주가 있거나 단 띠가 둘 이상이면 새 쪽에서 시작한다.
//! 3. 첫 미주의 첫 줄이 구분선 아래에 안 들면 구분선 없이 다음 단(쪽) 맨 위에서 시작한다.
//! 4. 다음 미주는 앞 미주의 내용 끝에서 '미주 사이' 만큼 아래에서 시작한다. 단 맨 위에서는 그 간격이 없다.
//! 5. 미주 안의 쪽·단 나누기는 듣지 않는다.

use crate::model::control::Control;
use crate::model::footnote::Endnote;
use crate::model::paragraph::{ColumnBreakType, LineSeg};
use crate::renderer::hwpunit_to_px;
use crate::renderer::list_layout::{cell_line_grid, measure, ListSetup, Seating};
use crate::renderer::pagination::EndnoteParaSource;
use crate::renderer::typeset::fit_boundary::body_fits_below;
use crate::renderer::typeset::section::SectionTypesetInput;
use crate::renderer::typeset::{EndnoteDeferral, MeasuredTable, PageItem, Paragraph, TypesetEngine, TypesetState};
use crate::storage::Storage;

pub(in crate::renderer::typeset) mod content;

/// 본문 뒤에 이은 미주 문단들. `heads` = 미주마다 첫 문단의 번호(본문과 이은 목록에서).
#[derive(Clone, Default)]
pub(in crate::renderer::typeset) struct EndnoteRun {
    pub paragraphs: Vec<Paragraph>,
    pub sources: Vec<EndnoteParaSource>,
    pub heads: Vec<usize>,
}

/// 문단이 여는 미주.
#[derive(Clone, Copy, PartialEq)]
pub(in crate::renderer::typeset) enum NoteHead {
    /// 구분선을 앞에 두는 첫 미주.
    First,
    Next,
}

impl EndnoteRun {
    pub(in crate::renderer::typeset) fn head(&self, para_idx: usize) -> Option<NoteHead> {
        let at = self.heads.binary_search(&para_idx).ok()?;
        Some(if at == 0 { NoteHead::First } else { NoteHead::Next })
    }
}

/// 미주의 `index` 번째 문단을 본문 뒤에 이을 꼴로 — 첫 문단에는 번호 글자를 붙이고, 줄은 본문처럼 '줄 나눔은 파일의 것, 자리는 우리가 센 것'으로 적는다.
fn flowing_paragraph(note: &Endnote, index: usize) -> Option<Paragraph> {
    let mut paragraph = note.paragraphs.get(index)?.clone();
    (paragraph.column_type, paragraph.raw_break_type) = (ColumnBreakType::None, 0);
    if index == 0 {
        // [hwpx-cowork] 2026-12-27 번호 글자를 붙이는 것은 편집이 아니다 — 저장 줄은 그대로 받는다(공개 문서 `SO-SUEOP` 의 미주 223개).
        let (edited, rows) = (paragraph.stored_text_partition_dirty, paragraph.file_rows);
        content::prepend_endnote_marker_text(&mut paragraph, note);
        (paragraph.stored_text_partition_dirty, paragraph.file_rows) = (edited, rows);
    }
    if !paragraph.line_segs.iter().any(LineSeg::is_built) {
        paragraph.layout_source_text_partition = !paragraph.line_segs.is_empty() && !paragraph.stored_text_partition_is_dirty();
        for line in &mut paragraph.line_segs {
            line.tag |= LineSeg::TAG_IMPLEMENTATION_PROPERTY | LineSeg::TAG_FILE_LINE;
        }
    }
    Some(paragraph)
}

impl TypesetEngine {
    /// [hwpx-cowork] 쪽 배치는 뒤에서 이어 가되 미주 본문과 번호는 입력 즉시 원본에서 그린다.
    pub(crate) fn edited_endnote_paragraph(note: &Endnote, source: &EndnoteParaSource) -> Option<Paragraph> {
        flowing_paragraph(note, source.note_para_index)
    }

    /// 이 구역 끝에 놓을 미주를 본문 뒤에 이을 목록으로 짓는다. 문서 끝에 모으는 미주면 마지막 구역이 앞 구역의 것까지 놓는다.
    pub(in crate::renderer::typeset) fn endnote_run(&self, st: &mut TypesetState, input: &SectionTypesetInput<'_>) -> EndnoteRun {
        match &input.endnote_deferral {
            EndnoteDeferral::Suppress => st.suppress_endnotes(),
            EndnoteDeferral::RenderAll(deferred) => st.prepend_endnotes(deferred.iter().map(|note| note.reff.clone()).collect()),
            EndnoteDeferral::None => {}
        }
        let mut run = EndnoteRun::default();
        for reff in &st.endnotes {
            let Some(note) = content::resolve_endnote_content(reff, input.section_index, input.paragraphs, &input.endnote_deferral) else { continue };
            run.heads.push(input.paragraphs.len() + run.paragraphs.len());
            for index in 0..note.paragraphs.len() {
                run.paragraphs.extend(flowing_paragraph(note, index));
                run.sources.push(EndnoteParaSource {
                    section_index: reff.section_index,
                    para_index: reff.para_index,
                    control_index: reff.control_index,
                    cell_path: reff.cell_path.clone(),
                    note_para_index: index,
                });
            }
        }
        run
    }

    /// 이은 목록(`listed`)에서 `from` 번째부터의 문단에 든 표를 본문의 표처럼 잰다.
    pub(in crate::renderer::typeset) fn measure_endnote_tables<S: Storage>(
        &self,
        st: &TypesetState,
        input: &SectionTypesetInput<'_>,
        listed: &[Paragraph],
        from: usize,
        storage: &S,
    ) -> Result<Vec<MeasuredTable>, S::Error> {
        let setup = ListSetup {
            line_grid: cell_line_grid(input.paragraphs),
            space_columns: self.section_column_spacing_hu.get().unwrap_or(0),
            stored_lines: true,
        };
        let lists = self.record_styles(input.styles);
        let cx = setup.cx(&lists, self.dpi);
        let mut tables = Vec::new();
        for (index, para) in listed.iter().enumerate().skip(from) {
            for (control, object) in para.controls.iter().enumerate() {
                if let Control::Table(table) = object {
                    let at = (index, control, Seating::of(table, st.col_count));
                    storage.push(&mut tables, MeasuredTable::from_record(&measure(&cx, table), table, at, self.dpi, storage)?)?;
                }
            }
        }
        Ok(tables)
    }

    /// 미주 하나가 시작하는 자리로 흐름을 옮긴다(위 규칙 1~4). `para` = 그 미주의 첫 문단.
    pub(in crate::renderer::typeset) fn open_endnote<S: Storage>(
        &self,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        head: NoteHead,
        para: &Paragraph,
        storage: &S,
    ) -> Result<(), S::Error> {
        let first = head == NoteHead::First;
        if first && (st.current_page_has_footnotes() || st.current_zone_y_offset > 0.0) {
            st.force_new_page_with_storage(storage)?;
        }
        let Some(shape) = input.endnote_shape.filter(|_| !st.current_items.is_empty()) else { return Ok(()) };
        let end = st.open_column_content_end(input.paragraphs, input.styles);
        if !first {
            st.align_flow_to(end + hwpunit_to_px(i32::from(shape.between_notes_margin_hu()), self.dpi));
            return Ok(());
        }
        let (above, below) = (shape.separator_above_margin_hu(), shape.separator_below_margin_hu());
        let start = end + hwpunit_to_px(i32::from(above) + i32::from(below), self.dpi);
        let lead = input.styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0.0, |style| style.spacing_before.max(0.0));
        let line = para.line_segs.first().map_or(0.0, |line| hwpunit_to_px(line.line_height, self.dpi));
        if !body_fits_below(start + lead + line, st.available_height(), self.dpi) {
            return st.advance_column_or_new_page_with_storage(storage);
        }
        st.align_flow_to(end);
        st.append_item_with_storage(
            PageItem::EndnoteSeparator {
                separator_length: shape.separator_length,
                margin_above: above,
                margin_below: below,
                line_type: shape.separator_line_type,
                line_width: shape.separator_line_width,
                color: shape.separator_color,
            },
            storage,
        )?;
        st.align_flow_to(start);
        Ok(())
    }
}
