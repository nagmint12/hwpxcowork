//! [hwpx-cowork] 조판 추적(layout trace) — 한/글과 어디서 어긋나는지 문단 단위로 짚기 위한 읽기 전용 덤프.
//!
//! 엔진이 **실제로 쓴 값**을 그대로 내놓는다: 문단마다 줄(LINE_SEG — 저장값인지 우리가 합성했는지), 개체(글자처럼 취급·
//! 배치·기준·여백·캡션), 쪽마다 조판 항목(`dump_page_items_json`). `scripts/layout-trace.mjs` 가 이것을 한/글이 다시
//! 저장한 HWPX 의 linesegarray(한/글의 vertpos·horzpos) 와 견주어 처음 갈라지는 문단과 그 자리의 값을 보여 준다.
//! 문서·조판 상태를 바꾸지 않는다.

use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::shape::{Caption, CommonObjAttr};

fn seg_json(seg: &LineSeg) -> serde_json::Value {
    serde_json::json!({
        "textStart": seg.text_start,
        "vpos": seg.vertical_pos,
        "lh": seg.line_height,
        "th": seg.text_height,
        "bl": seg.baseline_distance,
        "ls": seg.line_spacing,
        "x": seg.column_start,
        "w": seg.segment_width,
        "tag": seg.tag,
        "synthetic": seg.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0,
    })
}

fn caption_json(caption: Option<&Caption>) -> serde_json::Value {
    let Some(c) = caption else {
        return serde_json::Value::Null;
    };
    serde_json::json!({
        "side": format!("{:?}", c.direction),
        "gap": c.spacing,
        "width": c.width,
        "maxWidth": c.max_width,
        "lines": c.paragraphs.iter().flat_map(|p| p.line_segs.iter().map(seg_json)).collect::<Vec<_>>(),
        "text": c.paragraphs.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join("\n"),
    })
}

fn object_json(
    kind: &str,
    idx: usize,
    c: &CommonObjAttr,
    caption: Option<&Caption>,
) -> serde_json::Value {
    serde_json::json!({
        "idx": idx,
        "kind": kind,
        "tac": c.treat_as_char,
        "wrap": format!("{:?}", c.text_wrap),
        "vertRelTo": format!("{:?}", c.vert_rel_to),
        "vertAlign": format!("{:?}", c.vert_align),
        "horzRelTo": format!("{:?}", c.horz_rel_to),
        "horzAlign": format!("{:?}", c.horz_align),
        "vertOffset": c.vertical_offset,
        "horzOffset": c.horizontal_offset,
        "width": c.width,
        "height": c.height,
        "margin": [c.margin.left, c.margin.right, c.margin.top, c.margin.bottom],
        "flowWithText": c.flow_with_text,
        "allowOverlap": c.allow_overlap,
        "affectLSpacing": c.affect_line_spacing,
        "caption": caption_json(caption),
    })
}

fn paragraph_json(pi: usize, para: &Paragraph) -> serde_json::Value {
    let mut objects = Vec::new();
    for (ci, ctrl) in para.controls.iter().enumerate() {
        match ctrl {
            Control::Picture(p) => objects.push(object_json("picture", ci, &p.common, p.caption.as_ref())),
            Control::Table(t) => objects.push(object_json("table", ci, &t.common, t.caption.as_ref())),
            Control::Shape(s) => objects.push(object_json("shape", ci, s.common(), None)),
            Control::Equation(e) => objects.push(object_json("equation", ci, &e.common, None)),
            _ => {}
        }
    }
    let text: String = para.text.chars().filter(|c| !c.is_control()).take(40).collect();
    serde_json::json!({
        "pi": pi,
        "text": text,
        "chars": para.text.chars().count(),
        "paraShape": para.para_shape_id,
        "lines": para.line_segs.iter().map(seg_json).collect::<Vec<_>>(),
        "objects": objects,
    })
}

