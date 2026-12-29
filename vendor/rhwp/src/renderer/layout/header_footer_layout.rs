//! 머리말·꼬리말 문단과 혼합 컨트롤의 배치.

use super::*;

#[path = "list_grid.rs"]
pub(super) mod list_grid;

/// 머리말·꼬리말의 떠 있는 개체 하나가 만든 노드: (시작, 끝, 층, zOrder, (문단, 조판 부호)).
type HeaderFooterFloat = (usize, usize, u8, i32, (usize, usize));

impl LayoutEngine {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn layout_header_footer_paragraphs(
        &self,
        tree: &mut PageLayoutContext,
        area_node: &mut RenderNode,
        hf_paragraphs: &[Paragraph],
        _composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        area: &LayoutRect,
        table_area: Option<&LayoutRect>,
        page_index: u32,
        page_number: u32,
        bin_data_content: &[BinDataContent],
        outer_section_index: Option<usize>,
        outer_hf_ref: Option<crate::renderer::render_tree::HeaderFooterImageRef>,
        is_header: bool,
        list_attr: u32,
        band_height_hu: u32,
    ) {
        // 머리말·꼬리말의 문단 장식은 본문/부모 셀의 수집 큐와 다른 소유다.
        let parent_border_ranges = std::mem::take(&mut *self.para_border_ranges.borrow_mut());
        let parent_border_override = self.border_box_override.replace(None);
        let paragraph_background_index = area_node.children.len();
        // [#6186] 머리말/꼬리말 subList 의 `vertAlign`(HWPX) = LIST_HEADER list_attr
        // 비트 21~22 (0=TOP, 1=CENTER, 2=BOTTOM). 파서는 이미 값을 싣는데
        // 레이아웃이 읽지 않아 늘 밴드 맨 위에 놓였다 — 156755659 는 BOTTOM 이라
        // 쪽번호가 21.8px 위에 붙어, 같은 자리에 겹쳐 놓인 글상자와 두 줄로 갈렸다.
        // 내용 높이를 **줄 높이 합으로 정확히 알 수 있을 때만** 정렬한다 — 표·도형·
        // 그림이 든 꼬리말은 이 합이 과소평가라 과잉 이동한다(exam_kor: 꼬리말에
        // 상자가 들어 있어 17.97px 더 내려가 한글과 멀어졌다 — 한글 A4 실측 쪽 하단
        // 82.1px 위 = A3 환산 116.2, 종전 118.5 가 맞고 변경값 100.6 은 틀림).
        // 쪽번호 같은 인라인 필드는 줄 안에서 자리를 차지하므로 줄 높이에 이미 들어
        // 있다 — 배제 대상은 **자기 높이를 갖는 개체**(표·도형·그림)뿐이다.
        let text_only_footer = !hf_paragraphs.is_empty()
            && hf_paragraphs.iter().all(|para| {
                !para.line_segs.is_empty()
                    && !para.controls.iter().any(|c| {
                        matches!(
                            c,
                            Control::Table(_) | Control::Shape(_) | Control::Picture(_)
                        )
                    })
            });
        let vert_align = if text_only_footer {
            (list_attr >> 21) & 0b11
        } else {
            0
        };
        let content_h: f64 = hf_paragraphs
            .iter()
            .filter_map(|para| para.line_segs.iter().map(|seg| seg.line_height).max())
            .map(|lh| hwpunit_to_px(lh, self.dpi))
            .sum();
        // 정렬 기준은 **문서가 선언한 밴드 높이**(HWPX subList `textHeight`)다.
        // 공유 `layout.footer_area` 는 아래 여백까지 품고 있고(그 rect 는 쪽 계산에도
        // 쓰여 건드리면 쪽수가 흔들린다 — issue_1733 등 8핀 실측), 한글의 세로 정렬은
        // 꼬리말 밴드 안에서만 일어난다. 선언값이 없으면(HWP5 등) 종전대로 area 전체.
        //
        // **선언값이 없으면(HWP5 등) 정렬을 적용하지 않는다.** `area.height` 로 물러서면
        // 밴드가 아래 여백까지 품고 있어 과잉 이동한다 — exam_kor(HWP5, A3 렌더)에서
        // 꼬리말 상자가 17.97px 더 내려가 한글과 멀어졌다(한글 A4 기준 쪽 하단에서
        // 82.1px 위 = A3 환산 116.2px; 종전 118.5px 가 맞고 변경 후 100.6px 는 틀림).
        // HWPX subList 가 `textHeight` 로 밴드를 명시할 때만 그 안에서 정렬한다.
        // HWP5의 그림 혼합 footer는 저장 LINE_SEG가 footer 안 줄 grid를 완전히
        // 표현한다. `BOTTOM` subList에서 첫 줄의 vpos는 0이지만, 한컴은 첫 줄의
        // line_spacing을 footer 원점 뒤의 선행 여백으로 쓴다. 그림을 포함했다는
        // 이유만으로 text-only 정렬을 피하던 기존 경로는 이 1회 선행 여백도 버려
        // rule·로고·AutoNumber를 함께 위로 올렸다(#7333, 452 HU = 6.03px).
        //
        // 임의의 stale vpos를 원점으로 삼지 않는다. 각 문단이 정확히 한 저장 줄을
        // 가지고 vpos가 직전 줄의 height+spacing만큼 진행하며, 전체 grid가 선언한
        // subList 높이 안에 닫힐 때만 적용한다.
        let stored_mixed_footer_leading = if !text_only_footer {
            self.bottom_aligned_footer_grid_leading_px(hf_paragraphs, list_attr, band_height_hu)
        } else {
            0.0
        };
        // [#7840] 저장 줄(LINE_SEG)이 없는 머리말/꼬리말 문단도 본문·칸과 같은 줄 나눔으로
        // 줄 상자를 세운다. 줄 높이는 글자처럼 취급한 개체까지 포함한 점유 높이다 —
        // composer 의 저장 줄 부재 폴백은 글자 크기만으로 줄을 만들어, 156465345 꼬리말의
        // 49.1px 로고 셋이 12px 줄에 실렸고 BOTTOM 정렬이 그 12px 를 내용 높이로 읽어
        // 로고를 33.3px 아래로 밀었다(한/글은 밴드 위끝에 그린다). 문서 IR 은 바꾸지 않는다.
        // 위의 세로 정렬 판정은 계속 **저장** 줄만 읽는다 — 합성 줄 높이는 추정이라 그
        // 계약(줄 높이 합을 정확히 알 때만)을 채우지 못한다.
        let reflowed_hf_paragraphs: Vec<Paragraph>;
        let hf_paragraphs = if hf_paragraphs.iter().any(|para| para.line_segs.is_empty()) {
            reflowed_hf_paragraphs = hf_paragraphs
                .iter()
                .map(|para| {
                    let mut para = para.clone();
                    if para.line_segs.is_empty() {
                        let paragraph_box =
                            crate::renderer::layout_frame::ParagraphBox::content_for_style(
                                area.width,
                                styles.para_styles.get(para.para_shape_id as usize),
                                self.dpi,
                            );
                        crate::renderer::composer::reflow_line_segs(
                            &mut para,
                            paragraph_box,
                            styles,
                            self.dpi,
                        );
                    }
                    para
                })
                .collect();
            reflowed_hf_paragraphs.as_slice()
        } else {
            hf_paragraphs
        };
        let grid = self.section_line_grid_hu();
        let list_alignment = (list_attr >> 21) & 0b11;
        let grid_composed = (matches!(list_alignment, 0 | 2)
            && list_grid::eligible_list(hf_paragraphs, grid, styles, true)
            && hf_paragraphs.iter().any(|para| {
                styles.para_styles[para.para_shape_id as usize].snap_to_line_grid
            }))
        .then(|| {
            hf_paragraphs.iter().enumerate().map(|(i, para)| {
                let mut composed = self.compose_header_footer_paragraph(para, page_number, styles);
                let last = (i + 1 == hf_paragraphs.len())
                    .then(|| composed.lines.len().checked_sub(1)).flatten();
                list_grid::apply(&mut composed, styles, grid, self.dpi, last);
                composed
            }).collect::<Vec<_>>()
        });
        // [hwpx-cowork] X2: header/footer TOP/BOTTOM use the same list geometry
        // as body text lines. BOTTOM aligns the occupied list end.
        let content_h = grid_composed.as_ref().map_or(content_h, |list| {
            list.iter().map(|para| {
                let style = &styles.para_styles[para.para_style_id as usize];
                let lines = para.lines.iter().map(|line| {
                    hwpunit_to_px(line.line_height + line.line_spacing, self.dpi)
                }).sum::<f64>();
                lines + style.spacing_before.max(0.0) + style.spacing_after.max(0.0)
            }).sum()
        });
        let slack = if band_height_hu > 0 {
            let band_h = hwpunit_to_px(band_height_hu as i32, self.dpi).min(area.height);
            (band_h - content_h).max(0.0)
        } else {
            0.0
        };
        let vert_align = grid_composed.as_ref().map_or(vert_align, |_| list_alignment);
        let mut y_offset = area.y
            + match vert_align {
                1 => slack / 2.0,
                2 => slack,
                _ => 0.0,
            }
            + stored_mixed_footer_leading;
        let frame = self.header_footer_frame(area, is_header);
        // [hwpx-cowork] 2026-12-17 떠 있는 개체(글 뒤로·글 앞으로)가 만든 노드 범위와 그리기 층 — 아래 `order_header_footer_floats`.
        let mut float_ranges: Vec<HeaderFooterFloat> = Vec::new();
        // [hwpx-cowork] Reposition only render copies; original addresses/text stay intact.
        let mut positioned_paragraphs = hf_paragraphs.to_vec();
        // [hwpx-cowork] 2026-12-29 자리차지 그림·도형의 띠 — 이 목록의 뒤 문단 줄도 피한다. 한/글 2022 실측 128경우
        // (tests/fixtures/layout/header-float-lines-20261229): 띠(바깥 여백 포함)와 겹치는 줄은 문단·종이 기준, '본문과 함께'와 상관없이
        // 띠 아래끝으로 내려가고, 글 뒤로·글 앞으로·어울림 개체는 밀지 않는다. 종전에는 떠 있는 그림마다 높이를 더해 다음 문단과 다음 그림을 밀었다.
        let mut block_bands: Vec<(f64, f64)> = Vec::new();
        for (i, para) in hf_paragraphs.iter().enumerate() {
            let paragraph_origin_y = y_offset;
            let line_bands = self.header_footer_line_bands(
                para,
                area,
                &frame,
                paragraph_origin_y,
                page_number,
                styles,
                &mut block_bands,
            );
            let mut float_band_bottom: Option<f64> = None;
            for (control_index, control) in para.controls.iter().enumerate() {
                let Control::Shape(shape) = control else { continue };
                let common = shape.common();
                if common.treat_as_char { continue; }
                // [hwpx-cowork] 2022 region variable sweep: Paper/Page also use the region frame.
                let region = crate::renderer::float_placement::RegionFloatFrame {
                    horz: *area, page: frame, paper: frame, para_y: paragraph_origin_y, dpi: self.dpi,
                };
                let (width, height) = self.resolve_object_size(common, area, &frame, &frame);
                let (x, y) = region.ink_origin(common, width, height);
                if common.flow_with_text && common.text_wrap == TextWrap::TopAndBottom
                    && common.vert_rel_to == VertRelTo::Para {
                    let comp = self.compose_header_footer_paragraph(para, page_number, styles);
                    let line_height = comp.lines.first().map_or(0.0, |line| hwpunit_to_px(line.line_height, self.dpi));
                    let top = y - hwpunit_to_px(i32::from(common.margin.top), self.dpi);
                    if top < paragraph_origin_y + line_height.max(0.5) {
                        let bottom = y + height + hwpunit_to_px(i32::from(common.margin.bottom), self.dpi);
                        float_band_bottom = Some(float_band_bottom.map_or(bottom, |previous| previous.max(bottom)));
                    }
                }
                if let Some(Control::Shape(positioned)) = positioned_paragraphs.get_mut(i)
                    .and_then(|paragraph| paragraph.controls.get_mut(control_index)) {
                    // layout_shape receives `frame` as its paper origin in 0.9.
                    *positioned.common_mut() = crate::renderer::float_placement::region_positioned_common(
                        common, x - frame.x, y - frame.y, self.dpi,
                    );
                }
            }
            // 테이블 컨트롤이 있으면 테이블 렌더링
            let has_table = para.controls.iter().any(|c| matches!(c, Control::Table(_)));
            let has_shape = para.controls.iter().any(|c| matches!(c, Control::Shape(_)));
            let has_picture = para
                .controls
                .iter()
                .any(|c| matches!(c, Control::Picture(_)));
            if has_table
                && para.controls.iter().all(|control| {
                    !matches!(control, Control::Table(table) if !table.common.treat_as_char)
                })
            {
                // 글줄에 참여하는 표는 본문·각주와 같은 줄 배치 결과를 소비한다.
                // 표만 따로 배치하면 바깥여백과 같은 줄의 앞뒤 글을 잃는다.
                if let Some((plan, measured)) =
                    self.header_footer_inline_table_plan(para, i, styles, area, y_offset)
                {
                    self.layout_inline_flow_plan(
                        tree,
                        area_node,
                        para,
                        styles,
                        area,
                        outer_section_index.unwrap_or(0),
                        i,
                        bin_data_content,
                        &measured,
                        &plan,
                    );
                    y_offset = area.y + plan.end;
                } else {
                    let comp = self.compose_header_footer_paragraph(para, page_number, styles);
                    y_offset = self
                        .layout_inline_table_paragraph(
                            tree,
                            area_node,
                            para,
                            Some(&comp),
                            styles,
                            area,
                            y_offset,
                            outer_section_index.unwrap_or(0),
                            i,
                            bin_data_content,
                            &[],
                        )
                        .flow_bottom;
                }
            } else if has_table {
                for (ci, ctrl) in para.controls.iter().enumerate() {
                    if let Control::Table(t) = ctrl {
                        let alignment = styles
                            .para_styles
                            .get(para.para_shape_id as usize)
                            .map(|s| s.alignment)
                            .unwrap_or(Alignment::Left);
                        // Task #445: 꼬리말 영역의 wrap=TopAndBottom + vert=Para 표는
                        // 첫 라인의 line_height/2 만큼 아래로 anchor 됨 (HWP 가 line center
                        // 기준으로 표를 배치하는 동작과 일치). 이 보정이 없으면 페이지 번호
                        // 박스가 본문 바닥과 붙어 보이는 문제(Task #445) 발생.
                        // [Issue #924] 머릿말에서는 적용하지 않음 — 표가 header_area 안에 정확히 위치해야 함.
                        // 꼬리말은 Task #445에서 필요하므로 유지.
                        let line_anchor_offset = if !is_header
                            && matches!(
                                t.common.text_wrap,
                                crate::model::shape::TextWrap::TopAndBottom
                            )
                            && matches!(t.common.vert_rel_to, crate::model::shape::VertRelTo::Para)
                            && i == 0
                        {
                            let lh_hu = para
                                .line_segs
                                .first()
                                .map(|ls| ls.line_height as i32)
                                .unwrap_or(0);
                            hwpunit_to_px(lh_hu, self.dpi) / 2.0
                        } else {
                            0.0
                        };
                        let table_y = y_offset + line_anchor_offset;
                        let table_area = table_area.unwrap_or(area);
                        let first_node = area_node.children.len();
                        let frame_origin = self.header_footer_table_frame_origin(
                            t.as_ref(),
                            &frame,
                            paragraph_origin_y,
                        );
                        y_offset = self.layout_table(
                            tree,
                            area_node,
                            t.as_ref(),
                            0,
                            styles,
                            0,
                            table_area,
                            table_y,
                            bin_data_content,
                            0,
                            Some((i, ci)),
                            alignment,
                            None,
                            0.0,
                            0.0,
                            None,
                            None,
                            None,
                            false,
                            0.0,
                            frame_origin,
                            Self::standalone_table_char_border_fill(Some(para), t.as_ref(), styles),
                        );
                        Self::note_header_footer_float(&mut float_ranges, &t.common, first_node, area_node.children.len(), (i, ci));
                        if !t.common.treat_as_char && t.common.text_wrap == TextWrap::TopAndBottom {
                            y_offset += hwpunit_to_px(t.outer_margin_bottom as i32, self.dpi);
                        }
                    }
                }
            } else if has_picture {
                // Picture 컨트롤이 있는 문단
                let comp = self.compose_header_footer_paragraph(para, page_number, styles);
                if comp.tac_controls.is_empty() {
                    // 부동 그림과 일반 글자·쪽번호가 같은 머리말/꼬리말 문단에
                    // 공존할 수 있다. 그림 출력이 해당 줄의 글자 출력을 대신하지 않는다.
                    // 그림은 모두 문단 위끝에서 재고, 글은 자리차지 띠를 피해 따로 레이아웃한다.
                    // [hwpx-cowork] 2026-11-25 R4B2: 다만 위아래 자리차지·문단 기준 그림이 첫 줄과 겹치면 그 줄은 그림 아래에서
                    // 시작한다 — 머리말·꼬리말 목록도 본문과 같은 줄 자리 규칙(줄 자리·가로 조각 깎기 자리차지, 빈 앵커 줄 특례 포함).
                    // 한/글 2022 쪽 그림 compatlimitw 1쪽: 그림 7000 아래에 '머리말'·'꼬리말' 글 줄. 내용 높이 셈
                    // (`header_footer_extension::list_extent_hu` — 본문 밀림)과 같은 판정을 쓴다.
                    // 머리말/꼬리말 내 Picture: header/footer area 기준 배치
                    for (ci, ctrl) in para.controls.iter().enumerate() {
                        if let Control::Picture(pic) = ctrl {
                            if pic.common.treat_as_char {
                                let pic_container = LayoutRect {
                                    x: area.x,
                                    y: y_offset,
                                    width: area.width,
                                    height: area.height - (y_offset - area.y),
                                };
                                // [Task #825] inner para_index = i (hf_paragraphs 안 인덱스),
                                // inner control_index = ci. outer 위치는 outer_hf_ref 보존.
                                self.layout_picture_full(
                                    tree,
                                    area_node,
                                    pic,
                                    &pic_container,
                                    bin_data_content,
                                    Alignment::Left,
                                    outer_section_index,
                                    Some(i),
                                    Some(ci),
                                    outer_hf_ref.clone(),
                                    None, // [Task #1151 v4] cell_ctx: 머리말/꼬리말 path
                                    styles,
                                );
                            } else {
                                // `Paper`/`Page` 기준은 header/footer 틀을 원점으로
                                // 다시 해석하므로 para_y의 저장 grid 선행을 읽지 않는다.
                                // 완전한 BOTTOM HWP5 grid로 확인한 경우에만 그 틀 원점도
                                // 첫 줄 leading만큼 이동한다. `Para`/`Column` 그림은 이미
                                // y_offset을 쓰므로 여기서 area를 움직이면 두 번 더해진다.
                                let picture_area = if !is_header
                                    && stored_mixed_footer_leading > 0.0
                                    && matches!(
                                        pic.common.vert_rel_to,
                                        VertRelTo::Paper | VertRelTo::Page
                                    ) {
                                    LayoutRect {
                                        y: area.y + stored_mixed_footer_leading,
                                        ..*area
                                    }
                                } else {
                                    *area
                                };
                                let first_node = area_node.children.len();
                                self.layout_header_footer_picture(
                                    tree,
                                    area_node,
                                    pic,
                                    &picture_area,
                                    y_offset,
                                    bin_data_content,
                                    outer_section_index,
                                    i,
                                    ci,
                                    outer_hf_ref.clone(),
                                    styles,
                                );
                                Self::note_header_footer_float(&mut float_ranges, &pic.common, first_node, area_node.children.len(), (i, ci));
                            }
                        }
                    }
                    // 글이 없는 문단도 제 줄을 차지한다(도형만 든 문단과 같다 — 아래 has_shape).
                    self.region_push_bands.replace(Some(line_bands.clone()));
                    y_offset = self.layout_paragraph(
                        tree,
                        area_node,
                        para,
                        Some(&comp),
                        styles,
                        area,
                        y_offset,
                        0,
                        usize::MAX - i,
                        None,
                        None,
                        None,
                    );
                } else {
                    // TAC Picture: layout_paragraph에서 인라인 배치
                    y_offset = self.layout_paragraph(
                        tree,
                        area_node,
                        para,
                        Some(&comp),
                        styles,
                        area,
                        y_offset,
                        0,
                        usize::MAX - i,
                        None,
                        Some(bin_data_content),
                        None, // 머리말/꼬리말 컨텍스트 — wrap zone 무관
                    );
                }
            } else if has_shape {
                // [#5802] 글자처럼 취급(TAC) 도형은 paragraph_layout 이 inline 좌표를
                // 등록해야 layout_shape 가 그린다 — 미등록 TAC 는 #476 가드가 조용히
                // 스킵한다. 머리말/꼬리말 문단은 종전에 layout_shape 만 불러, 쪽번호
                // 묶음처럼 TAC 도형으로 저장된 내용이 통째로 소실됐다(611쪽 보고서
                // 꼬리말 전량). 본문 등록 키와 충돌하지 않게 구역 인덱스는 HF 전용
                // 센티널(usize::MAX)을 등록·조회 양쪽에 쓴다.
                let has_tac_shape = para
                    .controls
                    .iter()
                    .any(|c| matches!(c, Control::Shape(s) if s.common().treat_as_char));
                let hf_shape_section = usize::MAX;
                if has_tac_shape {
                    let comp = self.compose_header_footer_paragraph(para, page_number, styles);
                    self.layout_paragraph(
                        tree,
                        area_node,
                        para,
                        Some(&comp),
                        styles,
                        area,
                        y_offset,
                        hf_shape_section,
                        i,
                        None,
                        Some(bin_data_content),
                        None,
                    );
                }
                // Shape 컨트롤 렌더링 (머리말/꼬리말 내 글상자 등)
                // 머리말·꼬리말의 Paper/Page 개체도 이 틀 안에서 오프셋을 잰다.
                // 그림의 배치 계약과 같으며, 본문의 물리 용지 원점을 전달하면
                // Paper-Left/Right 글상자가 본문 여백 밖으로 이동한다.
                // 꼬리말 틀의 높이는 꼬리말 여백이다(`header_footer_frame`) — `area` 는
                // 아래 여백까지 품어 아래 정렬 글상자가 쪽 맨 아래로 내려갔다.
                for (ci, ctrl) in para.controls.iter().enumerate() {
                    if let Control::Shape(shape) = ctrl {
                        let first_node = area_node.children.len();
                        self.layout_shape(
                            tree,
                            area_node,
                            &positioned_paragraphs,
                            i,
                            ci,
                            if has_tac_shape { hf_shape_section } else { 0 },
                            styles,
                            area,
                            &frame,
                            &frame,
                            y_offset,
                            Alignment::Left,
                            bin_data_content,
                            &std::collections::HashMap::new(),
                            is_header,
                            None,
                        );
                        Self::note_header_footer_float(&mut float_ranges, shape.common(), first_node, area_node.children.len(), (i, ci));
                    }
                }
                // 텍스트도 함께 렌더링 (TAC 도형 경로는 위에서 이미 문단을 레이아웃함)
                // [hwpx-cowork] 2026-12-17 글이 없고 떠 있는 개체만 든 문단도 제 줄(줄 간격 포함)을 차지한다 — 종전에는 글이
                // 없으면 레이아웃을 건너뛰어 다음 문단이 이 문단 자리(머리말 위끝)로 올라붙었다. 한/글 2022 실측(d1 머리말:
                // 1문단 = 글맵시·사각형만, 줄 간격 고정 4425 · 2문단 '사업 추진 방향' 15pt 고정 1800 → 한/글 인쇄 기준선 57.0pt
                // = 4425 + 0.85×1500 HU, 종전 엔진 12.75pt). 본문의 '저장 줄 없는 글 없는 문단도 줄 하나'(line_build)와 같은 규칙.
                if !has_tac_shape {
                    self.region_push_bands.replace(Some(line_bands.clone()));
                    let comp = self.compose_header_footer_paragraph(para, page_number, styles);
                    y_offset = self.layout_paragraph(
                        tree,
                        area_node,
                        para,
                        Some(&comp),
                        styles,
                        area,
                        y_offset,
                        0,
                        usize::MAX - i,
                        None,
                        None,
                        None, // 머리말/꼬리말 컨텍스트 — wrap zone 무관
                    );
                }
            } else {
                // 일반 텍스트 문단 레이아웃 (필드 마커 치환 포함)
                self.region_push_bands.replace(Some(line_bands.clone()));
                if let Some(composed) = grid_composed.as_ref().map(|list| &list[i]) {
                    let style = &styles.para_styles[composed.para_style_id as usize];
                    y_offset = self.layout_composed_paragraph_in_frame(
                        tree, area_node, composed, styles, area, y_offset, 0,
                        composed.lines.len(), 0, usize::MAX - i, None, true, false,
                        0.0, None, Some(para), None, None, false, false,
                        Some(super::ParagraphVerticalSpacing {
                            before: style.spacing_before.max(0.0),
                            after: style.spacing_after.max(0.0),
                        }),
                        None,
                    );
                } else {
                    let comp = self.compose_header_footer_paragraph(para, page_number, styles);
                    y_offset = self.layout_paragraph(
                        tree,
                        area_node,
                        para,
                        Some(&comp),
                        styles,
                        area,
                        y_offset,
                        0,
                        usize::MAX - i,
                        None,
                        None,
                        None, // 머리말/꼬리말 컨텍스트 — wrap zone 무관
                    );
                }
            }
            self.region_push_bands.replace(None);
            // 표/그림과 함께 있는 부동 도형도 같은 머리말·꼬리말 문단의 컨트롤이다.
            // 표 전진 뒤의 커서를 새 앵커로 쓰지 않고 원래 문단 원점을 소비한다.
            if has_shape && (has_table || has_picture) {
                for (ci, control) in para.controls.iter().enumerate() {
                    if let Control::Shape(shape) = control {
                        if shape.common().treat_as_char { continue; }
                        let first_node = area_node.children.len();
                        self.layout_shape(
                            tree,
                            area_node,
                            &positioned_paragraphs,
                            i,
                            ci,
                            0,
                            styles,
                            area,
                            &frame,
                            &frame,
                            paragraph_origin_y,
                            Alignment::Left,
                            bin_data_content,
                            &std::collections::HashMap::new(),
                            is_header,
                            None,
                        );
                        Self::note_header_footer_float(&mut float_ranges, shape.common(), first_node, area_node.children.len(), (i, ci));
                    }
                }
            }
            // [hwpx-cowork] A TopAndBottom band moves successors only when it intersects the host's first line.
            // 글줄이 띠를 스스로 피한 문단(그림·도형·글)은 여기서 다시 밀지 않는다 — 표와 글자처럼 개체가 있는 문단만.
            let inline_object = para.controls.iter().any(|control| match control {
                Control::Picture(picture) => picture.common.treat_as_char,
                Control::Shape(shape) => shape.common().treat_as_char,
                _ => false,
            });
            if let Some(bottom) = float_band_bottom.filter(|_| has_table || inline_object) {
                y_offset = y_offset.max(bottom);
            }
            // 한컴은 머리말·꼬리말 틀을 넘친 문단도 본문 위에 겹쳐 그린다. 넘친 문단을 버리지 않는다.
        }
        Self::order_header_footer_floats(area_node, paragraph_background_index, &float_ranges);
        let local_composed: Vec<_> = hf_paragraphs
            .iter()
            .map(|para| self.compose_header_footer_paragraph(para, page_number, styles))
            .collect();
        // 이미지 편집 주소의 센티널은 유지하고 장식 연결의 문단 번호만 로컬화한다.
        for range in self.para_border_ranges.borrow_mut().iter_mut() {
            if let Some(index) = usize::MAX
                .checked_sub(range.9)
                .filter(|index| *index < hf_paragraphs.len())
            {
                range.9 = index;
            }
        }
        self.render_para_border_groups(
            tree,
            &local_composed,
            area_node,
            styles,
            area,
            bin_data_content,
            paragraph_background_index,
        );
        *self.para_border_ranges.borrow_mut() = parent_border_ranges;
        self.border_box_override.set(parent_border_override);
    }

