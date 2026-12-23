//! [hwpx-cowork] 2026-12-03 칸 안 표(중첩, 셀 경로 깊이 2 이상)에 평면 표 명령을 그대로 쓰는 길(한/글 2022 메뉴 대조
//! 감사 `artifacts/menu-parity-20261202/audit/table.md`).
//!
//! 평면 표 명령(`insert_table_row_native`·`set_cell_properties_native`·`merge_table_cells_native` …)은 `(구역, 문단, 컨트롤)`
//! 로 최상위 표만 닿는다. 편집기는 칸 안 표에 캐럿이 있어도 바깥 표 주소를 넘겨 **바깥 표를 고쳤다**(감사 07-out.txt).
//! 명령마다 경로판을 새로 짜면 테두리·칸 영역·계산식 같은 큰 몸을 두 벌 들게 되므로, 여기서는 중첩 표를 잠시
//! 바깥 표 자리(최상위 문단의 `path[0]` 컨트롤 칸)로 **옮겨 놓고** 같은 평면 명령을 부른 뒤 제자리로 돌린다.
//!
//! 안전 조건:
//! - 옮기기 전에 밀린 칸 범위 서식·칸 vpos·행 입력을 끝낸다(그것들은 최상위 표 주소를 들고 있다).
//! - 옮겨 놓은 동안은 묶음 모드(`batch_mode`, 장부 없음)라 행 창·열 창·쪽 나눔이 돌지 않는다(`certified_row_table`·
//!   `column_edit_before`·`paginate_if_needed` 가 묶음이면 건너뛴다) — 최상위 표의 쪽 기록을 중첩 표 값으로 덮지 않는다.
//! - 평면 명령이 최상위 문단 저장 줄(`line_segs`)을 다시 잰 경우(글자처럼 취급 표 캡션 등)는 그 값을 되돌린다.
//! - 돌린 뒤에는 표 크기가 바뀌었으면 중첩 표를 담은 칸 문단을 경로로 다시 재고, 구역을 다시 조판·쪽 나눔한다.
use crate::document_core::layout_coordinator::LayoutChange;
use crate::document_core::DocumentCore;
use crate::error::HwpError;
use crate::model::control::Control;

/// 옮겨 놓은 상태 — `lower_nested_table` 이 이것으로 되돌린다.
pub(crate) struct LiftedNestedTable {
    section: usize,
    para: usize,
    /// 최상위 문단에서 중첩 표가 잠시 앉은 컨트롤 칸(= 경로 첫 항목의 컨트롤).
    top_control: usize,
    path: Vec<(usize, usize, usize)>,
    /// 원래 그 자리에 있던 바깥 개체(중첩 표 자리는 빈 표식으로 막아 둠).
    outer: Control,
    saved_line_segs: Vec<Vec<crate::model::paragraph::LineSeg>>,
    saved_batch_mode: bool,
    saved_batch_row_edits: Option<crate::document_core::table_window::BatchRowEdits>,
    event_log_len: usize,
    size_before: (u32, u32),
}

impl LiftedNestedTable {
    pub(crate) fn top_control(&self) -> usize {
        self.top_control
    }
}

