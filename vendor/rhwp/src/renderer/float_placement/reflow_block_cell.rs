//! 저장 앵커가 없는 빈 표 호스트의 줄·개체·흐름 점유를 분리한다.

use super::{hwpunit_to_px, signed_hwpunit};
use crate::model::{
    control::Control,
    paragraph::{ColumnBreakType, LineSeg, Paragraph},
    shape::{CaptionDirection, HorzAlign, HorzRelTo, VertAlign},
    table::{Cell, Table},
};
use crate::renderer::style_resolver::ResolvedStyleSet;

#[derive(Clone, Copy)]
pub(crate) struct ReflowBlockOrigin {
    /// 제한이 꺼진 부동 표는 부모 셀과 별개인 외부 호스트 문단을 참조한다.
    pub(crate) host_relative: bool,
    /// 제한을 켜면 내용 원점 기준이며 표의 위 바깥여백까지 포함한다.
    pub(crate) top: f64,
}

pub(crate) struct ReflowBlockCellFlow {
    pub(crate) paragraph_origins: Vec<f64>,
    pub(crate) origins: Vec<Vec<Option<ReflowBlockOrigin>>>,
    /// 부동 자식의 별도 프레임을 제외한 호스트 글줄의 점유 끝.
    pub(crate) host_bottom: f64,
    pub(crate) bottom: f64,
    /// 외부 호스트 앵커를 공유하는 자식들의 점유 끝. 부모 줄 전진과 합산하지 않는다.
    pub(crate) external_bottom: Option<f64>,
    pub(crate) external_child_splittable: bool,
}

impl ReflowBlockCellFlow {
    /// 선언 최소와 실제 부모 글줄이 소유하는 동일한 물리 프레임.
    pub(crate) fn parent_frame_height(&self, cell: &Cell, table: &Table, dpi: f64) -> Option<f64> {
        let declared = i32::try_from(cell.height).ok()?;
        let padding = cell.effective_padding(&table.padding);
        Some(hwpunit_to_px(declared, dpi).max(
            self.bottom + hwpunit_to_px(i32::from(padding.top) + i32::from(padding.bottom), dpi),
        ))
    }
}

/// 하나의 물리 부모 프레임과 공동 앵커 외부 자식의 전량 점유를 구분한다.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ReflowExternalTableFlow {
    pub(crate) parent_frame_height: f64,
    pub(crate) external_bottom: f64,
    pub(crate) effective_height: f64,
    pub(crate) child_splittable: bool,
}

/// 온전한 호스트와 부분 조각이 같은 빈 글줄의 점유 높이를 사용한다.
pub(crate) fn reflow_host_line_height(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    last: bool,
) -> Option<f64> {
    let em = para
        .char_shapes
        .first()
        .and_then(|shape| styles.char_styles.get(shape.char_shape_id as usize))?
        .font_size;
    if em <= 0.0 {
        return None;
    }
    Some(if last {
        em
    } else {
        styles
            .para_styles
            .get(para.para_shape_id as usize)
            .map_or(em, |style| {
                crate::renderer::corrected_line_height(
                    hwpunit_to_px(400, dpi),
                    em,
                    style.line_spacing_type,
                    style.line_spacing,
                )
            })
    })
}