    /// [hwpx-cowork] 2026-12-29 이 문단의 줄이 피할 자리차지 띠(쪽 좌표 px). 이 문단의 띠를 `block_bands` 에 더해 뒤 문단이 이어 쓴다.
    /// 빈 문단이 문단 기준 개체 하나만 붙들고 있으면 그 줄은 제 개체에 밀리지 않는다(빈 앵커 줄 특례 —
    /// `line_pieces::empty_anchor_line_stays`). 종이·쪽 기준 개체에는 특례가 없다(실측).
    #[allow(clippy::too_many_arguments)]
    fn header_footer_line_bands(
        &self,
        para: &Paragraph,
        area: &LayoutRect,
        frame: &LayoutRect,
        para_y: f64,
        page_number: u32,
        styles: &ResolvedStyleSet,
        block_bands: &mut Vec<(f64, f64)>,
    ) -> Vec<(f64, f64)> {
        let px = |hu: i32| hwpunit_to_px(hu, self.dpi);
        let mut own: Vec<(usize, bool, f64, f64)> = Vec::new();
        for (index, control) in para.controls.iter().enumerate() {
            // 그림과 도형은 그리기와 같은 틀에서 잰다(그림 = 영역, 도형 = `header_footer_frame`).
            let (common, width, height, paper) = match control {
                Control::Picture(picture) => {
                    let (width, height) = picture_display_size_hu(picture);
                    (&picture.common, px(width), px(height), area)
                }
                Control::Shape(shape) => {
                    let common = shape.common();
                    let (width, height) = self.resolve_object_size(common, area, frame, frame);
                    (common, width, height, frame)
                }
                _ => continue,
            };
            if common.treat_as_char || common.text_wrap != TextWrap::TopAndBottom || height <= 0.0 {
                continue;
            }
            let (x, y) = crate::renderer::float_placement::RegionFloatFrame {
                horz: *area,
                page: *paper,
                paper: *paper,
                para_y,
                dpi: self.dpi,
            }
            .ink_origin(common, width, height);
            if x + width <= area.x + 0.5 || x >= area.x + area.width - 0.5 {
                continue;
            }
            let top = y - px(i32::from(common.margin.top));
            let bottom = y + height + px(i32::from(common.margin.bottom));
            own.push((index, common.vert_rel_to == VertRelTo::Para, top, bottom));
        }
        let mut bands = block_bands.clone();
        block_bands.extend(own.iter().map(|&(_, _, top, bottom)| (top, bottom)));
        if own.is_empty() {
            return bands;
        }
        let comp = self.compose_header_footer_paragraph(para, page_number, styles);
        let line_height = comp.lines.first().map_or(0.0, |line| px(line.line_height)).max(0.5);
        let line_top = para_y
            + styles
                .para_styles
                .get(usize::from(para.para_shape_id))
                .map_or(0.0, |style| style.spacing_before.max(0.0));
        let blocking = own
            .iter()
            .find(|&&(_, _, top, bottom)| top < line_top + line_height && bottom > line_top);
        let stays = blocking.is_some_and(|&(index, by_paragraph, _, _)| {
            by_paragraph
                && crate::renderer::line_pieces::empty_anchor_line_stays(
                    para,
                    Some(index),
                    styles,
                    crate::renderer::line_pieces::AnchorList::Other,
                )
        });
        if !stays {
            bands.extend(own.iter().map(|&(_, _, top, bottom)| (top, bottom)));
        }
        bands
    }