impl DocumentCore {
    /// 셀 경로(깊이 ≥ 2, 마지막 항목의 컨트롤이 표)의 표를 최상위 `path[0]` 컨트롤 자리로 옮긴다.
    pub(crate) fn lift_nested_table(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        path: &[(usize, usize, usize)],
    ) -> Result<LiftedNestedTable, HwpError> {
        if path.len() < 2 {
            return Err(HwpError::RenderError("칸 안 표 경로는 깊이 2 이상이어야 합니다".into()));
        }
        // 밀린 작업은 최상위 표 주소를 들고 있다 — 옮기기 전에 끝낸다.
        self.finish_cell_range_passes();
        self.flush_cell_format_vpos();
        self.settle_row_text();

        let depth = path.len() - 1;
        let inner_ci = path[depth].0;
        let top_control = path[0].0;
        let section = self
            .document
            .sections
            .get(section_idx)
            .ok_or_else(|| HwpError::RenderError(format!("구역 {} 범위 초과", section_idx)))?;
        let top = section
            .paragraphs
            .get(parent_para_idx)
            .ok_or_else(|| HwpError::RenderError(format!("문단 {} 범위 초과", parent_para_idx)))?;
        if top_control >= top.controls.len() {
            return Err(HwpError::RenderError(format!("컨트롤 {} 범위 초과", top_control)));
        }
        let saved_line_segs = section.paragraphs.iter().map(|p| p.line_segs.clone()).collect();

        let host = self.get_cell_paragraph_mut_by_path(section_idx, parent_para_idx, &path[..depth])?;
        let size_before = match host.controls.get(inner_ci) {
            Some(Control::Table(t)) => (t.common.width, t.common.height),
            _ => {
                return Err(HwpError::RenderError(format!(
                    "경로[{}]: controls[{}]가 표가 아닙니다",
                    depth, inner_ci
                )))
            }
        };
        let placeholder = Control::Bookmark(Default::default());
        let nested = std::mem::replace(&mut host.controls[inner_ci], placeholder);
        let outer = std::mem::replace(
            &mut self.document.sections[section_idx].paragraphs[parent_para_idx].controls[top_control],
            nested,
        );

        let saved_batch_mode = std::mem::replace(&mut self.batch_mode, true);
        let saved_batch_row_edits = self.batch_row_edits.take();
        Ok(LiftedNestedTable {
            section: section_idx,
            para: parent_para_idx,
            top_control,
            path: path.to_vec(),
            outer,
            saved_line_segs,
            saved_batch_mode,
            saved_batch_row_edits,
            event_log_len: self.event_log.len(),
            size_before,
        })
    }

    /// `lift_nested_table` 을 되돌린다. `mutated` 면 칸 문단·구역을 다시 조판하고 쪽을 나눈다.
    pub(crate) fn lower_nested_table(&mut self, lifted: LiftedNestedTable, mutated: bool) {
        let LiftedNestedTable {
            section,
            para,
            top_control,
            path,
            outer,
            saved_line_segs,
            saved_batch_mode,
            saved_batch_row_edits,
            event_log_len,
            size_before,
        } = lifted;
        let nested = std::mem::replace(
            &mut self.document.sections[section].paragraphs[para].controls[top_control],
            outer,
        );
        let size_after = match &nested {
            Control::Table(t) => (t.common.width, t.common.height),
            _ => size_before,
        };
        let depth = path.len() - 1;
        let inner_ci = path[depth].0;
        if let Ok(host) = self.get_cell_paragraph_mut_by_path(section, para, &path[..depth]) {
            if let Some(slot) = host.controls.get_mut(inner_ci) {
                *slot = nested;
            }
        }
        self.batch_mode = saved_batch_mode;
        self.batch_row_edits = saved_batch_row_edits;
        // 평면 명령의 사건 기록은 최상위 표 주소라 틀린 알림이 된다 — 버린다.
        self.event_log.truncate(event_log_len);
        if !mutated {
            return;
        }
        // 평면 명령이 최상위 문단 저장 줄을 중첩 표 크기로 다시 잰 경우(글자처럼 취급 표 캡션·호스트 줄) 되돌린다.
        let paragraphs = &mut self.document.sections[section].paragraphs;
        if paragraphs.len() == saved_line_segs.len() {
            for (p, segs) in paragraphs.iter_mut().zip(saved_line_segs) {
                p.line_segs = segs;
            }
        }
        // 표 크기가 바뀌었으면 중첩 표를 담은 칸 문단(과 그 뒤 칸 문단 자리)을 경로로 다시 잰다.
        if size_after != size_before {
            let host_path = &path[..depth];
            let host_cpi = host_path[host_path.len() - 1].2;
            self.reflow_cell_paragraph_by_path(section, para, host_path, host_cpi);
            self.recalculate_cell_paragraph_vpos_by_path(section, para, host_path, host_cpi, None);
        }
        self.document.sections[section].raw_stream = None;
        self.mark_cell_control_dirty(section, para, top_control);
        self.layout_engine.clear_layout_caches();
        self.recompose_changed(section, LayoutChange::Paragraph(para));
        self.paginate_if_needed();
    }
}

/// 칸 안 표 경로판으로 받는 평면 표 명령 이름(편집기 `WasmBridge` 가 부르는 HwpDocument 메서드 이름과 같다).
/// 읽기 명령은 옮겨 놓았다 돌리기만 하고 다시 조판하지 않는다.
const READ_OPS: [&str; 6] = [
    "getCellInfo",
    "getTableDimensions",
    "getCellProperties",
    "getCellOwnProperties",
    "getTableProperties",
    "getTableCellFormula",
];