impl DocumentCore {
    /// [hwpx-cowork] T1b: Collect decisions on detached source and range-format
    /// state. Published pages, pending jobs, checkpoints and memo tables stay with the live core.
    pub(crate) fn layout_decision_events(
        &self,
        include_render: bool,
    ) -> Result<Vec<crate::renderer::layout_trace_log::TraceEvent>, crate::error::HwpError> {
        use crate::renderer::layout_trace_log as trace;

        let mut snapshot = self.layout_trace_snapshot();
        // [hwpx-cowork] 2026-12-23 사본은 표 길 스위치를 물려받지 않는다. 결정 기록은 지금 문서가 가는 길의 것이어야 하고, 사본이 낸 셈은 문서의 셈이 아니다.
        snapshot.typeset_resume.table_route.set(self.typeset_resume.table_route.get());
        let _own = crate::renderer::list_layout::OwnTallies::begin();
        while !snapshot.step_format_rows(0.0, f64::INFINITY) {}

        trace::start();
        snapshot.paginate();
        let rendered: Result<(), crate::error::HwpError> = if include_render {
            (|| {
                for page_num in 0..snapshot.page_count() {
                    let (page, _, _) = snapshot.find_page(page_num)?;
                    trace::set_render_page(Some((page.section_index, page.page_index as usize)));
                    snapshot.build_page_tree(page_num)?;
                    trace::set_render_page(None);
                }
                Ok(())
            })()
        } else {
            Ok(())
        };
        let events = trace::finish();
        crate::renderer::layout::split_cell_deferred_bands_clear_doc(snapshot.split_cell_doc_id);
        rendered?;
        Ok(events)
    }

    fn layout_trace_snapshot(&self) -> Self {
        let mut snapshot = Self::new_empty();
        snapshot.document = self.document.clone();
        snapshot.composed = self.composed.clone();
        snapshot.styles = self.styles.clone();
        snapshot.styles.section_tab_width_bits =
            std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        snapshot.layout_engine = self.layout_engine.for_layout_trace();
        let (kerning, shaping) = snapshot.layout_engine.exact_font_measurement_context_snapshots();
        snapshot.styles.kerning_measurement_context = kerning;
        snapshot.styles.horizontal_shaping_context = shaping;
        snapshot.native_pua_fonts = self.native_pua_fonts.clone();
        snapshot.font_environment = self.font_environment.clone();
        snapshot.host_font_environment = self.host_font_environment.clone();
        snapshot.dpi = self.dpi;
        snapshot.respect_vpos_reset = self.respect_vpos_reset;
        snapshot.hangul2024_compat = self.hangul2024_compat;
        snapshot.source_format = self.source_format;
        snapshot.show_control_codes = self.show_control_codes;
        snapshot.show_transparent_borders = self.show_transparent_borders;
        snapshot.clip_enabled = self.clip_enabled;
        snapshot.hidden_header_footer = self.hidden_header_footer.clone();
        snapshot.active_field = self.active_field.clone();
        snapshot.file_name = self.file_name.clone();
        snapshot.dirty_sections = vec![true; snapshot.document.sections.len()];
        snapshot.restore_text_reflowed_tables_from_snapshot(
            &self.text_reflowed_table_paths_for_snapshot(),
        );
        self.copy_range_format_for_layout_trace(&mut snapshot);
        snapshot
    }

    /// [hwpx-cowork] 2026-12-23 진단용: 본문 표 하나를 새 표·목록 고리로 `steps` 의 한도대로 짠 결과(꼴은 `list_layout::replay`).
    /// 문서와 풀린 모양을 읽기만 한다 — 쪽·기억·셈을 바꾸지 않으므로 진단 사본을 따로 만들지 않는다(표마다 문서를 통째로 베끼지 않게).
    pub(crate) fn replay_table_json(
        &self,
        section: usize,
        para: usize,
        control: usize,
        steps: &str,
    ) -> Result<String, crate::error::HwpError> {
        use crate::renderer::list_layout::{replay, ReplayStep};
        let refuse = |what: &str| crate::error::HwpError::RenderError(format!("replayTable: {what}"));
        let steps: Vec<ReplayStep> =
            serde_json::from_str(steps).map_err(|e| refuse(&format!("steps 를 읽지 못함 — {e}")))?;
        let owner = self.document.sections.get(section).ok_or_else(|| refuse("구역이 없음"))?;
        let host = owner.paragraphs.get(para).ok_or_else(|| refuse("문단이 없음"))?;
        let Some(Control::Table(table)) = host.controls.get(control) else {
            return Err(refuse("그 자리에 표가 없음"));
        };
        let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
        let styles = self.styles.for_lists();
        // 검증 모드에서만 칸 목록의 기억을 거친다 — 찾은 결과마다 새로 짜 견준 수가 `layoutMemoStats` 의 `listLines` 에 남는다.
        let memo = Some(&*self.list_memo).filter(|memo| memo.verify_enabled());
        let cx = crate::renderer::list_layout::ListCx { memo, ..self.list_cx(&styles, owner) };
        Ok(replay(&cx, host, control, table, &steps).to_string())
    }