    /// [hwpx-cowork] 2026-12-17 머리말·꼬리말의 떠 있는 개체가 만든 노드 범위를 그리기 층과 함께 적는다.
    /// 글 뒤로 = 0, 글 앞으로 = 2(같은 층은 zOrder), 그 밖(자리차지·어울림·글자처럼)은 적지 않는다 — 흐름 차례 그대로.
    /// `source` = (문단, 조판 부호) — zOrder 가 같으면 문서에 넣은 차례(한/글 2022 실측). 한 문단의 그림을 모두 놓은 뒤 도형을 놓으므로 노드 차례로는 알 수 없다.
    fn note_header_footer_float(
        ranges: &mut Vec<HeaderFooterFloat>,
        common: &CommonObjAttr,
        start: usize,
        end: usize,
        source: (usize, usize),
    ) {
        if common.treat_as_char || end <= start {
            return;
        }
        let plane = match common.text_wrap {
            TextWrap::BehindText => 0,
            TextWrap::InFrontOfText => 2,
            _ => return,
        };
        ranges.push((start, end, plane, common.z_order, source));
    }

    /// [hwpx-cowork] 2026-12-17 머리말·꼬리말 안 그리기 차례 = (층, zOrder, 넣은 차례) — 본문의 쪽 배치 목록과 같은 규칙
    /// 2026-11-25, 쪽 배치 목록 끼우기·배치 목록 차례 비교: 글 뒤 개체 → 글 → 글 앞 개체, 같은 층은 zOrder 가 큰 것이 위).
    /// 종전에는 문단·컨트롤 차례로만 그려, d1 머리말에서 앞서 놓인 글 앞 글맵시(zOrder 60002, 흰 'I'·'II'…)를
    /// 뒤에 놓인 글 뒤 사각형 배지(zOrder 33~69)가 덮어 로마 숫자가 보이지 않았다(한/글 2022 인쇄: 배지 위에 흰 숫자).
    /// 글 뒤·글 앞 층을 노드의 `layer` 로 싣지 않고 이 영역 안 차례만 바꾼다 — 층을 실으면 Canvas 의 쪽 전체 층 재생이 머리말
    /// 개체를 본문 위아래로 옮겨 SVG(영역 안 정렬)와 갈라진다.
    /// 2026-12-29: 그림은 `ImageNode.text_wrap` 만으로도 쪽 전체 층을 타서 이 차례와 상관없이 늘 도형 밑(글 뒤로)·본문 글 위(글 앞으로)에
    /// 그려졌다 — 떠 있는 개체를 모두 '흐름' 층으로 못 박는다(`RenderNode::paint_in_region_order`).
    /// 한/글 2022 실측 72경우(쪽 그림 = PDF): 본문 글 뒤 개체 → 머리말·꼬리말(글 뒤 → 글 → 글 앞,
    /// 층 안은 zOrder·같으면 넣은 차례, 그림·도형 구분 없음) → 본문 글 → 본문 글 앞 개체.
    fn order_header_footer_floats(
        area_node: &mut RenderNode,
        start: usize,
        ranges: &[HeaderFooterFloat],
    ) {
        if ranges.is_empty() || start >= area_node.children.len() {
            return;
        }
        let tail: Vec<RenderNode> = area_node.children.drain(start..).collect();
        let mut keyed: Vec<((u8, i32, (usize, usize)), RenderNode)> = tail
            .into_iter()
            .enumerate()
            .map(|(offset, mut node)| {
                let index = start + offset;
                let float = ranges.iter().find(|(s, e, ..)| (*s..*e).contains(&index));
                if float.is_some() {
                    node.paint_in_region_order();
                }
                let key = float.map_or((1, 0, (0, 0)), |(_, _, plane, z, source)| (*plane, *z, *source));
                (key, node)
            })
            .collect();
        keyed.sort_by_key(|(key, _)| *key);
        area_node.children.extend(keyed.into_iter().map(|(_, node)| node));
    }

