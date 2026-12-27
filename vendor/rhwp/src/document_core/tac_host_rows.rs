//! 편집으로 높이가 바뀐 글자처럼 취급 표의 크기와 그 표가 놓인 본문 저장 줄을 맞춘다.
//!
//! 한컴은 칸 높이(cellSz)는 그대로 두고 표 높이(sz)를 행 내용으로 다시 정한다. 표가 놓인
//! 저장 줄도 같은 차이만큼 키우거나 줄이고, 그 뒤 줄과 뒤 문단의 vpos를 같은 차이만큼
//! 옮긴다. 표 앞 줄(구역·단 정의만 든 줄 등)과 문단 사이 간격은 저장값 그대로 둔다.
//! 저장 줄이 옛 높이로 남으면 그 줄을 쓰는 배치가 표를 거절하고, 다시 열면 뒤 문단이
//! 옛 줄 끝으로 올라붙는다. 높이는 쪽 나누기가 잰 값을 쓰고, 줄을 고치면 쪽을 다시 나눈다.
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::renderer::composer::build_line::row_metrics;
use crate::renderer::composer::inline_box_rows::rows_beside_blanks;
use crate::renderer::composer::{compute_line_spacing_hwp, paragraph_flow_end};
use crate::renderer::layout::control_line_seg_index;
use crate::renderer::list_layout::{inline_tables, mixes_with_tables, rows_hold_tables};
use crate::renderer::px_to_hwpunit;
use crate::renderer::render_tree::RenderNodeType;
use crate::renderer::style_resolver::ResolvedStyleSet;

/// px 왕복 반올림 오차는 높이 변화로 보지 않는다.
const ROUNDING_HU: i64 = 10;

/// 직전 쪽 나누기 측정과 비교할 표: (구역, 문단, 컨트롤, 직전 측정 높이 px).
pub(crate) type TacHostRowCandidate = (usize, usize, usize, f64);

#[cfg(test)]
thread_local! {
    /// 시험: (줄을 늘 쪽을 나눈 뒤에 맞춘다, 그래서 쪽을 다시 나눈 횟수).
    pub(crate) static SYNCED_LATE: std::cell::Cell<(bool, u32)> = const { std::cell::Cell::new((false, 0)) };
}

impl DocumentCore {
    /// 이번 쪽 나누기에서 다시 잴, 바뀐 문단의 글자처럼 취급 표와 직전 측정 높이.
    /// 구역 전체를 다시 재는 경우(불러오기 등)는 편집한 표를 가릴 수 없어 넣지 않는다.
    ///
    /// [hwpx-cowork] 2026-12-24 새 표 조판은 고친 문단을 따로 적으므로(`InteractiveLayout::touched`) 그때도 가릴 수 있다. 칸의 글자 크기·문단 간격을 바꾸면
    /// 구역 전체를 다시 재는데, 여기서 빼면 화면은 자란 표만큼 뒤 글을 내리고 저장 줄은 옛 자리에 남는다. 두 자리가 어긋난 떠 있는 표는 세로 오프셋을 두 번
    /// 더해 놓이고 끝이 쪽 밖으로 나갔다(공개 문서 `rowbreak-problem-pages`). 끈 길과, 문단을 혼자 쓰지 않는 표의 후보는 전과 같다.
    pub(crate) fn tac_host_row_candidates(&self) -> Vec<TacHostRowCandidate> {
        let mut candidates = Vec::new();
        // 쪽 나눔이 밀린 동안 기록만 다시 짠 문단(`unseated`)도 고친 문단이다. 고친 문단은 끈 길에서도 적지만(쪽 조각을 맞추려고 — `piece_fit`) 여기서는 안 쓴다.
        let (touched, unseated) = (&self.interactive_layout.touched, &self.interactive_layout.unseated);
        let any = |set: &std::collections::BTreeSet<(usize, usize)>, section| set.range((section, 0)..(section + 1, 0)).next().is_some();
        for (section_idx, dirty) in self.dirty_paragraphs.iter().enumerate() {
            let (Some(section), Some(measured)) = (
                self.document.sections.get(section_idx),
                self.measured_sections.get(section_idx),
            ) else {
                continue;
            };
            if dirty.is_none() && !any(touched, section_idx) && !any(unseated, section_idx) {
                continue;
            }
            for (para_idx, para) in section.paragraphs.iter().enumerate() {
                let edited = dirty.as_deref().is_some_and(|dirty| dirty.get(para_idx).copied().unwrap_or(false));
                let at = (section_idx, para_idx);
                let noted = (dirty.is_none() && touched.contains(&at)) || unseated.contains(&at);
                if !(edited || noted) {
                    continue;
                }
                for (control_idx, control) in para.controls.iter().enumerate() {
                    if !matches!(control, Control::Table(table) if table.common.treat_as_char) {
                        continue;
                    }
                    let previous = measured.get_measured_table(para_idx, control_idx);
                    // 글이나 다른 개체와 한 문단인 옛 길 표는(`lane::Needs::place`) 끈 길과 후보가 같아야 한다. 넣으면 칸 글자를 30pt 로 키울 때 표가
                    // 275px 뛴다(`hwpx-01` 0/3/1).
                    let mixed = || mixes_with_tables(para) && previous.is_some();
                    if !edited && !crate::renderer::list_layout::sole_in_empty_paragraph(para, control_idx) && !mixed() {
                        continue;
                    }
                    if let Some(previous) = previous {
                        candidates.push((
                            section_idx,
                            para_idx,
                            control_idx,
                            previous.total_height,
                        ));
                    }
                }
            }
        }
        candidates
    }

