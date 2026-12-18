//! [hwpx-cowork] upstream v0.9.2 #9292: 표 칸·글상자·머리말/꼬리말 안 직선의 끝점을
//! 경로로 옮긴다(`moveLineEndpointByPath`).
//!
//! 본문 직선은 `move_line_endpoint_native`(common.rs)가 맡는다. 그 함수는 구역 문단만 찾으므로
//! 칸·머리말 안 직선은 편집기가 엉뚱한 본문 컨트롤을 가리키거나 오류를 삼켰다.
//! upstream 은 끝점 계산을 common.rs 의 `set_line_endpoints` 로 떼어 두 함수가 함께 쓰지만,
//! 이 갈래는 common.rs 를 고치지 않으므로 같은 계산을 이 파일의 `set_line_endpoints` 에 둔다
//! (두 곳의 계산은 같아야 한다 — 하나로 합치는 것은 남은 일).
//!
//! 한컴 12.30 은 머리말을 고치며 고른 머리말 직선에도 끝점 손잡이를 두고 끌어 옮긴다
//! (upstream `tests/cases/line_endpoint_by_path.rs` 머리말 근거).

use crate::document_core::DocumentCore;
use crate::error::HwpError;
use crate::model::control::Control;
use crate::model::shape::ShapeObject;

impl DocumentCore {
    /// 직선 끝점 이동의 경로판: `cell_path_json` 이 가리키는 문단(표 칸·글상자·머리말/꼬리말)의
    /// `control_idx` 직선의 시작/끝점을 그 개체의 오프셋 기준 HWPUNIT 좌표로 정한다.
    ///
    /// 경로 꼴은 다른 by-path API 와 같다 — `[{"controlIndex","cellIndex","cellParaIndex"}, …]`
    /// (짧은 꼴 `controlIdx`·`cellIdx`·`cellParaIdx` 도 받는다). 머리말은
    /// `parent_para_idx` = 머리말 컨트롤이 든 본문 문단, 경로 `[{머리말 컨트롤, 0, 머리말 문단}]`.
    #[allow(clippy::too_many_arguments)]
    pub fn move_line_endpoint_by_path_native(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        cell_path_json: &str,
        control_idx: usize,
        start_x: i32,
        start_y: i32,
        end_x: i32,
        end_y: i32,
    ) -> Result<String, HwpError> {
        let path = parse_line_path_json(cell_path_json)?;
        {
            let section = self
                .document
                .sections
                .get_mut(section_idx)
                .ok_or_else(|| HwpError::RenderError("구역 범위 초과".to_string()))?;
            let para = Self::resolve_cell_paragraph_mut(section, parent_para_idx, &path)?;
            let ctrl = para
                .controls
                .get_mut(control_idx)
                .ok_or_else(|| HwpError::RenderError("컨트롤 범위 초과".to_string()))?;
            set_line_endpoints(ctrl, start_x, start_y, end_x, end_y)?;
            section.raw_stream = None;
        }
        // 다른 경로판 개체 편집(set_cell_shape_properties_by_path_native)과 같은 마무리:
        // 로드 원본 캐시를 개체 편집 규칙으로 정리하고, 쪽 트리 캐시를 버린다.
        self.finish_loaded_source_cache_after_object_edit(section_idx);
        self.paginate_if_needed();
        self.invalidate_page_tree_cache();
        self.update_connectors_in_section(section_idx);
        Ok("{\"ok\":true}".to_string())
    }
}

/// upstream `parse_cell_path_json`(table.rs, 이 모듈에서는 보이지 않는 private 함수)과 같은 풀이.
/// 빈 경로는 거절한다 — 본문 직선은 `move_line_endpoint_native` 를 쓴다.
fn parse_line_path_json(json: &str) -> Result<Vec<(usize, usize, usize)>, HwpError> {
    let entries = serde_json::from_str::<Vec<serde_json::Value>>(json)
        .map_err(|e| HwpError::RenderError(format!("cell_path JSON 파싱 실패: {}", e)))?;
    let field = |v: &serde_json::Value, long: &str, short: &str| {
        v.get(long)
            .or_else(|| v.get(short))
            .and_then(|x| x.as_u64())
            .unwrap_or(0) as usize
    };
    let path: Vec<(usize, usize, usize)> = entries
        .iter()
        .map(|v| {
            (
                field(v, "controlIndex", "controlIdx"),
                field(v, "cellIndex", "cellIdx"),
                field(v, "cellParaIndex", "cellParaIdx"),
            )
        })
        .collect();
    if path.is_empty() {
        return Err(HwpError::RenderError(
            "cell_path 가 비어있습니다".to_string(),
        ));
    }
    Ok(path)
}

/// 직선의 시작/끝점을 HWPUNIT 좌표로 정한다(위치·크기·저장 끝점을 함께 맞춘다).
/// `move_line_endpoint_native`(common.rs)의 계산과 같다.
fn set_line_endpoints(
    ctrl: &mut Control,
    start_x: i32,
    start_y: i32,
    end_x: i32,
    end_y: i32,
) -> Result<(), HwpError> {
    let line = match ctrl {
        Control::Shape(ref mut s) => match s.as_mut() {
            ShapeObject::Line(ref mut l) => l,
            _ => return Err(HwpError::RenderError("직선이 아닙니다".to_string())),
        },
        _ => return Err(HwpError::RenderError("Shape이 아닙니다".to_string())),
    };

    let min_x = start_x.min(end_x);
    let min_y = start_y.min(end_y);
    let w = (start_x - end_x).abs().max(1);
    let h = (start_y - end_y).abs().max(0);

    line.common.horizontal_offset = min_x as u32;
    line.common.vertical_offset = min_y as u32;
    line.common.width = w as u32;
    line.common.height = h.max(1) as u32;
    line.start.x = start_x - min_x;
    line.start.y = start_y - min_y;
    line.end.x = end_x - min_x;
    line.end.y = end_y - min_y;

    line.drawing.shape_attr.current_width = w as u32;
    line.drawing.shape_attr.original_width = w as u32;
    line.drawing.shape_attr.current_height = h.max(1) as u32;
    line.drawing.shape_attr.original_height = h.max(1) as u32;
    line.drawing.shape_attr.rotation_center.x = w / 2;
    line.drawing.shape_attr.rotation_center.y = h / 2;
    line.drawing.shape_attr.raw_rendering = Vec::new();
    Ok(())
}