    /// 저장 줄이 없는 TAC 표는 본문과 같은 상자·줄 소속·점유 결과를 사용한다.
    /// 글자용 합성 기준선으로 표 상단을 다시 추측하지 않는다. 필드 치환과
    /// 그림·도형의 머리말 전용 주소는 각자의 기존 소비 경로에 남긴다.
    fn header_footer_inline_table_plan(
        &self,
        para: &Paragraph,
        para_index: usize,
        styles: &ResolvedStyleSet,
        area: &LayoutRect,
        y: f64,
    ) -> Option<(
        crate::renderer::inline_flow::InlineFlowPlan,
        Vec<MeasuredTable>,
    )> {
        if !crate::renderer::para_has_no_stored_line_segs(para)
            || para
                .text
                .chars()
                .any(|ch| matches!(ch, '\u{0015}' | '\u{0016}' | '\u{0017}'))
            || !para.controls.iter().all(|control| {
                matches!(control, Control::Table(table) if table.common.treat_as_char)
                    || matches!(
                        control,
                        Control::SectionDef(_)
                            | Control::ColumnDef(_)
                            | Control::PageNumberPos(_)
                            | Control::PageNumCtrl(_)
                    )
            })
        {
            return None;
        }
        let style = styles.para_styles.get(para.para_shape_id as usize)?;
        let measured: Vec<_> = para
            .controls
            .iter()
            .enumerate()
            .filter_map(|(index, control)| match control {
                Control::Table(table) => {
                    let own = self.own_measured(table, styles);
                    Some(crate::renderer::height_measurer::MeasuredTable { para_index, control_index: index, ..own })
                }
                _ => None,
            })
            .collect();
        let container = LayoutRect {
            x: area.x + style.margin_left,
            width: area.width - style.margin_left - style.margin_right,
            ..*area
        };
        let (body_x, body_y, body_width, body_height) = self.current_body_area.get();
        let body = LayoutRect {
            x: body_x,
            y: body_y,
            width: body_width,
            height: body_height,
        };
        let paper = LayoutRect {
            x: 0.0,
            y: 0.0,
            width: self.current_paper_width.get(),
            height: self.current_page_height.get(),
        };
        let frame = crate::renderer::float_placement::ObjectPlacementFrame {
            container: &container,
            column: area,
            body: &body,
            paper: &paper,
            paragraph_y: y,
            alignment: style.alignment,
            dpi: self.dpi,
            extend_vert_limit: styles.flow_options.extend_vert_limit,
        };
        let tables = crate::renderer::inline_flow::object_rows::table_boxes((para_index, para), styles, &measured, self.dpi);
        let site = crate::renderer::inline_flow::record_rows::RowsSite {
            column: area, exclusions: &[], anchor: None, line_grid: 0, stored: false, tables: &tables, dpi: self.dpi, memo: None,
        };
        let mut plan = crate::renderer::inline_flow::record_rows::plan(para, styles, &frame, &site, &crate::storage::Unbounded).unwrap_or_else(|never| match never {})?;
        plan.relative_to(area.y);
        Some((plan, measured))
    }