    /// 쪽 나누기가 방금 잰 높이가 직전과 달라진 표의 저장 줄을 맞춘다. 바꾼 것이 있으면 true다.
    /// 쪽 나누기와 같은 측정값을 쓰므로, 다시 쪽을 나누면 저장 줄 경로가 표를 받아들인다.
    pub(crate) fn sync_tac_host_rows(&mut self, candidates: &[TacHostRowCandidate]) -> bool {
        let rounding = crate::renderer::hwpunit_to_px(ROUNDING_HU as i32, self.dpi);
        let mut changed = false;
        for &(section_idx, para_idx, control_idx, previous) in candidates {
            let Some(current) = self
                .measured_sections
                .get(section_idx)
                .and_then(|section| section.get_measured_table(para_idx, control_idx))
                .map(|table| table.total_height)
            else {
                continue;
            };
            if (current - previous).abs() <= rounding {
                continue;
            }
            changed |= self.sync_record_host_row(section_idx, para_idx, control_idx, previous);
        }
        #[cfg(test)]
        SYNCED_LATE.set((SYNCED_LATE.get().0, SYNCED_LATE.get().1 + u32::from(changed)));
        changed
    }

    /// [hwpx-cowork] 2026-12-24 새 길의 표는 쪽을 나누기 **전에** 잴 수 있다(`record_tables` — 정규화와 구역 측정이 쓸 바로 그 벌). 그 높이로 표가 놓인
    /// 줄을 미리 맞추면 쪽을 한 번만 나눈다: 종전에는 나눈 뒤에 맞추고 처음부터 다시 나눠, 표가 자라는 Enter 가 두 배로 걸렸다(공개 문서
    /// `issue8971` 10.5 → 20.7ms, `issue8060` 27 → 70ms). 하는 일과 차례는 나눈 뒤의 것([`Self::sync_tac_host_rows`])과 같다.
    ///
    /// 돌려주는 것은 나눈 뒤에 볼 후보다. 옛 길로 가는 후보가 하나라도 있으면 그 높이는 나눠 봐야 알고 줄을 옮기는 차례가 섞이므로 모두 뒤에서 한다.
    pub(crate) fn sync_record_host_rows_ahead(&mut self, candidates: Vec<TacHostRowCandidate>) -> Vec<TacHostRowCandidate> {
        // 이미 짠 것을 넘겨받거나 여러 걸음으로 나눠 짜는 쪽 나눔은 이번에 다시 재지 않을 수 있다 — 종전 차례를 둔다.
        let measures_now = !self.interactive_layout.advancing
            && self.progressive_open_completed.is_none()
            && self.typeset_tail_completed.is_none()
            && self.supplied_layout.is_none();
        #[cfg(test)]
        let measures_now = measures_now && !SYNCED_LATE.get().0;
        if candidates.is_empty() || !measures_now {
            return candidates;
        }
        let mut made = Vec::with_capacity(candidates.len());
        for &(section, para, control, previous) in &candidates {
            let tables = self.record_tables(section).filter(|_| self.dirty_sections.get(section) == Some(&true));
            match tables.as_ref().and_then(|tables| tables.get(para, control)) {
                Some((_, table)) => made.push(((section, para, control), previous, table.whole.clone())),
                _ => return candidates,
            }
        }
        let mut changed = false;
        for ((section, para, control), previous, whole) in &made {
            let Some(Control::Table(table)) = self.document.sections[*section].paragraphs[*para].controls.get(*control) else {
                continue;
            };
            let (height, extra) = whole.seat(table);
            let current = crate::renderer::hwpunit_to_px(height + extra, self.dpi);
            if (current - previous).abs() > crate::renderer::hwpunit_to_px(ROUNDING_HU as i32, self.dpi) {
                changed |= self.fit_record_host_row(*section, *para, *control, (height, extra), *previous);
            }
        }
        if !changed {
            return Vec::new();
        }
        // 줄을 옮긴 문단도 이번에 다시 잰다. 거기 든 표는 종전의 둘째 나눔처럼 나눈 뒤에 본다.
        let mut rest = self.tac_host_row_candidates();
        rest.retain(|(section, para, control, _)| !made.iter().any(|(at, ..)| *at == (*section, *para, *control)));
        rest
    }