/// 저장된 선행 글줄 뒤의 NO_LS 호스트도 동일한 재조판 프레임을 연다.
/// 다른 개체와 혼합된 호스트·저장 위치로 돌아오는 후속 문단은 각각의 기존
/// 줄 구성/저장 프레임 계약을 유지한다. 자식 높이는 캡션을 포함하고 바깥여백을 제외한다.
pub(crate) fn has_reflow_block_cell_host(paragraphs: &[Paragraph]) -> bool {
    let mut reflow_started = false;
    let mut has_host = false;
    for para in paragraphs {
        let captioned = empty_captioned_block_host(para);
        let unrestricted = empty_unrestricted_block_host(para);
        let resolve_blocks = crate::renderer::para_has_no_stored_line_segs(para)
            || unrestricted
            || captioned;
        // [hwpx-cowork] 캡션 표 앞에 저장된 1단 정의는 칸의 새 단을 열지 않는다.
        // 한/글 2022에서 그 정의를 제거한 사본의 표와 캡션 위치가 같았다.
        let single_column_marker = para.column_type == ColumnBreakType::MultiColumn
            && (captioned || unrestricted)
            && para.controls.iter().any(|control| {
                matches!(control, Control::ColumnDef(columns) if columns.column_count == 1)
            });
        if para.column_type != ColumnBreakType::None && !single_column_marker {
            return false;
        }
        if resolve_blocks {
            reflow_started = true;
        } else if reflow_started
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.line_segs.iter().any(|line| {
                line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                    || line.vertical_pos < 0
                    || line.line_height <= 0
            })
        {
            return false;
        }
        for control in &para.controls {
            match control {
                Control::Table(table)
                    if resolve_blocks
                        && is_cell_block_table(table)
                        && (table.caption.is_none() || captioned) =>
                {
                    has_host = true;
                }
                Control::ColumnDef(columns) if columns.column_count == 1 => {}
                _ => return false,
            }
        }
    }
    has_host
}

fn is_cell_block_table(table: &Table) -> bool {
    let common = &table.common;
    super::is_para_topbottom_float(common)
        && common.layout_vert_align() == VertAlign::Top
        && matches!(common.horz_rel_to, HorzRelTo::Para | HorzRelTo::Column)
        && common.horz_align == HorzAlign::Left
}

/// [hwpx-cowork] 칸의 빈 표 앵커 줄은 같은 문단의 외부 표를 칸 안에 가두지 않는다.
/// 한/글 2022 쪽 그림에서 원본·저장본·줄 정보 제거본의 외부 표 위치가 같았다.
fn empty_unrestricted_block_host(para: &Paragraph) -> bool {
    para.text.is_empty()
        && (crate::renderer::para_has_no_stored_line_segs(para)
            || matches!(para.line_segs.as_slice(), [line]
                if line.text_start == 0 && line.vertical_pos >= 0 && line.line_height > 0))
        && para.controls.iter().any(|control| {
            matches!(control, Control::Table(table)
                if table.caption.is_none() && is_cell_block_table(table)
                    && super::unrestricted_cell_float(&table.common))
        })
}

/// [hwpx-cowork] 한/글 2022의 한 개 표 앵커는 위/아래 캡션과 본체를 함께 정렬한다.
/// 표가 차지한 저장 줄은 단독 텍스트 줄의 위치나 클립 너비를 예약하지 않는다.
fn empty_captioned_block_host(para: &Paragraph) -> bool {
    !para.controls.is_empty()
        && para.text.is_empty()
        && crate::renderer::height_measurer::sole_nested_table_in_paragraph(para)
            .is_some_and(|table| {
                table.common.flow_with_text
                    && is_cell_block_table(table)
                    && table.caption.as_ref().is_some_and(|caption| {
                        matches!(caption.direction, CaptionDirection::Top | CaptionDirection::Bottom)
                    })
                    && (crate::renderer::para_has_no_stored_line_segs(para)
                        || super::stored_empty_host_line_position(None, para, table)
                            == Some(super::StoredEmptyHostLine::AtTableTop))
            })
}

pub(crate) fn empty_block_host_owns_cell_metrics(para: &Paragraph) -> bool {
    empty_unrestricted_block_host(para) || empty_captioned_block_host(para)
}

pub(crate) fn reflow_block_cell_flow(
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    dpi: f64,
    table_body_height: impl FnMut(&Table) -> f64,
) -> Option<ReflowBlockCellFlow> {
    reflow_block_cell_flow_with_heights(paragraphs, styles, dpi, None, table_body_height)
}