    /// 머리말·꼬리말 안 용지·쪽 기준 개체를 재는 틀.
    ///
    /// 한/글은 머리말·꼬리말에 놓인 개체의 용지·쪽 기준 오프셋을 물리 용지나 본문
    /// 영역이 아니라 그 머리말·꼬리말 틀에서 잰다(그림은 #6608). 틀은 본문 왼쪽 끝·
    /// 본문 폭, 세로는 머리말이면 위 여백에서 머리말 여백까지, 꼬리말이면 본문
    /// 아래끝에서 꼬리말 여백까지다.
    ///
    /// `footer_area` 는 본문 아래끝부터 아래 여백까지 품는다(쪽 계산이 쓰는 rect 라
    /// 그대로 둔다). 꼬리말 틀의 높이는 `build_footer` 의 `margin_footer` 와 같은
    /// 관용구로 되찾는다 — 아래 정렬 개체가 아래 여백 끝까지 내려가지 않게.
    pub(super) fn header_footer_frame(&self, area: &LayoutRect, is_header: bool) -> LayoutRect {
        if is_header {
            return *area;
        }
        let page_height = self.current_page_height.get();
        if page_height <= 0.0 {
            return *area;
        }
        LayoutRect {
            height: (page_height - (area.y + area.height)).max(0.0),
            ..*area
        }
    }