fn arg_u(args: &[serde_json::Value], i: usize) -> Result<usize, HwpError> {
    args.get(i)
        .and_then(|v| v.as_u64())
        .map(|v| v as usize)
        .ok_or_else(|| HwpError::RenderError(format!("인자 {} 는 0 이상 정수여야 합니다", i)))
}

fn arg_b(args: &[serde_json::Value], i: usize) -> Result<bool, HwpError> {
    args.get(i)
        .and_then(|v| v.as_bool())
        .ok_or_else(|| HwpError::RenderError(format!("인자 {} 는 참/거짓이어야 합니다", i)))
}

fn arg_s(args: &[serde_json::Value], i: usize) -> Result<&str, HwpError> {
    args.get(i)
        .and_then(|v| v.as_str())
        .ok_or_else(|| HwpError::RenderError(format!("인자 {} 는 글이어야 합니다", i)))
}

impl DocumentCore {
    /// 칸 안 표(경로 깊이 ≥ 2)에 평면 표 명령 `op`(인자 `args` = 평면 API 에서 구역·문단·컨트롤 뒤 인자들)를 적용한다.
    /// 반환은 평면 API 와 같은 JSON 글.
    pub fn table_op_by_path_native(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        path: &[(usize, usize, usize)],
        op: &str,
        args: &[serde_json::Value],
    ) -> Result<String, HwpError> {
        if !READ_OPS.contains(&op) && !MUTATING_OPS.contains(&op) {
            return Err(HwpError::RenderError(format!("칸 안 표 경로판으로 받지 않는 명령: {}", op)));
        }
        let lifted = self.lift_nested_table(section_idx, parent_para_idx, path)?;
        let ci = lifted.top_control();
        let result = self.dispatch_flat_table_op(section_idx, parent_para_idx, ci, op, args);
        // 실패해도 평면 명령이 일부를 바꿨을 수 있다 — 바꾸는 명령이면 늘 다시 조판한다.
        self.lower_nested_table(lifted, MUTATING_OPS.contains(&op));
        result
    }

    fn dispatch_flat_table_op(
        &mut self,
        s: usize,
        p: usize,
        c: usize,
        op: &str,
        a: &[serde_json::Value],
    ) -> Result<String, HwpError> {
        let u16a = |i: usize| arg_u(a, i).map(|v| v as u16);
        match op {
            "getCellInfo" => self.get_cell_info_native(s, p, c, arg_u(a, 0)?),
            "getTableDimensions" => self.get_table_dimensions_native(s, p, c),
            "getCellProperties" => self.get_cell_properties_native(s, p, c, arg_u(a, 0)?),
            "getCellOwnProperties" => self.get_cell_own_properties_native(s, p, c, arg_u(a, 0)?),
            "getTableProperties" => self.get_table_properties_native(s, p, c),
            "getTableCellFormula" => self.get_table_cell_formula(s, p, c, arg_u(a, 0)?),
            "insertTableRow" => self.insert_table_row_native(s, p, c, u16a(0)?, arg_b(a, 1)?),
            "insertTableColumn" => self.insert_table_column_native(s, p, c, u16a(0)?, arg_b(a, 1)?),
            "deleteTableRow" => self.delete_table_row_native(s, p, c, u16a(0)?),
            "deleteTableColumn" => self.delete_table_column_native(s, p, c, u16a(0)?),
            "mergeTableCells" => {
                self.merge_table_cells_native(s, p, c, u16a(0)?, u16a(1)?, u16a(2)?, u16a(3)?)
            }
            "splitTableCell" => self.split_table_cell_native(s, p, c, u16a(0)?, u16a(1)?),
            "splitTableCellInto" => self.split_table_cell_into_native(
                s, p, c, u16a(0)?, u16a(1)?, u16a(2)?, u16a(3)?, arg_b(a, 4)?, arg_b(a, 5)?,
            ),
            "splitTableCellsInRange" => self.split_table_cells_in_range_native(
                s, p, c, u16a(0)?, u16a(1)?, u16a(2)?, u16a(3)?, u16a(4)?, u16a(5)?, arg_b(a, 6)?,
            ),
            "setCellProperties" => self.set_cell_properties_native(s, p, c, arg_u(a, 0)?, arg_s(a, 1)?),
            "setTableProperties" => self.set_table_properties_native(s, p, c, arg_s(a, 0)?),
            "setCellZoneProperties" => self.set_cell_zone_properties_native(
                s, p, c, u16a(0)?, u16a(1)?, u16a(2)?, u16a(3)?, arg_s(a, 4)?,
            ),
            "resizeTableCells" => self.resize_table_cells_native(s, p, c, arg_s(a, 0)?),
            // [hwpx-cowork] 셀 블록 T는 캐럿이 있는 표를 뒤집는다. 바깥 표의 격자와 셀 순서를 보존한다.
            "swapTable" => self.swap_table_native(s, p, c, u8::try_from(arg_u(a, 0)?)
                .map_err(|_| HwpError::RenderError("표 뒤집기 종류 범위 초과".into()))?),
            "equalizeTableCellSizes" => {
                let axis = match arg_s(a, 4)? {
                    "width" => crate::model::table::CellSizeAxis::Width,
                    "height" => crate::model::table::CellSizeAxis::Height,
                    _ => return Err(HwpError::RenderError("axis는 width 또는 height입니다".into())),
                };
                self.equalize_table_cell_sizes_native(
                    s, p, c, (u16a(0)?, u16a(1)?, u16a(2)?, u16a(3)?), axis,
                )
            }
            "setTableCellFormula" => {
                self.set_table_cell_formula(s, p, c, arg_u(a, 0)?, arg_s(a, 1)?, arg_s(a, 2)?)
            }
            "setTableCellFormulaEx" => self.set_table_cell_formula_ex(
                s, p, c, arg_u(a, 0)?, arg_s(a, 1)?, arg_s(a, 2)?, arg_b(a, 3)?,
            ),
            "evaluateTableFormula" => self.evaluate_table_formula(
                s, p, c, arg_u(a, 0)?, arg_u(a, 1)?, arg_s(a, 2)?, arg_b(a, 3)?,
            ),
            _ => Err(HwpError::RenderError(format!("칸 안 표 경로판으로 받지 않는 명령: {}", op))),
        }
    }
}