    /// 구역의 `page` 번째 쪽에 그린 본문 줄 모두 — (놓인 단(`column_contents` 의 번호), (문단, 가로 조각 번호), 단 위끝에서의 자리 HU). 차례는 정하지 않는다.
    pub(crate) fn drawn_rows_by_column(&self, section: usize, page: usize) -> Option<Vec<(usize, (usize, usize), i32)>> {
        let before: usize = self.pagination.get(..section)?.iter().map(|result| result.pages.len()).sum();
        let current = self.dirty_sections.get(section) == Some(&false) && !self.typeset_tail_pending();
        let tree = self.build_page_tree_cached(u32::try_from(before + page).ok()?).ok().filter(|_| current)?;
        // 캡션 같은 목록의 글줄도 단 바로 아래에 제 번호(대개 0)로 그려진다 — 이 쪽에 놓은 문단의 줄만 본다(공개 문서 `customs-aeo` 6쪽: 캡션 줄이 문단 0 의 줄로 읽혔다).
        let columns = &self.pagination[section].pages.get(page)?.column_contents;
        let placed: std::collections::HashSet<usize> = columns.iter().flat_map(|column| &column.items).map(crate::renderer::pagination::PageItem::para_index).collect();
        let mut found = Vec::new();
        let mut stack = vec![(&tree.root, None)];
        // 단 마디는 단 기록의 차례대로 놓인다. 나무는 뒤에서부터 꺼내므로 거꾸로 센다.
        let mut left = columns.len();
        while let Some((node, top)) = stack.pop() {
            let top = match &node.node_type {
                RenderNodeType::Column(_) => {
                    left = left.saturating_sub(1);
                    Some((left, node.bbox.y))
                }
                RenderNodeType::Page(_) | RenderNodeType::Body { .. } => top,
                RenderNodeType::TextLine(line) if line.section_index == Some(section) => {
                    let row = line.para_index.map(|para| (para, line.line_index.unwrap_or(0) as usize));
                    // 그림·수식·차트만 든 줄의 글줄 마디는 높이 0 으로 바탕선에 있다. 줄 위끝은 그 안의 마디가 안다(공개 문서 `issue9239` 문단 225: 줄 39,326, 바탕선 49,499). 안이 빈 마디는 앵커
                    // 줄이고 제 위끝에 있다.
                    let y = if node.bbox.height > 0.0 { None } else { node.children.iter().map(|child| child.bbox.y).reduce(f64::min) }.unwrap_or(node.bbox.y);
                    if let (Some(row), Some((column, top))) = (row, top) {
                        found.push((column, row, px_to_hwpunit(y - top, self.dpi)));
                    }
                    continue;
                }
                RenderNodeType::Table(table) if table.section_index == Some(section) => {
                    let host = table.para_index.and_then(|para| Some((para, self.document.sections.get(section)?.paragraphs.get(para)?)));
                    // [hwpx-cowork] 2026-12-26 새 길로 짠 표가 글과 한 문단이면 줄 위끝이 아니라 줄의 기준선에 앉는다. 그 문단의 줄에는 글줄 마디가 다 있다. 옛 길의 섞인 문단은 표에서 읽어야 한다.
                    let on_the_baseline = |para: &Paragraph| mixes_with_tables(para);
                    let host = host.filter(|(_, para)| !on_the_baseline(para));
                    // 표 위끝에서 줄 위끝까지: 바깥 여백, 위 캡션이 있으면 줄 높이에서 표와 아래 여백을 뺀 나머지(공개 문서 `customs-aeo` 문단 75: 캡션 1,381).
                    let row = host.zip(table.control_index).and_then(|((at, para), index)| match para.controls.get(index)? {
                        Control::Table(table) if table.common.treat_as_char => {
                            let row = control_line_seg_index(para, index)?;
                            let captioned = table.caption.as_ref().is_some_and(|caption| caption.direction == crate::model::shape::CaptionDirection::Top);
                            let rest = para.line_segs.get(row)?.line_height - px_to_hwpunit(node.bbox.height, self.dpi) - i32::from(table.outer_margin_bottom);
                            Some(((at, row), if captioned { rest.max(i32::from(table.outer_margin_top)) } else { i32::from(table.outer_margin_top) }))
                        }
                        _ => None,
                    });
                    if let (Some((row, above)), Some((column, top))) = (row, top) {
                        found.push((column, row, px_to_hwpunit(node.bbox.y - top, self.dpi) - above));
                    }
                    continue;
                }
                _ => continue,
            };
            stack.extend(node.children.iter().map(|child| (child, top)));
        }
        found.retain(|(_, (para, _), _)| placed.contains(para));
        Some(found)
    }

