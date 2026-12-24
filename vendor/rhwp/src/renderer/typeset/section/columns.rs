//! 구역 columns 책임. 기존 조건과 호출 순서를 보존한다.
use super::SectionTypesetInput;
use crate::model::page::ColumnDirection;
use crate::renderer::typeset::{
    column_def_design_spacing_px, fit_boundary::hu, hwpunit_to_px,
    paper_overlay_object_bottom_abs_px, paragraph::grid, ColumnBreakType, ColumnType, Control,
    PageDef, PageItem, PageLayoutInfo, Paragraph, ResolvedStyleSet, TypesetEngine, TypesetState,
};

impl TypesetEngine {
    /// [hwpx-cowork] X1: 다단 다시 채우기·배분 단 균형 (신문형 단 정의 전환은 단 정의 전환).
    /// 같은 쪽의 완전한 일반 본문 문단만 다시 채우고, 수용한 줄을 그리기에 넘긴다.
    pub(super) fn refill_plain_two_columns<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        before: usize,
        definition_change: bool,
        storage: &S,
    ) -> Result<Option<f64>, S::Error> {
        if !st.profile.hwpx_container()
            || st.col_count != 2
            || st.current_zone_y_offset != 0.0
            || st.current_start_height != 0.0
            // [hwpx-cowork] 2026-11-30 주석 K13b: 각주 몫은 각주 영역 기록(`NoteArea::share_hu`)을 읽는다(`note_share_px`·`note_share_hu`) — 이 파일의 다른 자리도 같다.
            || st.note_share_px() != 0.0
            || st.current_bottom_fixed_exclusion != 0.0
            || st.current_endnote_flow
            || !st.deferred_column_shapes.is_empty()
            || !st.page_start_stored_frames.is_empty()
            || !st.deferred_next_column_stored_frames.is_empty()
            || st.wrap_around_cs >= 0
            || !st.current_column_wrap_around_paras.is_empty()
            || !st.current_column_overlay_continuations.is_empty()
            || !st.visible_float_exclusions.is_empty()
            || !st.page_anchored_bands.is_empty()
            || grid::paragraphs_line_grid(input.paragraphs) != 0
        {
            return Ok(None);
        }
        let previous_columns = st
            .pages
            .last()
            .map_or(&[][..], |page| page.column_contents.as_slice());
        let [current] = st.current_items.as_slice() else {
            return Ok(None);
        };
        let index = current.para_index();
        if index + 1 != before {
            return Ok(None);
        }
        let para = &input.paragraphs[index];
        let definition = input.paragraphs[..before]
            .iter()
            .rev()
            .find_map(|para| para.controls.iter().find_map(|control| match control {
                Control::ColumnDef(definition) => Some(definition),
                _ => None,
            }))
            .unwrap_or(input.column_def);
        if !definition.same_width
            || definition.column_count != 2
            || definition.direction != ColumnDirection::LeftToRight
            || definition.column_type != st.current_zone_column_type
            || !(definition.column_type == ColumnType::Distribute
                || (definition_change && definition.column_type == ColumnType::Normal))
            || !input.styles.para_styles.get(para.para_shape_id as usize)
                .is_some_and(|style| grid::is_plain_column_text(para, style))
            || (para.column_type == ColumnBreakType::Column
                && !para.controls.iter().any(|ctrl| matches!(ctrl, Control::ColumnDef(_))))
        {
            return Ok(None);
        }

        let width = st.layout.column_areas.first().map(|area| area.width);
        let formatted = self.format_paragraph_with_known_square_band_with_storage(
            para, input.composed.get(index), input.styles, width, false, storage,
        )?;
        let count = formatted.line_count();
        let original_cut = match (st.current_column, previous_columns, current) {
            (0, [], PageItem::FullParagraph { .. }) => count,
            (1, [left], PageItem::PartialParagraph { start_line, end_line, .. })
                if *end_line == count
                    && left.column_index == 0
                    && left.zone_y_offset == 0.0
                    && left.start_height == 0.0
                    && !left.endnote_flow
                    && left.wrap_anchors.is_empty()
                    && left.placement_records.is_empty()
                    && left.overlay_continuations.is_empty()
                    && matches!(left.items.as_slice(),
                        [PageItem::PartialParagraph { para_index, start_line: 0, end_line }]
                            if *para_index == index && end_line == start_line) => *start_line,
            _ => return Ok(None),
        };
        if count == 0
            || formatted.spacing_before != 0.0
            || formatted.spacing_after != 0.0
            || formatted.line_heights.iter().any(|height| *height <= 0.0)
            || formatted.line_spacings.iter().any(|gap| *gap < 0.0)
        {
            return Ok(None);
        }

        // 줄 사이 간격은 앞 줄을 전진시킬 때만 사용한다. 마지막 줄의 점유 끝이 단 사용량이다.
        let mut ends = Vec::new();
        storage.reserve(&mut ends, count)?;
        let mut top = 0_i64;
        for line in 0..count {
            let bottom = top + hu(formatted.line_heights[line], self.dpi);
            ends.push((top, bottom));
            top = bottom + hu(formatted.line_spacings[line], self.dpi);
        }
        let used = |start: usize, end: usize| {
            if start == end {
                0
            } else {
                ends[end - 1].1 - ends[start].0
            }
        };
        let left_used = used(0, original_cut);
        let right_used = used(original_cut, count);
        let maximum = left_used.max(right_used);
        let mut cut = original_cut;
        if maximum >= 1000 {
            // 단 남은 높이 평균/단 남은 높이: 최댓값에서 두 단의 평균 여유(반올림)를 뺀 한도.
            let mut limit = maximum - ((maximum - left_used) + (maximum - right_used) + 1) / 2;
            if limit > 0 && limit < maximum {
                loop {
                    // 단 처음: 비어 있는 첫 단에는 첫 줄을 놓는다.
                    cut = ends.partition_point(|&(_, bottom)| bottom <= limit).max(1);
                    if used(0, cut).max(used(cut, count)) <= limit || limit == maximum {
                        break;
                    }
                    limit = (limit + 1000).min(maximum);
                }
            }
        }
        let (Ok(left_hu), Ok(right_hu)) =
            (i32::try_from(used(0, cut)), i32::try_from(used(cut, count)))
        else {
            return Ok(None);
        };
        let left_height = hwpunit_to_px(left_hu, self.dpi);
        let right_height = hwpunit_to_px(right_hu, self.dpi);
        if cut != original_cut {
            // 독립 재저장본의 단 나눔은 이미 확정되어 있다. 처음 한 단에 채운 본문만 새로 자른다.
            if st.current_column != 0
                || st.host_compositions.contains_key(&index)
                || st.stored_column_top_spacings.contains_key(&index)
            {
                return Ok(None);
            }
            let accepted = st
                .computed_paragraphs
                .get(&index)
                .or(formatted.computed_paragraph.as_ref())
                .or_else(|| input.composed.get(index))
                .filter(|comp| comp.lines.len() == count);
            let Some(accepted) = accepted else {
                return Ok(None);
            };
            let accepted = crate::storage::try_clone(accepted, storage)?;
            st.remove_last_item();
            for (start_line, end_line, height) in [(0, cut, left_height), (cut, count, right_height)] {
                st.record_grid_paragraph_with_storage(index, &accepted, storage)?;
                st.append_item_with_storage(
                    PageItem::PartialParagraph { para_index: index, start_line, end_line },
                    storage,
                )?;
                st.align_flow_to(height);
                if start_line == 0 {
                    st.advance_after_multicolumn_fragment_with_storage(storage)?;
                }
            }
        }
        Ok(Some(left_height.max(right_height)))
    }

    pub(super) fn switch_column_definition<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        index: usize,
        origins: &mut Vec<(usize, f64)>,
        storage: &S,
    ) -> Result<(), S::Error> {
        let para = &input.paragraphs[index];
        let gap = self.section_column_spacing_hu.get().filter(|gap| *gap >= 0);
        let origin = if let Some(gap) = gap.filter(|gap| {
            st.col_count == 2 && para.controls.iter().any(|control| {
                matches!(control, Control::ColumnDef(cd)
                    if cd.column_count == 1 && cd.column_type == ColumnType::Normal && cd.spacing == 0)
            })
                && input.paragraphs[index..].iter().enumerate()
                    .take_while(|(offset, next)| *offset == 0 || (
                        next.column_type == ColumnBreakType::None
                            && !next.controls.iter().any(|control| matches!(control, Control::ColumnDef(_)))
                    ))
                    .all(|(_, next)| input.styles.para_styles.get(next.para_shape_id as usize)
                        .is_some_and(|style| grid::is_plain_column_text(next, style)))
                && st.current_height + hwpunit_to_px(*gap, self.dpi) < st.base_available_height()
        }) {
            self.close_band_with_storage(st, input, index, true, storage)?
                .map(|height| height + hwpunit_to_px(gap, self.dpi))
        } else {
            None
        };
        if let Some(origin) = self.process_multicolumn_break(
            st, index, input.paragraphs, input.page_def, input.styles, origin,
        ) {
            storage.push(origins, (st.pages.len() - 1, origin))?;
        }
        Ok(())
    }

    fn process_multicolumn_break(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        paragraphs: &[Paragraph],
        page_def: &PageDef,
        styles: &ResolvedStyleSet,
        balanced_origin: Option<f64>,
    ) -> Option<f64> {
        st.finish_deferred_column_shapes();
        let closing_column_type = st
            .current_items
            .last()
            .map(PageItem::para_index)
            .and_then(|index| crate::renderer::declared_column_type_at(paragraphs, index))
            .filter(|kind| *kind == st.current_zone_column_type);
        let plain_text_zone = balanced_origin.is_some() || crate::renderer::plain_text_column_zone(
            paragraphs,
            para_idx,
            closing_column_type,
            styles,
        );
        // [hwpx-cowork] X1: 다단 다시 채우기. 검증한 한 단→신문형 두 단의 평문 띠는
        // 앞 띠 마지막 줄의 본체 하단(뒤 줄간격 제외)과 구역 spaceColumns를 쓴다.
        let newspaper_origin = (st.col_count == 1
            && st.current_zone_y_offset == 0.0
            && st.note_share_px() == 0.0
            && plain_text_zone
            && st.profile.hwpx_container()
            && !styles.flow_options.base_line_spacing_on_line_grid
            && !styles.flow_options.adjust_vert_pos_of_line
            && grid::paragraphs_line_grid(paragraphs) > 0
            && grid::has_equal_newspaper_columns(&paragraphs[..=para_idx]))
            .then(|| {
                let gap = self.section_column_spacing_hu.get().filter(|gap| *gap >= 0)?;
                let PageItem::FullParagraph { para_index } = *st.current_items.last()? else {
                    return None;
                };
                let paragraph = &paragraphs[para_index];
                let is_plain = |index: usize| {
                    let para = &paragraphs[index];
                    styles.para_styles.get(para.para_shape_id as usize)
                        .is_some_and(|style| grid::is_plain_column_text(para, style))
                };
                if !is_plain(para_idx) || !st.current_items.iter().all(|item| {
                    matches!(item, PageItem::FullParagraph { para_index } if is_plain(*para_index))
                }) {
                    return None;
                }
                let end_line = st.computed_paragraphs.get(&para_index)
                    .map_or(paragraph.line_segs.len(), |comp| comp.lines.len());
                let bounds = st.paragraph_fragment_content_bottoms.get(&(para_index, end_line))?;
                ((bounds.flow_end - st.current_height).abs() <= self.dpi / 14400.0)
                    .then_some((para_index, bounds.content_bottom, gap))
            }).flatten();
        if let Some((para_index, content_bottom, _)) = newspaper_origin {
            // [hwpx-cowork] X1: 기존 그리기 경로는 띠를 닫을 때 원본 줄간격을 뺀다.
            // 그 경로에 수용한 본체 끝과 그 줄간격을 함께 발행해 앞 띠 높이를 공유한다.
            let spacing = paragraphs[para_index].line_segs.last()
                .map_or(0.0, |seg| hwpunit_to_px(seg.line_spacing.max(0), self.dpi));
            st.record_stored_paragraph_flow_end(para_index, content_bottom + spacing);
        }
        // 저장 줄의 내용 하단을 인증한 경우에만 영역 간격과 겹치는 문단 꼬리 여백을 제외한다.
        let closing_text_bounds = (st.col_count == 1 && plain_text_zone)
            .then(|| {
                let PageItem::FullParagraph { para_index } = st.current_items.last()? else {
                    return None;
                };
                let paragraph = paragraphs.get(*para_index)?;
                if !paragraph.controls.is_empty() {
                    return None;
                }
                let bounds = *st
                    .paragraph_fragment_content_bottoms
                    .get(&(*para_index, paragraph.line_segs.len()))?;
                let trailing = hwpunit_to_px(paragraph.line_segs.last()?.line_spacing, self.dpi);
                let after = styles
                    .para_styles
                    .get(paragraph.para_shape_id as usize)?
                    .spacing_after;
                let tail = bounds.flow_end - bounds.content_bottom - after;
                (tail.abs() < 1e-6 || (tail - trailing).abs() < 1e-6).then_some(bounds)
            })
            .flatten();
        st.flush_column();
        let blank_tail_spacing = (st.col_count == 1)
            .then(|| {
                let column = st.pages.last()?.column_contents.last()?;
                crate::renderer::blank_band::stored_blank_tail_spacing(
                    st.profile,
                    &column.items,
                    paragraphs,
                    self.dpi,
                )
            })
            .flatten()
            .filter(|spacing| *spacing <= st.current_height)
            .unwrap_or(0.0);
        let trailing_spacing = st
            .pages
            .last()
            .and_then(|page| page.column_contents.last())
            .map_or(0.0, |column| {
                crate::renderer::solo_zone_trailing_spacing_px(
                    &column.items,
                    paragraphs,
                    usize::from(st.col_count),
                    self.dpi,
                )
            });
        // 두 값은 같은 후행 띠의 대안 증거다. 중복 차감하지 않는다.
        let closing_content_height =
            (st.current_height - blank_tail_spacing.max(trailing_spacing)).max(0.0);
        let closing_content_height = closing_text_bounds
            .filter(|bounds| blank_tail_spacing == 0.0 && bounds.flow_end == st.current_height)
            .map_or(closing_content_height, |bounds| bounds.content_bottom);

        // [Task #874 Case 5] leaving zone 의 height 계산 시 마지막 라인의 trailing
        // line_spacing 을 제외한다. zone 간 gap 은 design_spacing/2 + solo_zone_pad 가
        // 이미 담당하므로 vpos_zone_height 에 trailing_ls 까지 더하면 이중 가산.
        // 한컴 PDF 측정 (shortcut.hwp 1쪽): 본문 첫 줄 top 195.3 px (Hancom) vs 210.7 px
        // (rhwp pre) = +15.4 px (≈11.5pt) 넓다. 제목 paragraph 의 trailing_ls 16 px 이
        // vpos_zone_height 에 포함되어 다음 zone(헤더 띠 + 본문)을 일괄 16 px 하향.
        // pi=80 (21_언어_기출_편집가능본 test_544) 회귀 없음 — pi=80 은 zone 내부 box
        // 인접 paragraph 로 trailing_ls 가 layout 의 y_offset 에서 포함됨 (이 변경은 zone
        // 전환 시의 vpos_zone_height 만 수정).
        let vpos_zone_height = if para_idx > 0 {
            let mut max_vpos_end: i32 = 0;
            let mut prev_is_floating_anchor = false;
            for prev_idx in (0..para_idx).rev() {
                if let Some(last_seg) = paragraphs[prev_idx].line_segs.last() {
                    let vpos_end = last_seg.vertical_pos.saturating_add(last_seg.line_height);
                    if vpos_end > max_vpos_end {
                        max_vpos_end = vpos_end;
                    }
                    prev_is_floating_anchor =
                        crate::renderer::layout::para_is_floating_overlay_anchor(
                            &paragraphs[prev_idx],
                        );
                    break;
                }
            }
            // [#2019 부분 완화] leaving zone 높이는 "이 페이지에서 콘텐츠가 내려간 높이"여야
            // 한다. 별지 서식처럼 stored vpos 가 섹션 누적 좌표인 문서에서는 max_vpos_end 가
            // 페이지 높이를 크게 넘어 zone 전환마다 새 페이지가 생기므로, 우선 흐름 누적값
            // (st.current_height, page-상대)을 대신 쓴다. 이 역시 완전한 한글 모델은 아니며,
            // Paper 앵커 object extent 기반 page-local 계산으로 교체되어야 한다.
            let max_vpos_px = hwpunit_to_px(max_vpos_end, self.dpi);
            if max_vpos_end > 0
                && !prev_is_floating_anchor
                && max_vpos_px <= st.base_available_height()
            {
                // 사다리는 **한글의 쪽 경계** 기준이라, 한글이 이미 쪽을 끊은 자리에서는
                // 직전 문단의 vpos 가 다음 쪽 상단 값이 되어 이 쪽이 실제로 소비한 높이를
                // 크게 밑돈다. 그러면 아래 Task #853 가드가 "아직 여유 있다" 로 오판해
                // 새 zone 을 같은 쪽에 얹는다 (2990099 주파수 분배표 115쪽: 사다리 76px
                // vs 실소비 867.4px — zone 두 개가 1657.3px 로 본문 876.9px 에 겹쳐
                // 745.7px 이 쪽 밖으로 나갔다). 흐름 누적은 이 쪽에 실제로 놓인 양이므로
                // 둘 중 큰 값이 이 쪽의 소비량이다.
                max_vpos_px.max(closing_content_height)
            } else {
                closing_content_height
            }
        } else {
            closing_content_height
        };
        // [Task #853] zone 전환 시 디자인 spacing(1단 ColumnDef 의 `간격`)을 세로 간격으로:
        // (이전 zone 디자인 spacing /2) + (새 zone 디자인 spacing /2) 를 더한다.
        // shortcut.hwp 1쪽: 제목 zone(0mm) → 헤더 띠 zone(10mm) → 본문 zone(2단, 0)
        //   → 제목↔헤더 = 5mm, 헤더↔본문 = 5mm (한컴 PDF 정합).
        let new_ds = paragraphs[para_idx]
            .controls
            .iter()
            .find_map(|c| {
                if let Control::ColumnDef(cd) = c {
                    Some(column_def_design_spacing_px(cd, self.dpi))
                } else {
                    None
                }
            })
            .unwrap_or(0.0);
        // [Task #866] 직전 zone 의 마지막 paragraph 가 wrap=위아래 인 글자처럼-취급 표(헤더 띠)를
        // 보유하고 그 zone 의 1단 ColumnDef 간격이 0 이면, 표의 저장 줄 수에 따라
        // 저장 줄이 소비한 아래 여백 또는 선행 줄의 몫을 제외한 높이를 예약한다(한컴 PDF 측정:
        // shortcut.hwp 2·3쪽 헤더 띠 하단↔본문 ~28~33px). ColumnDef 간격>0 인 헤더 띠(1쪽
        // 등)는 그 간격이 이미 zone 사이 여백이 되므로 제외.
        // [Task #874 Stage 2] design_spacing 조건을 ≤ 1mm(=3.8px) 까지 인정. 페이지 break 후
        // current_zone_design_spacing_px 가 stale state 로 1mm 남은 경우 (shortcut.hwp 6쪽
        // pi=210 '도구' 헤더띠 zone cd 가 pi=209 cd=1mm 인 케이스) 도 헤더띠 leaving 으로 식별.
        let tac_band_extra: f64 = if st.current_zone_design_spacing_px < 4.0 {
            (0..para_idx)
                .rev()
                .find(|&i| !paragraphs[i].line_segs.is_empty())
                .and_then(|pi| {
                    paragraphs[pi].controls.iter().find_map(|c| match c {
                        Control::Table(t)
                            if t.common.treat_as_char
                                && matches!(
                                    t.common.text_wrap,
                                    crate::model::shape::TextWrap::TopAndBottom
                                ) =>
                        {
                            if paragraphs[pi].line_segs.len() > 1 {
                                Some(crate::renderer::partial_tac_header_tail_px(
                                    t.seat_height(),
                                    t.outer_margin_bottom,
                                    paragraphs[pi]
                                        .line_segs
                                        .last()
                                        .map_or(0, |line| line.line_spacing),
                                    self.dpi,
                                ))
                            } else {
                                Some(crate::renderer::single_tac_header_tail_px(
                                    t.seat_height(),
                                    t.outer_margin_top,
                                    self.dpi,
                                ))
                            }
                        }
                        _ => None,
                    })
                })
                .unwrap_or(0.0)
        } else {
            0.0
        };
        // [Task #866 v2 Stage 2/4] zone 전환 시 추가 세로 여백.
        // (1) 1단/간격=0 zone(헤더 띠 / `<...>` 소제목) 진입·이탈: +1500 HU(=20px).
        //     shortcut.hwp 4쪽 `개체 모양 복사`↔`<스타일에서>`, 6쪽 `도구`↔`맞춤법 검사` 등.
        // (2) [단나누기](ColumnBreakType::Column) 로 시작하는 새 zone: +1500 HU(=20px).
        //     배분 다단 zone 의 마지막 컬럼 [단나누기] = 같은 ColumnDef 로 새 밴드 → 한컴 PDF
        //     상 이전 밴드와 ~한 본문 줄 간격(shortcut.hwp 3쪽 `화면 확대 100%`↔`<편집 화면
        //     분할에서>`). Stage 1 의 Distribute 마지막 컬럼 라우팅과 정합.
        let entering_solo_zero = paragraphs[para_idx].controls.iter().any(|c| {
            matches!(c,
            Control::ColumnDef(cd) if cd.column_count.max(1) <= 1 && cd.spacing <= 283)
        });
        let leaving_solo_zero = st.col_count <= 1 && st.current_zone_design_spacing_px < 0.5;
        // [Task #866 v3 Stage 1] 헤더 띠 zone (TAC wrap=TopAndBottom 표) 의 leaving 은
        // `tac_band_extra` 는 표의 저장 줄 수에 맞는 잔여 높이를 이미 예약한다.
        // 헤더 띠 다음의 명시 단나누기까지 추가 pad 로 세면 같은 물리 간격을
        // 다시 더하므로, 이 경우에는 진입·이탈 pad 를 모두 제외한다.
        let leaving_is_header_band = leaving_solo_zero && tac_band_extra > 0.5;
        let column_break_new_band = paragraphs[para_idx].column_type == ColumnBreakType::Column;
        let new_band_is_multicol = paragraphs[para_idx]
            .controls
            .iter()
            .any(|c| matches!(c, Control::ColumnDef(cd) if cd.column_count.max(1) > 1));
        let title_exit_pad = para_idx.checked_sub(1).and_then(|previous| {
            crate::renderer::solo_title_exit_pad_px(
                &paragraphs[previous],
                &paragraphs[para_idx],
                st.current_zone_design_spacing_px,
                new_ds,
                self.dpi,
            )
        });
        let header_entry_pad = para_idx.checked_sub(1).and_then(|previous| {
            crate::renderer::solo_header_gap_half_px(
                &paragraphs[previous],
                &paragraphs[para_idx],
                self.dpi,
            )
        });
        let header_exit_pad = para_idx.checked_sub(2).and_then(|title| {
            crate::renderer::solo_header_gap_half_px(
                &paragraphs[title],
                &paragraphs[title + 1],
                self.dpi,
            )
        });
        let solo_zone_pad = if leaving_is_header_band {
            0.0
        } else if let Some(pad) = header_entry_pad.or(header_exit_pad) {
            pad
        } else if let Some(title_exit_pad) = title_exit_pad {
            title_exit_pad
        } else if column_break_new_band && st.col_count > 1 && new_band_is_multicol {
            crate::renderer::multicol_band_break_pad_px(self.dpi)
        } else if entering_solo_zero || leaving_solo_zero || column_break_new_band {
            crate::renderer::solo_zone_pad_px(
                entering_solo_zero,
                st.col_count > 1,
                (self.profile.get().hwp5_container() || self.profile.get().hwpx_container())
                    .then(|| self.section_column_spacing_hu.get())
                    .flatten(),
                self.dpi,
            )
        } else {
            0.0
        };
        let blank_tail_excess = st.pages.last().map_or(0.0, |page| {
            crate::renderer::parallel_blank_tail_spacing_excess_px(
                &page.column_contents,
                paragraphs,
                self.dpi,
            )
        });
        let candidate_offset = if let Some(origin) = balanced_origin {
            origin
        } else if let Some((_, content_bottom, gap)) = newspaper_origin {
            st.current_zone_y_offset + content_bottom + hwpunit_to_px(gap, self.dpi)
        } else {
            st.current_zone_y_offset
                + (vpos_zone_height - blank_tail_excess - header_entry_pad.unwrap_or(0.0) * 2.0)
                    .max(0.0)
                + tac_band_extra
                + st.current_zone_design_spacing_px / 2.0
                + new_ds / 2.0
                + solo_zone_pad
        };
        let paper_overlay_tail_overflows_page = paragraphs[para_idx].column_type
            == ColumnBreakType::Column
            && Self::upcoming_paper_overlay_tail_overflows_page(
                para_idx, paragraphs, &st.layout, self.dpi,
            );

        // [Task #853] 새 zone 이 현재 페이지 하단 가까이(여유 ≲ 헤더 띠 1개 높이)에서 시작하면
        // 그 zone 의 콘텐츠(헤더 띠 ~47px 또는 본문 줄들)가 body 하단을 넘어 렌더되므로 다음
        // 페이지로 넘긴다. (shortcut.hwp 3쪽~6쪽 — 다단 zone 다수 누적 시 잔여 콘텐츠가
        // 본문영역을 넘어 바닥 여백에 그려지던 결함)
        // 제약 없는 텍스트 zone은 실제 format 결과의 첫 줄 수용 판정을 사용한다.
        // 개체·keep 제약을 포함한 zone의 기존 밴드 예약은 유지한다.
        // [hwpx-cowork] 2026-12-22: 개체 없는 문단으로 여는 영역은 그 첫 줄이 들어가면 이 쪽이다. 한/글 2022 basic shortcut 5쪽 문단 209(46332 + 1200)·6쪽
        // 문단 250(48864 + 1000)은 본문 51024 안 — 종전 6000 예약으로 두 쪽이 늘었다. 표·그림으로 여는 띠는 종전 예약 그대로.
        let first_line_only = paragraphs[para_idx]
            .controls
            .iter()
            .all(|control| matches!(control, Control::ColumnDef(_) | Control::SectionDef(_)))
            .then(|| paragraphs[para_idx].line_segs.first())
            .flatten()
            .filter(|line| line.line_height > 0)
            .map(|line| hwpunit_to_px(line.line_height, self.dpi));
        let reserved_height = if plain_text_zone {
            0.0
        } else if let Some(line) = first_line_only {
            line
        } else {
            hwpunit_to_px(6000, self.dpi)
        };
        let starts_new_page = paper_overlay_tail_overflows_page
            || candidate_offset > st.base_available_height() - reserved_height;
        if starts_new_page {
            st.push_new_page();
            // 새 페이지 첫 zone: 새 zone 디자인 spacing /2 만 (이전 zone 은 이전 페이지).
            st.align_zone_origin(new_ds / 2.0);
        } else {
            st.align_zone_origin(candidate_offset);
        }
        st.initialize_zone_spacing(new_ds, plain_text_zone);
        st.restart_zone_columns();

        for ctrl in &paragraphs[para_idx].controls {
            if let Control::ColumnDef(cd) = ctrl {
                st.enter_column_definition(cd.column_count.max(1));
                let new_layout = PageLayoutInfo::from_page_def(page_def, cd, self.dpi);
                // [Task #702] 새 zone 의 ColumnType 반영. Distribute(배분) 단에서
                // 짧은 컬럼 vpos-reset 검출 임계값 완화용.
                st.install_zone_layout(new_layout, cd.column_type);
                break;
            }
        }
        balanced_origin.filter(|_| !starts_new_page)
    }
    /// [#2019 v3] 명시 단나누기 뒤에 이어지는 Paper-overlay footer band 가
    /// body frame 하단을 넘고, 곧 명시 쪽나누기가 이어지면 그 band 는 현재 쪽
    /// 꼬리에 억지로 붙이지 않고 다음 물리 쪽에 배치한다.
    ///
    /// 74312 별지 서식의 처리절차 하단 꼬리는 Paper 절대좌표(용지 기준)라
    /// 흐름 높이를 거의 소비하지 않지만, 한컴 PDF 는 body 하단 아래쪽 항목
    /// 일부를 다음 쪽 footer 로 넘긴다. 일반 텍스트/표 band 로 확장하지 않도록
    /// "전부 빈 부동 overlay 앵커 + 직후 Page/Section break" 에만 한정한다.
    pub(in crate::renderer::typeset) fn upcoming_paper_overlay_tail_overflows_page(
        para_idx: usize,
        paragraphs: &[Paragraph],
        layout: &PageLayoutInfo,
        dpi: f64,
    ) -> bool {
        let body_bottom_abs = layout.body_area.y + layout.body_area.height;
        let mut saw_overlay = false;
        let mut overflows = false;
        let mut idx = para_idx + 1;

        while let Some(para) = paragraphs.get(idx) {
            if idx > para_idx + 1
                && (para.column_type != ColumnBreakType::None
                    || para
                        .controls
                        .iter()
                        .any(|ctrl| matches!(ctrl, Control::ColumnDef(_))))
            {
                let follows_explicit_page_break = matches!(
                    para.column_type,
                    ColumnBreakType::Page | ColumnBreakType::Section
                );
                return saw_overlay && overflows && follows_explicit_page_break;
            }

            if para.text.trim().is_empty() && para.controls.is_empty() {
                idx += 1;
                continue;
            }
            if !crate::renderer::layout::para_is_floating_overlay_anchor(para) {
                return false;
            }

            saw_overlay = true;
            if paper_overlay_object_bottom_abs_px(para, dpi)
                .is_some_and(|bottom| bottom > body_bottom_abs + 1.0)
            {
                overflows = true;
            }
            idx += 1;
        }

        false
    }
    /// [Task #846] 마지막 단에서 명시적 단나누기(`ColumnBreakType::Column`, 새 ColumnDef 없음)
    /// 를 만났을 때: 새 페이지가 아니라 같은 col_count 로 같은 페이지에 새 단-밴드를 시작한다
    /// (≈ 닫힌 #768). 단, 새 밴드가 본문에 들어갈 공간(이 문단 첫 줄)이 없으면 새 페이지로 넘긴다.
    /// 규칙: `누적_밴드_높이 + 현_밴드_높이(= max(컬럼별 채움)) < 본문_높이` 이면 새 밴드, 아니면 새 페이지.
    pub(in crate::renderer::typeset) fn start_new_column_band(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        paragraphs: &[Paragraph],
    ) {
        st.finish_deferred_column_shapes();
        st.flush_column();

        // 새 밴드로 들어갈 콘텐츠에 떠다니는(글자처럼 취급이 아닌) 개체가 있으면
        // 같은 페이지에 밴드를 만들지 않고 새 페이지로 넘긴다.
        if Self::upcoming_band_has_floating_object(para_idx, paragraphs) {
            st.push_new_page();
            return;
        }

        // 방금 닫힌 밴드의 높이 = 그 밴드 각 단의 마지막 문단 vpos_end 중 최댓값.
        let zone_off = st.current_zone_y_offset;
        let mut band_height_px = 0.0_f64;
        if let Some(page) = st.pages.last() {
            for cc in page.column_contents.iter().rev() {
                if cc.zone_y_offset != zone_off {
                    break;
                }
                let last_para_idx = cc.items.iter().rev().find_map(|it| match it {
                    PageItem::FullParagraph { para_index }
                    | PageItem::PartialParagraph { para_index, .. }
                    | PageItem::Table { para_index, .. }
                    | PageItem::PartialTable { para_index, .. }
                    | PageItem::Shape { para_index, .. } => Some(*para_index),
                    PageItem::EndnoteSeparator { .. } => None,
                });
                if let Some(pi) = last_para_idx {
                    if let Some(seg) = paragraphs.get(pi).and_then(|p| p.line_segs.last()) {
                        let v = hwpunit_to_px(
                            seg.vertical_pos
                                .saturating_add(seg.line_height)
                                .saturating_add(seg.line_spacing),
                            self.dpi,
                        );
                        if v > band_height_px {
                            band_height_px = v;
                        }
                    }
                }
            }
        }
        if band_height_px <= 0.0 {
            band_height_px = st.current_height;
        }

        let first_line_h = paragraphs
            .get(para_idx)
            // [hwpx-cowork] 2026-11-28 단 K9c: 첫 줄 전진 = 줄 기록.
            .and_then(|p| crate::renderer::typeset::line_advance::first_line_advance_hu(&p.line_segs))
            .map(|advance| hwpunit_to_px(advance, self.dpi))
            .filter(|h| *h > 0.0)
            .unwrap_or(1.0);
        let room_after_band = st.available_height() - band_height_px;

        if room_after_band >= first_line_h {
            st.advance_zone_origin(band_height_px);
            st.restart_zone_columns();
        } else {
            st.push_new_page();
        }
    }
    /// 명시적 단나누기 다음 밴드(= `para_idx` 부터 다음 나누기/새 ColumnDef 직전까지)에
    /// 떠다니는 개체(글자처럼 취급이 아닌 표/그림/그리기 개체)가 있는지.
    pub(in crate::renderer::typeset) fn upcoming_band_has_floating_object(
        para_idx: usize,
        paragraphs: &[Paragraph],
    ) -> bool {
        for (offset, p) in paragraphs[para_idx..].iter().enumerate() {
            if offset > 0
                && (p.column_type != ColumnBreakType::None
                    || p.controls
                        .iter()
                        .any(|c| matches!(c, Control::ColumnDef(_))))
            {
                break;
            }
            for ctrl in &p.controls {
                let floating = match ctrl {
                    Control::Table(t) => !t.common.treat_as_char,
                    Control::Shape(s) => !s.common().treat_as_char,
                    Control::Picture(pic) => !pic.common.treat_as_char,
                    _ => false,
                };
                if floating {
                    return true;
                }
            }
        }
        false
    }
}
