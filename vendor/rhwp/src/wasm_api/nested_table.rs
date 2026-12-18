//! [hwpx-cowork] 2026-12-03 한/글 2022 메뉴 대조(표·그림) 바인딩 — 칸 안 표(중첩) 경로판 표 명령(감사 table.md)·캡션 번호 넣기.
//! 엔진 본체는 `document_core/commands/nested_table_lift.rs`.
use super::{parse_cell_path_arg, HwpDocument};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl HwpDocument {
    /// 칸 안 표에 평면 표 명령을 적용한다.
    ///
    /// - `cell_path_json`: 캐럿의 `cellPath`(깊이 ≥ 2) — 마지막 항목의 `controlIndex` 가 고칠 표, 그 앞 항목들이 그 표를 담은 칸 문단.
    /// - `op`: 평면 API 이름(`insertTableRow`·`deleteTableColumn`·`mergeTableCells`·`splitTableCellInto`·`setCellProperties`·
    ///   `setTableProperties`·`setCellZoneProperties`·`resizeTableCells`·`setTableCellFormula`·`evaluateTableFormula`·
    ///   `getCellInfo`·`getTableProperties` …).
    /// - `args_json`: 평면 API 에서 (구역, 문단, 컨트롤) 뒤에 오는 인자들의 JSON 배열.
    ///
    /// 반환은 같은 이름 평면 API 의 반환(JSON 글)과 같다.
    #[wasm_bindgen(js_name = tableOpByPath)]
    pub fn table_op_by_path(
        &mut self,
        section_idx: u32,
        parent_para_idx: u32,
        cell_path_json: &str,
        op: &str,
        args_json: &str,
    ) -> Result<String, JsValue> {
        let path = parse_cell_path_arg(cell_path_json)?;
        let args: Vec<serde_json::Value> = serde_json::from_str(args_json)
            .map_err(|e| JsValue::from_str(&format!("인자 JSON 오류: {e}")))?;
        self.core
            .table_op_by_path_native(section_idx as usize, parent_para_idx as usize, &path, op, &args)
            .map_err(|e| e.into())
    }

    /// [hwpx-cowork] 2026-12-03 캡션 번호 넣기 — 캡션 안 캐럿 자리에 그 개체 번호 종류의 자동 번호를 끼운다.
    /// `json`: `{"sec","para","cellPath":[…캡션을 가진 개체까지(표 캡션은 cellIndex 65534)…],"charOffset"}`.
    /// 반환: `{"ok":true,"charOffset":N}`(번호 뒤 캐럿 자리). 엔진 본체는 `document_core/commands/code_controls.rs`.
    #[wasm_bindgen(js_name = insertCaptionNumber)]
    pub fn insert_caption_number(&mut self, json: &str) -> Result<String, JsValue> {
        self.core.insert_caption_number_native(json).map_err(|e| e.into())
    }
}
