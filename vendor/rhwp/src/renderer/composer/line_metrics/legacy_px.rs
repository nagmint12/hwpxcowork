//! [hwpx-cowork] 2026-11-28 줄 메트릭 K9c-2 ⓟ(구조 정리 2단계 — 결과 그대로 `legacy_px` 행·지휘 결정): `renderer/mod.rs` 에서 옮긴
//! 줄 메트릭 줄 메트릭 px 자리 셋 — `corrected_line_metrics_for_source`(저장 줄 높이·간격 px 보정)·`stored_picture_guide_line_height_px`
//! (저장 그림 안내 줄 높이)·`tac_object_stack_line_metrics_with_storage`(저장 줄 없는 글자처럼 개체 줄).
//! 모듈 자리는 `crate::renderer::legacy_px`(`renderer/mod.rs` 의 `#[path]`) — `use super::*;` 로 예전 이름공간을 그대로 보므로
//! 몸통은 한 글자도 바꾸지 않았다. 예전 이름(`crate::renderer::…`)은 `renderer/mod.rs` 의 `pub use legacy_px::*;` 가 살린다.
//! 같은 무리의 나머지(`corrected_line_height`·`corrected_line_metrics`·`corrected_line_height_for_variant_synthetic`·
//! `tac_object_stack_line_metrics`·`tac_table_host_line_metrics`)는 아직 mod.rs — 다음 묶음.

use super::*;

/// 저장된 순수 텍스트 줄은 `vertsize`에 내부 여백이 포함되어도 한컴의 줄 진행이
/// `textheight + spacing`에 맞춰지는 사례가 있다. IR 값은 보존하고 렌더/조판용
/// line height만 낮춘다.
#[inline]
pub fn corrected_line_metrics_for_source(
    raw_lh: f64,
    raw_text_height: f64,
    raw_ls: f64,
    max_fs: f64,
    ls_type: LineSpacingType,
    ls_val: f64,
    use_stored_text_height: bool,
    source_metrics_reflow_eligible: bool,
) -> (f64, f64) {
    if source_line_metrics_need_reflow(
        raw_lh,
        raw_text_height,
        max_fs,
        ls_type,
        ls_val,
        source_metrics_reflow_eligible,
    ) {
        return corrected_line_metrics(0.0, 0.0, max_fs, ls_type, ls_val);
    }

    let (lh, ls) = corrected_line_metrics(raw_lh, raw_ls, max_fs, ls_type, ls_val);
    if use_stored_text_height
        && raw_text_height > 0.0
        && raw_text_height < lh
        && (max_fs <= 0.0 || raw_text_height + 0.5 >= max_fs * 0.8)
    {
        (raw_text_height, ls)
    } else {
        (lh, ls)
    }
}

/// 원본의 다음 줄 원점이 닫는 안내 줄 슬롯. 문단 전체 그림 높이를
/// 앞 안내 줄의 소유로 취급하지 않는다. 같은 text_start의 그림 줄과
/// 재조판 줄은 이 계약으로 축소하지 않는다.
pub(crate) fn stored_picture_guide_line_height_px(
    para: &crate::model::paragraph::Paragraph,
    composed: &composer::ComposedParagraph,
    line_index: usize,
    dpi: f64,
) -> Option<f64> {
    use crate::model::{control::Control, paragraph::LineSeg};

    if para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || composed.lines.len() != para.line_segs.len()
    {
        return None;
    }
    let line = para.line_segs.get(line_index)?;
    let next = para.line_segs.get(line_index + 1)?;
    if (line.tag | next.tag) & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.vertical_pos < 0
        || line.text_height <= 0
        || line.text_height >= line.line_height
        || line.line_spacing < 0
        || next.text_start <= line.text_start
        || line
            .vertical_pos
            .checked_add(line.text_height)?
            .checked_add(line.line_spacing)?
            != next.vertical_pos
    {
        return None;
    }
    let mut next_picture_owns_height = false;
    for (index, control) in para.controls.iter().enumerate() {
        let owner = layout::control_line_seg_index(para, index);
        let inline = match control {
            Control::Picture(picture) => picture.common.treat_as_char,
            Control::Shape(shape) => shape.common().treat_as_char,
            Control::Table(table) => table.common.treat_as_char,
            _ => false,
        };
        if inline && owner == Some(line_index) {
            return None;
        }
        if let Control::Picture(picture) = control {
            next_picture_owns_height |= picture.common.treat_as_char
                && owner == Some(line_index + 1)
                && i64::from(picture.common.height) == i64::from(line.line_height)
                && next.line_height == line.line_height;
        }
    }
    next_picture_owns_height.then(|| hwpunit_to_px(line.text_height, dpi))
}

pub(crate) fn tac_object_stack_line_metrics_with_storage<S: crate::storage::Storage>(
    para: &crate::model::paragraph::Paragraph,
    dpi: f64,
    available_width_px: Option<f64>,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    para_style: Option<&crate::renderer::style_resolver::ResolvedParaStyle>,
    storage: &S,
) -> Result<Option<Vec<(f64, f64)>>, S::Error> {
    use crate::model::control::Control;
    if !para_has_no_stored_line_segs(para) {
        return Ok(None);
    }
    let objs: Vec<(f64, f64)> = storage.collect(para.controls.iter().filter_map(|c| {
        let common = match c {
            Control::Picture(pic) if pic.common.treat_as_char => &pic.common,
            Control::Shape(s) if s.common().treat_as_char => s.common(),
            _ => return None,
        };
        let w = hwpunit_to_px(common.width as i32, dpi);
        let h = hwpunit_to_px(common.height as i32, dpi);
        (h > 0.5).then_some((w, h))
    }))?;
    if objs.is_empty() {
        return Ok(None);
    }
    let leading = tac_object_stack_line_leading_px(para, styles, para_style);
    let avail = available_width_px.unwrap_or(f64::INFINITY).max(1.0);
    let mut lines: Vec<(f64, f64)> = Vec::new();
    let mut line_w = 0.0f64;
    let mut line_h = 0.0f64;
    for (w, h) in objs {
        if line_w > 0.0 && line_w + w > avail + 0.5 {
            storage.push(&mut lines, (line_h, leading))?;
            line_w = 0.0;
            line_h = 0.0;
        }
        line_w += w;
        line_h = line_h.max(h);
    }
    if line_h > 0.0 {
        storage.push(&mut lines, (line_h, leading))?;
    }
    Ok((!lines.is_empty()).then_some(lines))
}