    /// 머리말·꼬리말에 직접 놓인 용지·쪽 기준 부동 표의 원점 `(x, 위끝)`.
    ///
    /// `layout_table` 은 이 표를 본문 표처럼 용지 원점에서 재어, 위 여백만큼 위로
    /// 올린 머리말 표(용지 기준 세로 −위 여백)를 쪽 위로 내보내 잘랐고, 꼬리말 표는
    /// 쪽 맨 위(용지)·본문 위끝(쪽)·용지 오른쪽 아래 구석(아래·오른쪽 정렬)에 그렸다.
    /// 한/글 2024 PDF 실측: 글앞으로·자리차지·글뒤로·어울림 넷 모두 틀 원점이다.
    /// 정렬과 바깥 여백은 본문의 쪽·종이 기준 표와 같은 식이고(가로
    /// `compute_table_x_position`, 세로 `absolute_table_vertical_geometry`) 기준만
    /// `header_footer_frame` 이다. 문단·단 기준 가로는 종전 경로가 이미 머리말·꼬리말
    /// 영역(`table_area`) 안에서 풀므로 `None` 으로 남긴다.
    pub(super) fn header_footer_table_frame_origin(
        &self,
        table: &crate::model::table::Table,
        frame: &LayoutRect,
        paragraph_y: f64,
    ) -> Option<(Option<f64>, f64)> {
        if table.common.treat_as_char { return None; }
        // [hwpx-cowork] Region frame rules cover all relative references, margins and negative offsets.
        let region = crate::renderer::float_placement::RegionFloatFrame {
            horz: *frame, page: *frame, paper: *frame, para_y: paragraph_y, dpi: self.dpi,
        };
        let (x, y) = region.ink_origin(&table.common,
            hwpunit_to_px(table.common.width as i32, self.dpi),
            hwpunit_to_px(table.common.height as i32, self.dpi));
        Some((Some(x), y))
    }
}