const MUTATING_OPS: [&str; 17] = [
    "swapTable",
    "insertTableRow",
    "insertTableColumn",
    "deleteTableRow",
    "deleteTableColumn",
    "mergeTableCells",
    "splitTableCell",
    "splitTableCellInto",
    "splitTableCellsInRange",
    "setCellProperties",
    "setTableProperties",
    "setCellZoneProperties",
    "resizeTableCells",
    "equalizeTableCellSizes",
    "setTableCellFormula",
    "setTableCellFormulaEx",
    "evaluateTableFormula",
];

#[cfg(test)]
mod tests {
    //! 칸 안 표 경로판 표 명령: 안쪽 표만 바뀌고 바깥 표는 그대로인지(감사 07-out.txt 의 증상 — 바깥 표에 줄이 더해짐 — 의 반대).
    use crate::model::control::Control;
    use crate::model::table::{Table, VerticalAlign};
    use crate::wasm_api::HwpDocument;
    use serde_json::json;

    /// 2×2 본문 표의 첫 칸에 2×2 칸 안 표. 반환: (문서, 안쪽 표 경로).
    fn nested_doc() -> (HwpDocument, Vec<(usize, usize, usize)>) {
        let mut doc = HwpDocument::create_empty();
        doc.create_blank_document().unwrap();
        doc.create_table_ex_native(0, 0, 0, 2, 2, true, None, None).unwrap();
        doc.create_table_in_cell_by_path_native(0, 0, &[(2, 0, 0)], 0, 2, 2, None, None, true)
            .unwrap();
        let (cpi, ci) = {
            let outer = outer(&doc);
            outer.cells[0]
                .paragraphs
                .iter()
                .enumerate()
                .find_map(|(pi, p)| {
                    p.controls.iter().position(|c| matches!(c, Control::Table(_))).map(|ci| (pi, ci))
                })
                .expect("칸 안 표")
        };
        (doc, vec![(2, 0, cpi), (ci, 0, 0)])
    }

    fn outer(doc: &HwpDocument) -> &Table {
        match &doc.document().sections[0].paragraphs[0].controls[2] {
            Control::Table(t) => t,
            _ => panic!("바깥 표"),
        }
    }

