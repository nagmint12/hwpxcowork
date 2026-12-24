//! 줄 나눔 엔진 (Line Breaking Engine)
//!
//! 문단 텍스트를 토큰화하고 줄 나눔을 수행한다.
//! 한글 어절/글자, 영어 단어/하이픈, CJK 개별 분할을 지원한다.

use super::picture_anchor_projection::{self, FramePurpose};
use super::supplemental_clusters::ParagraphMetricScope;
use super::{char_lang_slot, find_active_char_shape, is_lang_neutral, ComposedParagraph};
use crate::model::control::{Control, CTRL_CHAR_CODE_UNITS};
use crate::model::paragraph::{CharShapeRef, ColumnBreakType, LineSeg, Paragraph, SpaceMetric};
use crate::model::style::{Alignment, HeadType, LineSpacingType};
use crate::renderer::equation_tac_flow::indent_leaves_line_room_hwp;
use crate::renderer::layout::{
    estimate_text_width, estimate_text_width_unrounded, glyph_letter_spacing_advance,
    hancom_regenerated_space_width, is_cjk_char, kopub_space_advance_em, local_grid_letter_spacing_px, resolved_letter_spacing,
};
use crate::renderer::layout_frame::{FrameRowMetrics, LayoutFrame, ParagraphBox, RowSegment};
use crate::renderer::style_resolver::storage::{Storage, Unbounded};
use crate::renderer::style_resolver::{
    detect_lang_category, is_latin_slot_symbol, ResolvedParaStyle, ResolvedStyleSet,
};
use crate::renderer::{hwpunit_to_px, px_to_hwpunit};
use std::ops::Range;