    /// [hwpx-cowork] 2026-12-23 방금 잰 표의 높이로 표가 놓인 줄을 맞춘다 — 캡션 든 표(캡션 몫이 표 높이와 갈라져 있다)와 엔진이 지은 줄도. 안 맞추면 화면의
    /// 뒤 글이 자란 표와 겹치거나 줄 간격이 옛 높이의 것으로 남아, 저장본을 다시 연 쪽 수와 다르다(`probe_objects_capside_saved` 11쪽 ↔ 13쪽,
    /// 공개 문서 `issue8733` 5쪽 ↔ 6쪽. 뒤의 값이 한/글과 같다).
    fn sync_record_host_row(&mut self, section_idx: usize, para_idx: usize, control_idx: usize, previous: f64) -> bool {
        let Some(Control::Table(table)) = self.document.sections[section_idx].paragraphs[para_idx].controls.get(control_idx)
        else {
            return false;
        };
        let measured = self.measured_sections.get(section_idx).and_then(|m| m.get_measured_table(para_idx, control_idx));
        let whole = measured.and_then(|table| table.whole.as_ref()).filter(|whole| whole.fits(table));
        let Some(seat) = whole.map(|whole| whole.seat(table)) else {
            return false;
        };
        self.fit_record_host_row(section_idx, para_idx, control_idx, seat, previous)
    }