    fn inner<'a>(doc: &'a HwpDocument, path: &[(usize, usize, usize)]) -> &'a Table {
        let host = &outer(doc).cells[0].paragraphs[path[0].2];
        match &host.controls[path[1].0] {
            Control::Table(t) => t,
            _ => panic!("안쪽 표"),
        }
    }

    #[test]
    fn nested_table_ops_change_inner_table_only() {
        let (mut doc, path) = nested_doc();
        let outer_before = (outer(&doc).row_count, outer(&doc).col_count, outer(&doc).cells.len());

        let r = doc.table_op_by_path_native(0, 0, &path, "insertTableRow", &[json!(0), json!(true)]).unwrap();
        assert!(r.contains("\"rowCount\":3"), "{r}");
        assert_eq!(inner(&doc, &path).row_count, 3);
        assert_eq!((outer(&doc).row_count, outer(&doc).col_count, outer(&doc).cells.len()), outer_before);

        doc.table_op_by_path_native(0, 0, &path, "insertTableColumn", &[json!(1), json!(true)]).unwrap();
        assert_eq!(inner(&doc, &path).col_count, 3);

        let outer_va = outer(&doc).cells[0].vertical_align;
        doc.table_op_by_path_native(0, 0, &path, "setCellProperties", &[json!(0), json!(r#"{"verticalAlign":2}"#)])
            .unwrap();
        assert_eq!(inner(&doc, &path).cells[0].vertical_align, VerticalAlign::Bottom);
        assert_eq!(outer(&doc).cells[0].vertical_align, outer_va, "바깥 칸은 그대로");
        assert_ne!(outer_va, VerticalAlign::Bottom);

        let info = doc.table_op_by_path_native(0, 0, &path, "getCellProperties", &[json!(0)]).unwrap();
        assert!(info.contains("\"verticalAlign\":2"), "{info}");

        doc.table_op_by_path_native(0, 0, &path, "mergeTableCells", &[json!(0), json!(0), json!(0), json!(1)])
            .unwrap();
        assert_eq!(inner(&doc, &path).cells[0].col_span, 2);

        doc.table_op_by_path_native(0, 0, &path, "deleteTableRow", &[json!(2)]).unwrap();
        assert_eq!(inner(&doc, &path).row_count, 2);

        let tp = doc.table_op_by_path_native(0, 0, &path, "setTableProperties", &[json!(r#"{"cellSpacing":200}"#)]);
        assert!(tp.is_ok(), "{tp:?}");
        assert_eq!(inner(&doc, &path).cell_spacing, 200);
        assert_ne!(outer(&doc).cell_spacing, 200);

        assert_eq!((outer(&doc).row_count, outer(&doc).col_count, outer(&doc).cells.len()), outer_before);
        // 옮겨 놓았던 자리 표식이 남지 않았다.
        let host = &outer(&doc).cells[0].paragraphs[path[0].2];
        assert!(host.controls.iter().all(|c| !matches!(c, Control::Bookmark(_))));
        assert!(!doc.batch_mode);
        assert!(doc.page_count() >= 1);
    }

    #[test]
    fn nested_table_op_errors_restore_document() {
        let (mut doc, path) = nested_doc();
        assert!(doc.table_op_by_path_native(0, 0, &path, "noSuchOp", &[]).is_err());
        assert!(doc.table_op_by_path_native(0, 0, &path, "deleteTableRow", &[json!(9)]).is_err());
        assert!(doc.table_op_by_path_native(0, 0, &path[..1], "deleteTableRow", &[json!(0)]).is_err());
        assert_eq!(inner(&doc, &path).row_count, 2);
        assert_eq!(outer(&doc).row_count, 2);
        assert!(!doc.batch_mode);
    }

    /// [hwpx-cowork] 2026-12-03 셀 '한 줄로 입력'(lineWrap)·표 '크기 고정'(sizeProtect) 읽기·쓰기(감사 table.md).
    #[test]
    fn cell_line_wrap_and_table_size_protect_round_trip() {
        let (mut doc, path) = nested_doc();
        let props = doc.get_cell_properties_native(0, 0, 2, 1).unwrap();
        assert!(props.contains("\"lineWrap\":0"), "{props}");
        doc.set_cell_properties_native(0, 0, 2, 1, r#"{"lineWrap":1}"#).unwrap();
        assert_eq!(outer(&doc).cells[1].line_wrap, 1);
        assert!(doc.get_cell_properties_native(0, 0, 2, 1).unwrap().contains("\"lineWrap\":1"));
        doc.set_cell_properties_native(0, 0, 2, 1, r#"{"lineWrap":7}"#).unwrap();
        assert_eq!(outer(&doc).cells[1].line_wrap, 2, "KEEP 보다 큰 값은 KEEP");

        let tp = doc.get_table_properties_native(0, 0, 2).unwrap();
        assert!(tp.contains("\"sizeProtect\":false"), "{tp}");
        doc.set_table_properties_native(0, 0, 2, r#"{"sizeProtect":true}"#).unwrap();
        assert!(outer(&doc).common.size_protect);
        assert!(outer(&doc).attr & (1 << 20) != 0);
        assert!(doc.get_table_properties_native(0, 0, 2).unwrap().contains("\"sizeProtect\":true"));
        // 칸 안 표도 같은 열쇠(경로판)
        doc.table_op_by_path_native(0, 0, &path, "setTableProperties", &[json!(r#"{"sizeProtect":true}"#)]).unwrap();
        assert!(inner(&doc, &path).common.size_protect);
    }

    /// [hwpx-cowork] 2026-12-03 캡션 번호 넣기 — 표 캡션 캐럿 자리에 표 번호(atno) 하나가 더해진다(감사 picture.md '없음').
    #[test]
    fn caption_number_inserts_table_auto_number() {
        let (mut doc, _) = nested_doc();
        doc.set_table_properties_native(0, 0, 2, r#"{"hasCaption":true}"#).unwrap();
        let count = |doc: &HwpDocument| {
            outer(doc).caption.as_ref().unwrap().paragraphs[0]
                .controls
                .iter()
                .filter(|c| matches!(c, Control::AutoNumber(a) if a.number_type == crate::model::control::AutoNumberType::Table))
                .count()
        };
        let before = count(&doc);
        let r = doc
            .insert_caption_number_native(
                r#"{"sec":0,"para":0,"cellPath":[{"controlIndex":2,"cellIndex":65534,"cellParaIndex":0}],"charOffset":0}"#,
            )
            .unwrap();
        assert!(r.contains("\"charOffset\":1"), "{r}");
        assert_eq!(count(&doc), before + 1);
        // 캡션이 아닌 칸에서는 거절
        assert!(doc
            .insert_caption_number_native(
                r#"{"sec":0,"para":0,"cellPath":[{"controlIndex":2,"cellIndex":1,"cellParaIndex":0}],"charOffset":0}"#,
            )
            .is_err());
    }

    /// [hwpx-cowork] 2026-12-03 그림 하이퍼링크·본문 위치·같은 쪽 — 그림 속성 열쇠(감사 picture.md '없음').
    #[test]
    fn picture_hyperlink_text_flow_keep_with_anchor() {
        use crate::document_core::DocumentCore;
        use crate::model::shape::TextFlow;
        let mut pic = crate::model::image::Picture::default();
        DocumentCore::apply_picture_props_inner(
            &mut pic,
            r#"{"hyperlink":"https://www.korea.kr","textFlow":"LargestOnly","keepWithAnchor":true}"#,
        );
        assert_eq!(pic.href.as_deref(), Some("https://www.korea.kr;1;0;0;"), "한/글 저장본 꼴");
        assert_eq!(pic.common.text_flow, TextFlow::LargestOnly);
        assert_eq!((pic.common.attr >> 24) & 3, 3);
        assert_eq!(pic.common.prevent_page_break, 1);
        assert_eq!(crate::model::hyperlink::command_uri("http://www.korea.kr;1;0;0;"), "http://www.korea.kr");
        DocumentCore::apply_picture_props_inner(&mut pic, r#"{"hyperlink":"ftp://x"}"#);
        assert_eq!(pic.href.as_deref(), Some("https://www.korea.kr;1;0;0;"), "웹 주소가 아니면 그대로");
        DocumentCore::apply_picture_props_inner(&mut pic, r#"{"hyperlink":"","keepWithAnchor":false}"#);
        assert_eq!(pic.href, None);
        assert_eq!(pic.common.prevent_page_break, 0);
        let json = DocumentCore::text_flow_anchor_json(&pic.common);
        assert_eq!(json, ",\"textFlow\":\"LargestOnly\",\"keepWithAnchor\":false");
    }
}