    /// [hwpx-cowork] 2026-12-23 진단용(그림자): 진단 사본을 제품의 길(`DEFAULT_ROUTE`)로 조판하고, 표마다 `mask` 의 종류를 켰다면 새 길이 같은
    /// 자리에 무엇을 냈을지 셈한다. ① 한도 없이 짠 표(측정) ② 떠 있는 표가 문단 들머리에서 받을 A 와 첫 판정. 둘째 조각부터의 A 는 각주도
    /// 이어받은 띠도 없는 단으로 **어림**한 것이다(`tries[].rest`). 살아 있는 문서의 쪽·기억·셈은 바뀌지 않는다.
    pub(crate) fn table_shadow_json(&self, mask: u16) -> String {
        use crate::document_core::typeset_tail::now_ms;
        use crate::renderer::list_layout::{
            cell_line_grid, columns_at, measure, shadow_paragraph, tallies, OwnTallies, RouteMask, RouteScope,
            ShadowOld, ShadowRecording, TableSite,
        };
        use crate::renderer::pagination::PageItem;
        let own = OwnTallies::begin();
        let mut snapshot = self.layout_trace_snapshot();
        while !snapshot.step_format_rows(0.0, f64::INFINITY) {}
        let start = now_ms();
        let recording = ShadowRecording::start();
        snapshot.paginate();
        let entries = recording.finish();
        let paginated = now_ms();
        // 새 길은 여기서부터 돈다. 쪽 나눔은 이미 끝났다.
        let styles = snapshot.styles.for_lists();
        let mut rows = Vec::new();
        let (mut page0, mut memoed) = (0, 0.0);
        for (index, section) in snapshot.document.sections.iter().enumerate() {
            let _tabs = styles.section_tab_scope(section.section_def.default_tab_spacing, snapshot.dpi);
            let cx = snapshot.list_cx(&styles, section);
            let pages = snapshot.pagination.get(index).map_or(&[][..], |result| &result.pages);
            // 표마다 첫 쪽 항목(쪽, 단, 이어지는가).
            let mut firsts = std::collections::HashMap::new();
            for (page, content) in pages.iter().enumerate() {
                for column in &content.column_contents {
                    for item in &column.items {
                        let (para, control, more) = match item {
                            PageItem::Table { para_index, control_index } => (*para_index, *control_index, false),
                            PageItem::PartialTable { para_index, control_index, .. } => {
                                let rows = match section.paragraphs.get(*para_index).and_then(|p| p.controls.get(*control_index)) {
                                    Some(Control::Table(table)) => usize::from(table.row_count),
                                    _ => 0,
                                };
                                (*para_index, *control_index, !item.ends_table(rows, None))
                            }
                            _ => continue,
                        };
                        firsts.entry((para, control)).or_insert((page, column.column_index, more));
                    }
                }
            }
            let measured: std::collections::HashMap<_, _> = snapshot
                .measured_sections
                .get(index)
                .map_or(&[][..], |measured| &measured.tables)
                .iter()
                .map(|table| ((table.para_index, table.control_index), table))
                .collect();
            let paragraphs = snapshot.section_render_paragraphs(index);
            let mut scope = RouteScope {
                site: TableSite::Body,
                mask: RouteMask(mask),
                columns: 1,
                line_grid: cell_line_grid(&section.paragraphs),
                sole: section.paragraphs.len() == 1,
                styles: Some(&snapshot.styles),
            };
            let first_scope = scope;
            for (para_index, para) in section.paragraphs.iter().enumerate() {
                scope.columns = columns_at(para, scope.columns);
                if !para.controls.iter().any(|control| matches!(control, Control::Table(_))) {
                    continue;
                }
                let visits = entries.get(&(index, para_index)).map_or(&[][..], |visits| visits);
                let host = paragraphs.get(para_index).unwrap_or(para);
                rows.extend(shadow_paragraph(&cx, (para, host), (index, para_index), page0, scope, visits, |control| ShadowOld {
                    measured: measured.get(&(para_index, control)).copied(),
                    first: firsts.get(&(para_index, control)).copied(),
                }));
            }
            // 같은 측정을 칸 목록의 기억을 켜고 한 번 더 — 제품에서는 켜진 채 돈다. 시간만 본다.
            let begin = now_ms();
            let cx = crate::renderer::list_layout::ListCx { memo: Some(&*snapshot.list_memo), ..cx };
            let mut scope = first_scope;
            for para in &section.paragraphs {
                scope.columns = columns_at(para, scope.columns);
                for (control, owned) in para.controls.iter().enumerate() {
                    if let Control::Table(table) = owned {
                        let _ = measure(&cx, para, control, table, scope);
                    }
                }
            }
            memoed += now_ms() - begin;
            page0 += pages.len();
        }
        let done = now_ms();
        crate::renderer::layout::split_cell_deferred_bands_clear_doc(snapshot.split_cell_doc_id);
        let tally: serde_json::Map<String, serde_json::Value> =
            tallies().iter().map(|(name, count)| (name.to_string(), (*count).into())).collect();
        drop(own);
        serde_json::json!({
            "v": 1, "mask": mask, "pages": page0, "tally": tally, "rows": rows,
            "ms": { "paginate": paginated - start, "shadow": done - paginated - memoed, "memo": memoed },
        })
        .to_string()
    }