    /// 새 길 표의 높이와 캡션 몫(`seat`)으로 표가 놓인 줄과 표 높이를 맞춘다. `previous` = 지난 쪽 나눔이 앉힌 크기(표 + 캡션 몫, px).
    fn fit_record_host_row(&mut self, section_idx: usize, para_idx: usize, control_idx: usize, (height, extra): (i32, i32), previous: f64) -> bool {
        // [hwpx-cowork] 2026-12-26 글·다른 개체와 한 문단이면 표 하나의 줄이 아니다 — 문단의 줄을 다시 짓는다.
        if mixes_with_tables(&self.document.sections[section_idx].paragraphs[para_idx]) {
            let seats = self.mixed_host_seats(section_idx, para_idx);
            let paragraphs = &mut self.document.sections[section_idx].paragraphs;
            if let Some(seats) = seats {
                fit_mixed_rows(paragraphs, para_idx, &seats, &self.styles, self.dpi, true);
            }
            if let Some(Control::Table(table)) = paragraphs[para_idx].controls.get_mut(control_idx) {
                table.sync_ctrl_height(height as u32);
            }
            self.host_row_changed(section_idx, para_idx);
            return true;
        }
        let laid = px_to_hwpunit(previous, self.dpi);
        let paragraphs = &mut self.document.sections[section_idx].paragraphs;
        let made = host_row(&self.styles, self.dpi);
        if !fit_host_row(paragraphs, (para_idx, control_idx), height, extra, Some(laid), true, made) {
            return false;
        }
        if let Some(Control::Table(table)) = paragraphs[para_idx].controls.get_mut(control_idx) {
            table.sync_ctrl_height(height as u32);
        }
        self.host_row_changed(section_idx, para_idx);
        true
    }

    /// 문단의 글자처럼 표마다 (부호, 표 틀 높이, 위·아래 캡션 몫) — 지금 글로 잰 것. 새 길로 못 짜는 표가 하나라도 있으면 `None`.
    pub(crate) fn mixed_host_seats(&self, section_idx: usize, para_idx: usize) -> Option<Vec<(usize, i32, i32)>> {
        let tables = self.record_host(section_idx, para_idx)?;
        let host = &self.document.sections[section_idx].paragraphs[para_idx];
        inline_tables(host)
            .map(|(control, table)| {
                let (_, made) = tables.get(0, control)?;
                let (height, extra) = made.whole.seat(table);
                Some((control, height, extra))
            })
            .collect()
    }

    /// 뒤 문단은 다시 재지 않는다 — 옮겨진 자리는 줄 높이도 줄 나눔도 바꾸지 않는다.
    fn host_row_changed(&mut self, section_idx: usize, para_idx: usize) {
        self.recompose_paragraph(section_idx, para_idx);
        self.mark_paragraph_dirty(section_idx, para_idx);
        self.mark_section_dirty(section_idx);
    }
}

/// 표(부호 번호)의 차지 높이가 이 값일 때 표가 앉은 줄의 높이와 줄 간격을 내는 함수. 간격을 모르면 `None`.
///
/// [hwpx-cowork] 2026-12-26 줄 채움과 같은 집계로 낸다. 한/글 2022: 높이는 줄의 항목(표·문단 끝) 가운데 가장 높은 것이고, 비율
/// 간격은 **글자 크기**에서 나온다 — 표는 줄 간격에 영향을 주는 것(affectLSpacing)만 든다. 고정·최소 간격은 줄 높이에서 뺀다. 18pt·160% 문단의 표가 자라 줄이
/// 1,800 에서 6,682 가 되어도 간격은 1,080 그대로다(시험지 `y3_low`). 종전에는 줄 높이가 우연히 글자 크기와 같으면 '줄 높이의 비율'로 보고 4,009 로 다시 셈해, 칸에
/// Enter 만 쳐도 뒤 글이 그만큼 더 내려가고 저장본에도 적혔다. 집계가 못 받는 문단은 전처럼 줄 높이의 비율이다.
pub(crate) fn host_row(styles: &ResolvedStyleSet, dpi: f64) -> impl Fn(&Paragraph, usize, i32) -> (i32, Option<i32>) + '_ {
    move |para, control, band| {
        let row = control_line_seg_index(para, control);
        let made = row.zip(u16::try_from(control).ok()).and_then(|(row, control)| {
            let until = (row + 1 < para.line_segs.len()).then(|| para.line_seg_text_start(row + 1));
            row_metrics(para, styles, dpi, para.line_seg_text_start(row), until, &[(control, 0, band)])
        });
        if let Some(made) = made {
            return (made.line_height, Some(made.line_spacing));
        }
        let style = styles.para_styles.get(usize::from(para.para_shape_id));
        (band, style.map(|style| compute_line_spacing_hwp(style.line_spacing_type, style.line_spacing, band, dpi)))
    }
}