mod inline_frame_input;
mod list_marker_metrics;
pub(super) use list_marker_metrics::heading_font_size_px;
mod stored_external_geometry;
mod carve_height;
mod word_line_metrics;
pub(crate) use word_line_metrics::{
    bottom_object_baseline, bottom_picture_text_metrics, font_metric_mode, object_row_metrics,
    font_rise_and_fall, text_item_metrics, PictureTextMetrics,
};
use stored_external_geometry::stored_rows_require_external_geometry;
// [hwpx-cowork] 2026-11-28 줄 조각 K3a(구조 정리 1단계 — 결과 그대로): 이 파일의 줄 조각 몫 줄 범위를
// 아래 하위 모듈로 옮겼다(이름·인자·몸통·차례 그대로). 이 파일에서만 보이던 함수는 `pub(super)`, composer 에 보이던
// `pub(super)` 함수는 `pub(in crate::renderer::composer)` 로 적어 보이는 범위를 그대로 두고, 아래 glob 다시 내보내기로
// 예전 이름(`line_breaking::…`)을 살린다. 줄 메트릭 몫(`line_metrics`)·단 몫(`line_fill`)은 K3b·K3c.
#[path = "../line_pieces/records.rs"]
mod piece_records; // 줄 자리·가로 조각 깎기 기록 거르기 — 개체 분류
#[path = "line_build.rs"]
mod line_build; // 줄 고리
#[path = "line_list.rs"]
pub(super) mod line_list; // [hwpx-cowork] 2026-12-23 목록 조판의 줄
#[path = "../line_pieces/stored.rs"]
mod piece_stored; // 차수 뒤 줄 다시 나눔 저장 줄 받기
#[path = "line_build/picture_band.rs"]
mod picture_band; // line_build 갈래(그림 앵커 틀)
#[path = "line_build/reflow.rs"]
mod reflow; // line_build 다른 진입(틀 없음)
#[path = "line_build/vpos_chain.rs"]
mod vpos_chain; // 줄 기록 y 이어 쓰기
pub(crate) use self::line_build::*;
pub(crate) use self::picture_band::*;
pub(crate) use self::piece_records::*;
pub(crate) use self::piece_stored::*;
pub(crate) use self::reflow::*;
pub(crate) use self::vpos_chain::*;
// [hwpx-cowork] 2026-11-28 줄 메트릭 K3b(구조 정리 1단계 — 결과 그대로): 줄 메트릭 몫(줄 메트릭)을 같은 꼴로 옮겼다 —
// 하위 모듈(`#[path]`) + `use super::*;` + glob 다시 내보내기, 몸통 글자 그대로. 단 몫(`line_fill`)은 K3c.
#[path = "line_metrics/items.rs"]
mod metric_items; // 글자·개체 항목 높이(차지 높이·폭)
#[path = "line_metrics/grid.rs"]
mod metric_grid; // 격자 줄 간격 들머리/글상자 격자
#[path = "line_metrics/row.rs"]
mod metric_row; // 줄 집계·기준선
#[path = "line_metrics/stored.rs"]
mod metric_stored; // 저장 줄 메트릭
#[path = "line_metrics/spacing.rs"]
pub(crate) mod line_spacing; // 줄 간격·격자 셈 줄 간격·전진 (K5m: 들머리 `spacing`·`advance` 를 composer 밖에서 부르게 pub(crate))
pub(crate) use self::line_spacing::*;
pub(crate) use self::metric_grid::*;
pub(crate) use self::metric_items::*;
pub(crate) use self::metric_row::*;
pub(crate) use self::metric_stored::*;
// [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): 단 몫(줄 채우기 `line_fill`)을 같은 꼴로
// 옮겼다 — 하위 모듈(`#[path]`) + `use super::*;` + glob 다시 내보내기, 몸통 글자 그대로. 이것으로 K3a–K3c 끝.
#[path = "line_fill/tokens.rs"]
mod line_fill_tokens; // 첫 글자 수용·조각 채움 토큰·금칙
#[path = "line_fill/measure.rs"]
mod line_fill_measure; // 조각 하나 채우기 토큰 폭
#[path = "line_fill/projection.rs"]
mod line_fill_projection; // 첫 글자 수용·조각 채움 문단 투영·커닝
#[path = "line_fill/fit.rs"]
mod line_fill_fit; // 첫 글자 수용·조각 채움·넘침 허용 글자 판정 맞춤 판정
#[path = "line_fill/fill.rs"]
mod line_fill_fill; // 첫 글자 수용·조각 채움 줄 채우기
#[path = "line_fill/positions.rs"]
mod line_fill_positions; // 첫 글자 수용·조각 채움 글자 자리
#[path = "line_fill/stamps.rs"]
mod line_fill_stamps; // 첫 글자 수용·조각 채움 들여쓰기 표지·필드 토큰
use self::line_fill_fill::*;
pub(crate) use self::line_fill_fit::*;
use self::line_fill_measure::*;
use self::line_fill_positions::*;
pub(in crate::renderer::composer) use self::line_fill_projection::*;
pub(crate) use self::line_fill_stamps::*;
pub(crate) use self::line_fill_tokens::*;

#[path = "inline_control_flow.rs"]
mod inline_control_flow;
use inline_control_flow::{flow_inline_controls, flow_inline_controls_with_storage, push_crossref_display_controls, push_note_marker_controls, FlowInlineControl};

#[cfg(test)]
#[path = "line_build/frame_reflow_tests.rs"]
mod frame_reflow_tests; // 줄 조각 K3a — 옮긴 시험 모듈

#[cfg(test)]
#[path = "line_metrics/object_row_spacing_tests.rs"]
mod object_row_spacing_tests; // 줄 메트릭 K3b — 옮긴 시험 모듈

#[cfg(test)]
#[path = "line_fill/fill_cursor_tests.rs"]
mod fill_cursor_tests; // 단 K3c — 옮긴 시험 모듈

#[cfg(test)]
#[path = "line_fill/utf16_offset_tests.rs"]
mod utf16_offset_tests; // 단 K3c — 옮긴 시험 모듈