#[cfg(test)]
mod header_footer_float_order_tests {
    use super::*;

    fn node(id: u32) -> RenderNode {
        RenderNode::new(id, RenderNodeType::Header, BoundingBox::new(0.0, 0.0, 1.0, 1.0))
    }

    /// [hwpx-cowork] 2026-12-17 머리말 안 그리기 차례: 글 뒤 개체(zOrder 차례) → 흐름(넣은 차례) → 글 앞 개체(zOrder 차례).
    /// 한/글 2022 인쇄 실측 d1(글 앞 글맵시 z60002 가 글 뒤 배지 z33 위)·A-1c96c53d8e98(글 앞 글상자가 머리말 글을 가림).
    #[test]
    fn header_footer_floats_draw_behind_flow_front_by_z_order() {
        let mut area = node(0);
        // 차례: [앞 z9][흐름][뒤 z5][뒤 z1][흐름][앞 z2]
        area.children = (1..=6).map(node).collect();
        let ranges = vec![(0, 1, 2, 9, (0, 0)), (2, 3, 0, 5, (0, 1)), (3, 4, 0, 1, (0, 2)), (5, 6, 2, 2, (1, 0))];
        LayoutEngine::order_header_footer_floats(&mut area, 0, &ranges);
        let ids: Vec<u32> = area.children.iter().map(|n| n.id).collect();
        assert_eq!(ids, vec![4, 3, 2, 5, 6, 1]);
    }