/// 표가 놓인 줄(`row`, 글자 높이 `old_band`. `own_rows` = 다른 줄은 저마다 제 높이를 적은 문단)을 `delta`, 그 줄의 간격을 `gap` 만큼 키우고 뒤 줄과 뒤 문단을 그만큼 내린다.
/// 여기서 옮기는 것은 우리가 센 자리다. 파일에 적을 자리는 저장할 때 정한다(`placed_lines.rs`).
fn resize_row(paragraphs: &mut [Paragraph], para_idx: usize, (row, own_rows): (usize, bool), old_band: i32, delta: i32, gap: i32) {
    let para = &mut paragraphs[para_idx];
    let new_band = old_band.saturating_add(delta);
    for (index, seg) in para.line_segs.iter_mut().enumerate() {
        // 한컴은 문단의 모든 줄 line_height에 가장 높은 줄 높이를 적는다.
        if seg.line_height == old_band && (index == row || !own_rows || seg.text_height != old_band) {
            seg.line_height = new_band;
        }
        if index == row {
            seg.text_height = new_band;
            seg.baseline_distance = ((i64::from(seg.baseline_distance) * i64::from(new_band)
                + i64::from(old_band) / 2)
                / i64::from(old_band)) as i32;
            seg.line_spacing = seg.line_spacing.saturating_add(gap);
        } else if index > row {
            seg.vertical_pos = seg.vertical_pos.saturating_add(delta + gap);
        }
    }
    lower(&mut paragraphs[para_idx + 1..], delta + gap);
}

/// 문단들의 줄을 모두 `delta` 만큼 내린다. 우리가 센 자리는 구역 처음부터 끝까지 이어져 있다.
fn lower(paragraphs: &mut [Paragraph], delta: i32) {
    for line in paragraphs.iter_mut().flat_map(|para| &mut para.line_segs) {
        line.vertical_pos = line.vertical_pos.saturating_add(delta);
    }
}