    /// 구역 하나의 목록 조판 문맥(기억 없이).
    pub(crate) fn list_cx<'a>(
        &self,
        styles: &'a crate::renderer::style_resolver::ResolvedStyleSet,
        section: &crate::model::document::Section,
    ) -> crate::renderer::list_layout::ListCx<'a> {
        crate::renderer::list_layout::ListCx {
            styles,
            dpi: self.dpi,
            line_grid: crate::renderer::list_layout::cell_line_grid(&section.paragraphs),
            space_columns: i32::from(section.section_def.column_spacing),
            stored_lines: crate::renderer::list_layout::keeps_stored_lines(&self.document.doc_info),
            memo: None,
            depth: 0,
        }
    }

    /// [hwpx-cowork] 2026-12-23 진단용: 쪽에 놓인 새 길 표 조각의 기록(차례 = 문단, 조판 부호). 옛 길 표는 내지 않는다.
    pub(crate) fn table_records_json(&self, page_num: u32) -> Result<String, crate::error::HwpError> {
        let (page, ..) = self.find_page(page_num)?;
        let section = page.section_index;
        let owner = self.document.sections.get(section);
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, self.dpi);
        let body = (hu(page.layout.body_area.x), hu(page.layout.body_area.y));
        let mut out = Vec::new();
        let styles = self.styles.for_lists();
        let _tabs = owner.map(|owner| styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi));
        for column in &page.column_contents {
            let mut placed: Vec<_> = column
                .placement_records
                .iter()
                .filter_map(|(key, record)| Some((*key, record.piece.as_ref()?)))
                .collect();
            placed.sort_by_key(|(key, _)| *key);
            for ((para, control), piece) in placed {
                let Some(owner) = owner else { continue };
                let host = owner.paragraphs.get(para);
                if let Some(Control::Table(table)) = host.and_then(|p| p.controls.get(control)) {
                    let (at, cx) = ((section, para, control), self.list_cx(&styles, owner));
                    out.push(crate::renderer::list_layout::placed_json(piece, table, &cx, at, body));
                }
            }
        }
        Ok(serde_json::Value::Array(out).to_string())
    }

    /// 구역별 문단 줄·개체 + 쪽별 조판 항목. 쪽 번호는 0부터(전체 문서 기준).
    pub fn layout_trace_json(&self) -> serde_json::Value {
        use crate::renderer::hwpunit_to_px;
        let sections: Vec<serde_json::Value> = self
            .document
            .sections
            .iter()
            .enumerate()
            .map(|(si, sec)| {
                let pd = &sec.section_def.page_def;
                let body_top = pd.margin_top as i32 + pd.margin_header as i32;
                let body_height = pd.height as i32
                    - body_top
                    - pd.margin_bottom as i32
                    - pd.margin_footer as i32;
                serde_json::json!({
                    "index": si,
                    "page": {
                        "width": pd.width, "height": pd.height, "landscape": pd.landscape,
                        "left": pd.margin_left, "right": pd.margin_right, "top": pd.margin_top,
                        "bottom": pd.margin_bottom, "header": pd.margin_header, "footer": pd.margin_footer,
                    },
                    "bodyTopHU": body_top,
                    "bodyHeightHU": body_height,
                    "bodyTopPx": hwpunit_to_px(body_top, self.dpi),
                    "paragraphs": sec.paragraphs.iter().enumerate().map(|(pi, p)| paragraph_json(pi, p)).collect::<Vec<_>>(),
                })
            })
            .collect();
        // [hwpx-cowork] Dump the resolved frame consumed by both pagination and
        // paint. Source LINESEG values alone cannot show a later origin override.
        // Coordinates are column-relative px; sort keys for reproducible traces.
        let mut float_frames = Vec::new();
        let mut footnote_frames = Vec::new();
        let mut global_page = 0;
        for (section_index, result) in self.pagination.iter().enumerate() {
            for page in &result.pages {
                footnote_frames.push(serde_json::json!({
                    "page": global_page, "section": section_index,
                    "references": format!("{:?}", page.footnotes),
                }));
                for column in &page.column_contents {
                    let mut entries: Vec<_> = column.paragraph_float_placements.iter().collect();
                    entries.sort_by_key(|(key, _)| **key);
                    for (&(para_index, control_index), placement) in entries {
                        float_frames.push(serde_json::json!({
                            "page": global_page,
                            "section": section_index,
                            "column": column.column_index,
                            "para": para_index,
                            "control": control_index,
                            "flow": format!("{:?}", placement.flow),
                            "anchorY": placement.anchor_y,
                            "storedHostOrigin": placement.stored_host_origin,
                            "storedSuccessorLineOrigin": placement.stored_successor_line_origin,
                            "tableLeft": placement.table_left,
                            "tableTop": placement.table_top,
                            "occupiedBottom": placement.occupied_bottom,
                        }));
                    }
                }
                global_page += 1;
            }
        }
        serde_json::json!({
            "dpi": self.dpi,
            "pageCount": self.pagination.iter().map(|p| p.pages.len()).sum::<usize>(),
            "sections": sections,
            "pages": self.dump_page_items_json(None),
            "paragraphFloatFrames": float_frames,
            "footnoteFrames": footnote_frames,
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::document_core::DocumentCore;
    use crate::renderer::list_layout::{reset_tallies, shadow_enabled, tallies, tally};

    /// 그림자를 부르기 전후로 쪽과 셈이 같고, 두 번 불러도 같은 답이다. 본문 표마다 한 줄이고 떠 있는 표에는 들어선 자리가 있다.
    #[test]
    fn the_shadow_leaves_the_document_as_it_was() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/samples/hwpx/2026_oss_rst.hwpx");
        let core = DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap();
        let look = |core: &DocumentCore| {
            let pages = 0..core.page_count();
            let trees: Vec<_> = pages.map(|page| core.build_page_render_tree(page).unwrap().root.to_json()).collect();
            (trees, core.layout_trace_json(), core.list_memo.stats().to_json(), core.table_route_stats())
        };
        reset_tallies();
        tally("late_halt"); // 제품의 셈이라고 치는 것
        let before = look(&core);
        let read = |core: &DocumentCore| {
            let mut shadow: serde_json::Value = serde_json::from_str(&core.table_shadow_json(0x7ff)).unwrap();
            shadow["ms"] = serde_json::Value::Null;
            shadow
        };
        let shadow = read(&core);
        assert!(!shadow_enabled());
        assert_eq!(read(&core), shadow);
        assert!(look(&core) == before);
        assert!(tallies().contains(&("late_halt", 1)));
        reset_tallies();
        let rows = shadow["rows"].as_array().unwrap();
        let stats: serde_json::Value = serde_json::from_str(&core.table_route_stats()).unwrap();
        let floating: Vec<_> = rows.iter().filter(|row| row["line_h"].is_null()).collect();
        assert!(!floating.is_empty() && floating.len() < rows.len());
        assert!(floating.iter().all(|row| !row["tries"].as_array().unwrap().is_empty()));
        assert_eq!(rows.len() as u64, stats["tables"].as_u64().unwrap());
        assert_eq!(stats["measured"]["compared"], stats["tables"]);
        assert_eq!(stats["route_split"], 0);
    }
}