/// 가시 NO_LS 문단은 실제 셀 폭에서 구성한 글줄의 점유를 받아야 한다.
pub(super) fn reflow_block_cell_flow_with_heights(
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    dpi: f64,
    text_heights: Option<&[f64]>,
    mut table_body_height: impl FnMut(&Table) -> f64,
) -> Option<ReflowBlockCellFlow> {
    match reflow_block_cell_flow_with_heights_with_storage(
        paragraphs,
        styles,
        dpi,
        text_heights,
        |table| Ok(table_body_height(table)),
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}
pub(super) fn reflow_block_cell_flow_with_heights_with_storage<S: crate::storage::Storage>(
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    dpi: f64,
    text_heights: Option<&[f64]>,
    mut table_body_height: impl FnMut(&Table) -> Result<f64, S::Error>,
    storage: &S,
) -> Result<Option<ReflowBlockCellFlow>, S::Error> {
    crate::storage::with_optional(|failure| {
        if !has_reflow_block_cell_host(paragraphs) {
            return None;
        }

        // 혼합 재조판 프레임의 저장 prefix는 첫 줄을 셀의 앞 간격에 연결한다.
        // 원래 본문에서 옮겨 온 첫 vpos를 새 셀의 빈 물리 띠로 더하지 않는다.
        // 저장 줄 사이의 차이와 원본 속성에서 입증된 앞 간격은 그대로 보존한다.
        let stored_origin = paragraphs.first().map_or(0.0, |para| {
            let first = para
                .line_segs
                .first()
                .map_or(0.0, |line| hwpunit_to_px(line.vertical_pos, dpi));
            let before = styles
                .para_styles
                .get(para.para_shape_id as usize)
                .map_or(0.0, |style| style.spacing_before);
            first - crate::renderer::cell_first_para_stored_lead(para, before, dpi)
        });

        let mut flow = ReflowBlockCellFlow {
            paragraph_origins: crate::storage::optional(storage.vec(paragraphs.len()), failure)?,
            origins: crate::storage::optional(
                storage.try_collect(
                    paragraphs
                        .iter()
                        .map(|p| storage.filled(p.controls.len(), None)),
                ),
                failure,
            )?,
            host_bottom: 0.0,
            bottom: 0.0,
            external_bottom: None,
            external_child_splittable: false,
        };
        let mut cursor = 0.0_f64;
        for (pi, para) in paragraphs.iter().enumerate() {
            let style = styles.para_styles.get(para.para_shape_id as usize);
            let last = pi + 1 == paragraphs.len();
            // [hwpx-cowork] 자리차지 표 host 의 앞 간격 0 규칙은 `paragraph_before` 가 맡는다.
            let before = crate::renderer::cell_paragraph_spacing::paragraph_before(
                para,
                pi,
                style.map_or(0.0, |style| style.spacing_before),
                dpi,
            )
            .occupied_before();
            let after = if last {
                0.0
            } else {
                style.map_or(0.0, |style| style.spacing_after)
            };
            cursor += before;
            flow.host_bottom += before;
            let no_ls = crate::renderer::para_has_no_stored_line_segs(para);
            let unrestricted_empty = empty_unrestricted_block_host(para);
            if !no_ls && !unrestricted_empty && !empty_captioned_block_host(para) {
                let top = hwpunit_to_px(para.line_segs.first()?.vertical_pos, dpi) - stored_origin;
                if top < cursor {
                    return None;
                }
                cursor = top;
                flow.host_bottom = top;
                crate::storage::optional(
                    storage.push(&mut flow.paragraph_origins, cursor),
                    failure,
                )?;
                for (li, line) in para.line_segs.iter().enumerate() {
                    let end =
                        hwpunit_to_px(line.vertical_pos.saturating_add(line.line_height), dpi)
                            - stored_origin
                            + if !last || li + 1 < para.line_segs.len() {
                                hwpunit_to_px(line.line_spacing, dpi)
                            } else {
                                0.0
                            };
                    if end < cursor {
                        return None;
                    }
                    cursor = end;
                    flow.host_bottom = end;
                }
            } else {
                let line_height = if para.text.is_empty() {
                    reflow_host_line_height(para, styles, dpi, last)?
                } else {
                    let height = *text_heights?.get(pi)?;
                    if !height.is_finite() || height <= 0.0 {
                        return None;
                    }
                    height
                };
                let mut block_height = 0.0_f64;
                // 제한된(칸 안) 표 가운데 가장 위에서 시작하는 것의 띠 윗끝(세로 오프셋 + 바깥 위여백).
                let mut first_restricted_top = f64::INFINITY;
                for group in crate::storage::optional(
                    super::nested_table_groups_with_storage(para, false, storage),
                    failure,
                )? {
                    let mut group_height = 0.0_f64;
                    for ci in group.controls {
                        let Control::Table(table) = &para.controls[ci] else {
                            continue;
                        };
                        let offset =
                            hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
                        let restricted = table.common.flow_with_text;
                        let preceding = if group.side_by_side {
                            0.0
                        } else {
                            group_height
                        };
                        flow.origins[pi][ci] = Some(ReflowBlockOrigin {
                            host_relative: !restricted,
                            top: if restricted {
                                cursor
                                    + block_height
                                    + preceding
                                    + offset
                                    + hwpunit_to_px(i32::from(table.outer_margin_top), dpi)
                            } else {
                                offset
                            },
                        });
                        let height = offset
                            + crate::storage::optional(table_body_height(table), failure)?
                            + hwpunit_to_px(
                                i32::from(table.outer_margin_top)
                                    + i32::from(table.outer_margin_bottom),
                                dpi,
                            );
                        if restricted {
                            first_restricted_top = first_restricted_top.min(
                                block_height
                                    + preceding
                                    + offset
                                    + hwpunit_to_px(i32::from(table.outer_margin_top), dpi),
                            );
                            group_height = if group.side_by_side {
                                group_height.max(height)
                            } else {
                                group_height + height
                            };
                        } else {
                            flow.external_bottom = Some(
                                flow.external_bottom
                                    .map_or(height, |previous| previous.max(height)),
                            );
                            flow.external_child_splittable |= table.layout_page_break()
                                != crate::model::table::TablePageBreak::None;
                        }
                    }
                    block_height += group_height;
                }
                // [hwpx-cowork] 쪽 영역 제한 해제 표는 바깥에 놓이고 빈 줄은 칸에 남는다.
                // 한/글은 같은 문단에 제한된 표가 있으면 그 표 다음에 빈 줄을 둔다.
                // [hwpx-cowork] 2026-11-26 R7B: 글 앵커 문단의 첫 줄이 제한된 표 띠와 겹치면 그리기는 글을 띠 아래에서 시작한다
                // (`cell_host_topbottom_band_bottom` — 칸 목록 조판의 줄 밀기). 측정도 같은 자리를 세어
                // 문단 점유 = 띠 + 글줄이다(r7bcell cell-tb-table: 글 3000, 행 4382 — 종전 max(줄, 띠) 로 3282, 글이 칸 밖).
                // 줄 원점(`paragraph_origins`)은 문단 위 그대로 둔다 — 띠 몫은 그리기가 더한다. 빈 앵커는 종전 max 규칙.
                // 그리기는 첫 줄 높이와 견준다 — 글 전체 높이 대신 첫 줄(빈 줄 셈과 같은 em 줄)로 견준다.
                let first_line = reflow_host_line_height(para, styles, dpi, true).unwrap_or(line_height);
                let text_pushed = !para.text.trim().is_empty()
                    && block_height > 0.0
                    && first_restricted_top < first_line.min(line_height);
                // [hwpx-cowork] 2026-12-01 K9e: 빈 앵커(측정의 `reflow_block_table_host_occupied_height` 가 받는 host)의 몫은 측정과 같은 셈
                // `block_table_host_band_share`(max(줄 + 아래 간격, 띠) − 아래 간격 — 아래 간격은 밑에서 더함). 종전 max(줄, 띠) + 아래 간격은
                // 띠가 줄 + 간격보다 클 때 간격만큼 다음 문단을 내렸다(mwu2xx 구역 3 표 114 문단 1 14666 ↔ 한/글 14166, 표 136 +500).
                let measured_host = super::reflow_block_table_host_occupied_height(para, 0.0, 0.0, 0.0, dpi).is_some();
                let (line_top, occupied) = if unrestricted_empty {
                    (cursor + block_height, block_height + line_height)
                } else if text_pushed {
                    (cursor, block_height + line_height)
                } else if measured_host {
                    (cursor, super::block_table_host_band_share(line_height, block_height, after))
                } else {
                    (cursor, line_height.max(block_height))
                };
                crate::storage::optional(
                    storage.push(&mut flow.paragraph_origins, line_top),
                    failure,
                )?;
                cursor += occupied;
                flow.host_bottom += line_height;
            }
            cursor += after;
            flow.host_bottom += after;
        }
        flow.bottom = cursor;
        Some(flow)
    })
}

/// 부모 행의 물리 프레임과 공동 앵커 자손들의 최대 점유를 함께 발행한다.
/// 일반 텍스트 형제 칸은 부모 프레임만 소유하며 외부 자식 스트림을 만들지 않는다.
pub(crate) fn supports_reflow_external_table_frame(table: &Table) -> bool {
    super::is_para_topbottom_float(&table.common)
        && !table.common.flow_with_text
        && table.common.layout_vert_align() == VertAlign::Top
        && table.caption.is_none()
        && table.row_count == 1
        && !table.cells.is_empty()
}

pub(crate) fn reflow_external_table_flow(
    table: &Table,
    dpi: f64,
    parent_frame_height: f64,
    mut cell_flow: impl FnMut(&Cell) -> Option<ReflowBlockCellFlow>,
) -> Option<ReflowExternalTableFlow> {
    match reflow_external_table_flow_with_storage(
        table,
        dpi,
        parent_frame_height,
        |cell| Ok(cell_flow(cell)),
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}
pub(crate) fn reflow_external_table_flow_with_storage<S: crate::storage::Storage>(
    table: &Table,
    dpi: f64,
    parent_frame_height: f64,
    mut cell_flow: impl FnMut(&Cell) -> Result<Option<ReflowBlockCellFlow>, S::Error>,
    storage: &S,
) -> Result<Option<ReflowExternalTableFlow>, S::Error> {
    crate::storage::with_optional(|failure| {
        if !supports_reflow_external_table_frame(table)
            || !parent_frame_height.is_finite()
            || parent_frame_height <= 0.0
        {
            return None;
        }
        let mut external_bottom = None::<f64>;
        let mut child_splittable = false;
        for cell in &table.cells {
            if cell.row_span != 1 || cell.text_direction != 0 {
                return None;
            }
            let children = cell
                .paragraphs
                .iter()
                .flat_map(|para| &para.controls)
                .filter(|control| matches!(control, Control::Table(_)))
                .count();
            if children == 0
                && cell
                    .paragraphs
                    .iter()
                    .all(crate::renderer::cell_paragraph_has_only_text_metadata)
            {
                continue;
            }
            // 한 칸의 여러 독립 자식은 일반 컷 원장이 계속 소유한다.
            if children != 1 {
                return None;
            }
            let flow = crate::storage::optional(cell_flow(cell), failure)??;
            if flow
                .origins
                .iter()
                .flatten()
                .flatten()
                .any(|origin| !origin.host_relative)
            {
                return None;
            }
            let child_end = flow.external_bottom?;
            external_bottom = Some(external_bottom.map_or(child_end, |end| end.max(child_end)));
            child_splittable |= flow.external_child_splittable;
        }
        let external_bottom = external_bottom?;
        let outside = hwpunit_to_px(
            i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom),
            dpi,
        );
        let offset = hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
        external_bottom
            .is_finite()
            .then_some(ReflowExternalTableFlow {
                parent_frame_height,
                external_bottom,
                effective_height: parent_frame_height.max(external_bottom - offset - outside),
                child_splittable,
            })
    })
}