/// [hwpx-cowork] 2026-12-23 새 표 조판의 높이(`height`, 위·아래 캡션 몫 `extra`)를 표에 적기 전에 표가 놓인 본문 줄을 맞춘다. 한/글은
/// 글자처럼 개체가 든 줄을 열 때 새로 짓지만 우리 본문은 그 줄을 믿으므로, 표만 키워 저장하면 다시 연 화면에서 뒤 글과 겹친다. 줄 높이와 간격은 `made`
/// ([`host_row`])가 낸다 — 간격은 옛 높이로 셈한 값이던 때만 새 높이의 것으로 바꾼다. 바꾸었는지를 돌려준다. 표의 높이를 적은 줄이 아니면(글이 더 크거나 표가 둘) 두고, 엔진이 지은 줄은 저장기가 싣는 때(`built`)만 고친다.
/// 표 하나뿐인 한 줄은 캡션이 자라 옛 높이를 모를 때도 표의 줄이다. 글·빈칸과 섞인 문단은 [`fit_mixed_rows`] 가 문단째 다시 짓는다.
pub(crate) fn fit_host_row(
    paragraphs: &mut [Paragraph],
    (para_idx, control_idx): (usize, usize),
    height: i32,
    extra: i32,
    laid: Option<i32>,
    built: bool,
    made: impl Fn(&Paragraph, usize, i32) -> (i32, Option<i32>),
) -> bool {
    let Some(para) = paragraphs.get(para_idx) else { return false };
    let Some(Control::Table(table)) = para.controls.get(control_idx) else { return false };
    let Some(row) = control_line_seg_index(para, control_idx).filter(|_| table.common.treat_as_char) else { return false };
    let (Some(seg), Ok(old)) = (para.line_segs.get(row), i32::try_from(table.common.height)) else { return false };
    let around = extra + i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom);
    let alone = || {
        para.line_segs.len() == 1
            && para.text.is_empty()
            && para.controls.iter().filter(|c| !crate::renderer::composer::control_is_width_neutral_marker(c)).count() == 1
    };
    let old_band = seg.text_height;
    // 옛 크기와 새 크기의 표가 만드는 줄. 글자 크기가 줄 높이를 정하는 줄(표가 글자보다 낮다)도 옛 크기로 지은 줄이면 이 표의 줄이다.
    let (before, after) = (made(para, control_idx, old + around), made(para, control_idx, height + around));
    let built_by_it = before.0 == old_band;
    let before = if built_by_it { before } else { made(para, control_idx, old_band) };
    let delta = after.0 - old_band;
    // [hwpx-cowork] 2026-12-24 표가 앉은 줄은 지난 쪽 나눔이 앉힌 크기(표 + 캡션 몫)를 지닌다. 지금 값(`old`·`extra`)으로만 견주면, 값이 줄보다 먼저 바뀌는
    // 편집에서 제 줄을 못 알아본다 — 캡션만 줄면 `extra` 가, 행을 넣고 지우면 선언 높이 `old` 가 먼저 바뀐다. 놓치면 늘렸다 줄인 자리에 빈칸이 남고
    // 저장본에도 적힌다(`mel-001`: 캡션 Enter 넷 → 합치기 46 → 168px, 두 행 넣기 → 지우기 457.0 → 503.4px. 옛 길은 처음으로 돌아온다).
    let margins = i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom);
    // 그 줄에 다른 글자처럼 개체가 있으면 쓰지 않는다: 줄 높이가 같아도 그 개체의 것일 수 있어, 이 표만 줄이면 뒤 글이 그 개체에 겹친다(공개 문서 `issue8511`
    // 8/50 — 나란한 12행 표 둘 가운데 왼쪽의 일곱 행을 지우면 오른쪽 표와 375.8px).
    let shares_row = || {
        para.controls.iter().enumerate().any(|(at, other)| {
            at != control_idx
                && crate::renderer::page_placement_list::control_common(other).is_some_and(|common| common.treat_as_char)
                && control_line_seg_index(para, at) == Some(row)
        })
    };
    // [hwpx-cowork] 2026-12-27 처음 줄이는 때도 같다. 파일의 쪽 원점을 읽지 않으므로 줄이 옮겨져도 뒤 쪽이 일찍 끝나지 않는다.
    // 앉힌 크기가 만드는 줄과 견준다 — 표가 문단 끝 글자보다 낮은 줄은 표가 아니라 글자의 높이다(30pt 문단의 2,000 짜리 표: 한/글의 줄 3,000).
    let seated = laid.is_some_and(|laid| (made(para, control_idx, laid + margins).0 - old_band).abs() <= 1) && !shares_row();
    let owned = old_band == old + around || built_by_it || seated || (old_band >= old && delta > 0 && alone());
    let ours = built || !seg.is_built();
    if !(owned && ours && old_band > 0 && delta != 0) {
        return false;
    }
    let gap = before.1.filter(|old| *old == seg.line_spacing).and_then(|old| Some(after.1? - old)).unwrap_or(0);
    resize_row(paragraphs, para_idx, (row, false), old_band, delta, gap);
    true
}