    /// [hwpx-cowork] 2026-12-29 한/글 2022 실측(머리말 안): 글 뒤 도형 z10 위에 글 뒤 그림 z20, 글 앞 그림 z10 위에 글 앞 도형 z20,
    /// 번호가 같으면 문서에서 나중에 넣은 것이 위. SVG 가 자식을 다시 줄 세워도 이 차례가 남고, 누르기가 읽는 배치는 원래 값이다.
    #[test]
    fn header_pictures_follow_region_order_like_shapes() {
        use crate::renderer::render_tree::ImageNode;
        let picture = |id: u32, wrap: TextWrap| {
            let mut image = ImageNode::new(1, None);
            image.text_wrap = Some(wrap);
            RenderNode::new(id, RenderNodeType::Image(image), BoundingBox::new(0.0, 0.0, 1.0, 1.0))
        };
        let mut area = node(0);
        // [뒤 도형 z10][뒤 그림 z20][글][앞 그림 z10][앞 도형 z20][뒤 그림 z30][뒤 도형 z30]
        area.children = vec![
            node(1),
            picture(2, TextWrap::BehindText),
            node(3),
            picture(4, TextWrap::InFrontOfText),
            node(5),
            picture(6, TextWrap::BehindText),
            node(7),
        ];
        // 그림 6 은 도형 7 보다 노드가 먼저지만 문서에서는 뒤(조판 부호 5 > 4)
        let ranges = vec![
            (0, 1, 0, 10, (0, 0)),
            (1, 2, 0, 20, (0, 1)),
            (3, 4, 2, 10, (0, 2)),
            (4, 5, 2, 20, (0, 3)),
            (5, 6, 0, 30, (0, 5)),
            (6, 7, 0, 30, (0, 4)),
        ];
        LayoutEngine::order_header_footer_floats(&mut area, 0, &ranges);
        let expected = vec![1, 2, 7, 6, 3, 4, 5];
        assert_eq!(area.children.iter().map(|n| n.id).collect::<Vec<_>>(), expected);
        let mut replay: Vec<&RenderNode> = area.children.iter().collect();
        replay.sort_by_key(|n| crate::renderer::svg::SvgRenderer::node_z_sort_key(n));
        assert_eq!(replay.iter().map(|n| n.id).collect::<Vec<_>>(), expected, "SVG 재정렬 뒤");
        assert_eq!(area.children[1].clicked_wrap(), Some(TextWrap::BehindText));
        assert_eq!(area.children[5].clicked_wrap(), Some(TextWrap::InFrontOfText));
        assert!(area.children.iter().all(|n| n.clicked_layer().is_none()));
    }

    /// 떠 있는 개체가 없으면 차례를 바꾸지 않고, 시작 앞(다른 소유)의 노드는 건드리지 않는다.
    #[test]
    fn header_footer_float_order_keeps_prefix_and_flow() {
        let mut area = node(0);
        area.children = (1..=4).map(node).collect();
        LayoutEngine::order_header_footer_floats(&mut area, 1, &[]);
        assert_eq!(area.children.iter().map(|n| n.id).collect::<Vec<_>>(), vec![1, 2, 3, 4]);
        LayoutEngine::order_header_footer_floats(&mut area, 2, &[(2, 3, 0, 7, (0, 0))]);
        assert_eq!(area.children.iter().map(|n| n.id).collect::<Vec<_>>(), vec![1, 2, 3, 4]);
        LayoutEngine::order_header_footer_floats(&mut area, 1, &[(1, 2, 2, 7, (0, 0))]);
        assert_eq!(area.children.iter().map(|n| n.id).collect::<Vec<_>>(), vec![1, 3, 4, 2]);
    }
}