/// [hwpx-cowork] 2026-12-26 글·줄바꿈·필드·다른 글자처럼 개체와 한 문단인 표의 크기(`seats` = 부호마다 표 틀 높이와 캡션 몫)로 문단의 줄을 다시 짓고, 달라진 줄만 고쳐 뒤 줄과 뒤
/// 문단을 옮긴다. 고쳤는지를 돌려준다.
///
/// 한/글은 글자처럼 개체가 처음 나오는 줄부터 문단 끝까지를 새로 짓는다. 그 앞 줄은 파일의 것 그대로다. 줄의 높이·기준선·간격은 그 줄에 든 것
/// 모두에서 나오므로 표가 자란 만큼을 줄에 더하는 셈은 그 표가 줄에서 가장 높을 때만 맞다 — 나란한 표 가운데 낮은 것이 자라면 줄은 그대로다. 줄마다 쪽 원점을 지키는
/// 일은 줄 하나를 키우는 자리([`resize_row`])와 같다.
pub(crate) fn fit_mixed_rows(
    paragraphs: &mut [Paragraph],
    para_idx: usize,
    seats: &[(usize, i32, i32)],
    styles: &ResolvedStyleSet,
    dpi: f64,
    built_too: bool,
) -> bool {
    use crate::model::table::TableSeat;
    let Some(para) = paragraphs.get(para_idx) else { return false };
    let swap = |control: usize, packed: u64| match para.controls.get(control) {
        Some(Control::Table(table)) => table.seat.swap(packed),
        _ => 0,
    };
    let before: Vec<(usize, u64)> = seats.iter().map(|&(control, height, extra)| (control, swap(control, TableSeat::pack(height, extra)))).collect();
    let made = rows_hold_tables(para).then(|| rows_beside_blanks(para, styles, dpi, None)).flatten();
    for (control, packed) in before {
        swap(control, packed);
    }
    let Some(made) = made.filter(|_| built_too || !para.line_segs.iter().any(LineSeg::is_built)) else { return false };
    let same_text = made.len() == para.line_segs.len() && made.iter().zip(&para.line_segs).all(|(a, b)| a.text_start == b.text_start);
    if same_text {
        for (index, row) in made.iter().enumerate() {
            let old = paragraphs[para_idx].line_segs[index].clone();
            if (row.text_height, row.line_spacing, row.baseline_distance) == (old.text_height, old.line_spacing, old.baseline_distance) || old.text_height <= 0 {
                continue;
            }
            let (delta, gap) = (row.text_height - old.text_height, row.line_spacing - old.line_spacing);
            resize_row(paragraphs, para_idx, (index, true), old.text_height, delta, gap);
            let seg = &mut paragraphs[para_idx].line_segs[index];
            (seg.line_height, seg.baseline_distance) = (row.line_height, row.baseline_distance);
        }
        return true;
    }
    // 글 나눔까지 달라졌다. 새 줄은 첫 줄에서 이어 센 자리다.
    let para = &mut paragraphs[para_idx];
    let old_end = paragraph_flow_end(para);
    para.replace_line_segs(made);
    let delta = paragraph_flow_end(para).zip(old_end).map_or(0, |(new, old)| new - old);
    lower(&mut paragraphs[para_idx + 1..], delta);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 표가 줄에 혼자면 지난번 앉힌 크기로도 제 줄을 알아보고, 다른 글자처럼 개체와 한 줄이면 그대로 둔다(떠 있는 개체는 줄을 차지하지 않는다).
    #[test]
    fn a_row_shared_with_another_inline_object_is_not_shrunk_to_one_table() {
        let table = |height: u32, inline: bool| {
            let mut table = crate::model::table::Table::default();
            table.common.treat_as_char = inline;
            table.common.height = height;
            Control::Table(Box::new(table))
        };
        // 앞선 쪽 나눔이 앉힌 크기 9,000 의 줄. 행을 지워 표의 선언 높이가 먼저 4,000 이 됐다.
        let fit = |others: Vec<Control>| {
            let row = |y: i32, h: i32| LineSeg { vertical_pos: y, line_height: h, text_height: h, tag: 393_216, ..Default::default() };
            let controls = [vec![table(4_000, true)], others].concat();
            let host = Paragraph { line_segs: vec![row(0, 9_000)], controls, ..Paragraph::new_empty() };
            let mut paragraphs = vec![host, Paragraph { line_segs: vec![row(9_000, 1_000)], ..Paragraph::new_empty() }];
            let fitted = fit_host_row(&mut paragraphs, (0, 0), 4_000, 0, Some(9_000), true, |_, _, band| (band, None));
            (fitted, paragraphs[0].line_segs[0].text_height, paragraphs[1].line_segs[0].vertical_pos)
        };
        assert_eq!(fit(vec![]), (true, 4_000, 4_000));
        assert_eq!(fit(vec![table(9_000, false)]), (true, 4_000, 4_000));
        assert_eq!(fit(vec![table(9_000, true)]), (false, 9_000, 9_000));
    }
}
