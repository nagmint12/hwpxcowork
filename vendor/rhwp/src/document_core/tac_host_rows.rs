//! 편집으로 높이가 바뀐 글자처럼 취급 표의 크기와 그 표가 놓인 본문 저장 줄을 맞춘다.
//!
//! 한컴은 칸 높이(cellSz)는 그대로 두고 표 높이(sz)를 행 내용으로 다시 정한다. 표가 놓인
//! 저장 줄도 같은 차이만큼 키우거나 줄이고, 그 뒤 줄과 뒤 문단의 vpos를 같은 차이만큼
//! 옮긴다. 표 앞 줄(구역·단 정의만 든 줄 등)과 문단 사이 간격은 저장값 그대로 둔다.
//! 저장 줄이 옛 높이로 남으면 그 줄을 쓰는 배치가 표를 거절하고, 다시 열면 뒤 문단이
//! 옛 줄 끝으로 올라붙는다. 높이는 쪽 나누기가 잰 값을 쓰고, 줄을 고치면 쪽을 다시 나눈다.
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::document::Document;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::renderer::composer::{compute_line_spacing_hwp, line_spacing, paragraph_flow_end};
use crate::renderer::layout::control_line_seg_index;
use crate::renderer::pagination::{PageContent, PageItem};
use crate::renderer::px_to_hwpunit;
use crate::renderer::render_tree::RenderNodeType;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::STORED_VPOS_REWIND_MIN_FILL;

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
        // 쪽 나눔이 밀린 동안 기록만 다시 짠 문단(`unseated`)도 고친 문단이다.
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
                    // 글이나 다른 개체와 한 문단인 표는 늘 옛 길이라(`lane::Needs::place`) 끈 길과 후보가 같아야 한다. 넣으면 칸 글자를 30pt 로 키울 때 표가
                    // 275px 뛴다(`hwpx-01` 0/3/1).
                    if !edited && !crate::renderer::list_layout::sole_in_empty_paragraph(para, control_idx) {
                        continue;
                    }
                    if let Some(previous) = measured.get_measured_table(para_idx, control_idx) {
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
            changed |= self.sync_tac_host_row(section_idx, para_idx, control_idx, current, previous);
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
        if self.table_route().0 == 0 || candidates.is_empty() || !measures_now {
            return candidates;
        }
        let mut made = Vec::with_capacity(candidates.len());
        for &(section, para, control, previous) in &candidates {
            let tables = self.record_tables(section).filter(|_| self.dirty_sections.get(section) == Some(&true));
            match tables.as_ref().and_then(|tables| tables.get(para, control)) {
                Some(Ok(table)) => made.push(((section, para, control), previous, table.whole.clone())),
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

    /// 표 줄을 맞추며 옮긴 문단이 지금 쪽 나누기에서 한 단짜리 쪽 맨 앞에 놓였는데 저장 줄은
    /// 앞 쪽에 이어 있는 자리: (구역, 문단).
    ///
    /// 새 표 조판을 켠 문서에서는 구역마다 옮긴 첫 문단이다(저장 사본을 만들지만 정한다) — 어느 줄을 고칠지는 [`Self::settle_page_origins`] 가 훑으며 정한다.
    pub(crate) fn shifted_page_starts(&self) -> Vec<(usize, usize)> {
        if self.table_route().0 != 0 {
            let shifted = |section: &crate::model::document::Section| section.paragraphs.iter().position(|p| p.stored_flow_shifted);
            let sections = self.document.sections.iter().enumerate().take(self.pagination.len());
            return sections.filter_map(|(at, section)| Some((at, shifted(section)?))).collect();
        }
        let mut starts = Vec::new();
        for (section_idx, result) in self.pagination.iter().enumerate() {
            let Some(section) = self.document.sections.get(section_idx) else {
                continue;
            };
            for para_idx in result.pages.iter().skip(1).filter_map(page_start_paragraph) {
                if section
                    .paragraphs
                    .get(para_idx)
                    .is_some_and(|para| para.stored_flow_shifted)
                    && continues_previous(&section.paragraphs, para_idx).is_some()
                {
                    starts.push((section_idx, para_idx));
                }
            }
        }
        starts
    }

    /// 저장 사본에서 그 문단부터 쪽 원점 좌표로 적는다. 한컴은 쪽 첫 문단의 첫 줄 vpos를 그
    /// 문단 위 간격으로 적는다. 앞 쪽에 잇는 저장 줄이 남으면 다시 열 때 저장 사다리를 따르는
    /// 조판이 그 문단을 앞 쪽에 둔다. 편집 중인 저장 줄은 이어 둔 채라 다음 편집도 쪽을 새로
    /// 나눈다(쪽 원점을 편집 중에 적으면 표가 더 자랄 때 그 자리가 강제 쪽 나눔으로 남는다).
    pub(crate) fn write_page_starts(&self, document: &mut Document, starts: &[(usize, usize)]) {
        // [hwpx-cowork] 2026-12-24 새 표 조판을 켜면 저장 사본에 남은 표시를 본다. 구역 전체를 다시 잰 편집(칸 글자 크기 등)은 화면의 본문 줄을 안 맞추고
        // 저장할 때 `RecordWrites::apply` 가 사본에서 맞추므로, 화면의 표시만 보면 그 쪽 시작을 안 적는다(공개 문서 `issue8485` 문단 192: 문단 198 의
        // 새 쪽을 여는 여섯째 줄이 53,482 로 남아 다시 열면 한 쪽이 는다).
        if self.table_route().0 != 0 {
            for (section_idx, section) in document.sections.iter_mut().enumerate() {
                if section.paragraphs.iter().any(|para| para.stored_flow_shifted) {
                    self.settle_page_origins(section_idx, &mut section.paragraphs);
                }
            }
            return;
        }
        for &(section_idx, para_idx) in starts {
            let Some(paragraphs) = document
                .sections
                .get_mut(section_idx)
                .map(|section| &mut section.paragraphs)
            else {
                continue;
            };
            let Some((first, previous_end)) = continues_previous(paragraphs, para_idx) else {
                continue;
            };
            let spacing_before = self
                .styles
                .para_styles
                .get(paragraphs[para_idx].para_shape_id as usize)
                .map_or(0, |style| {
                    px_to_hwpunit(style.spacing_before, self.dpi).max(0)
                });
            let delta = spacing_before.saturating_sub(first);
            shift_following(paragraphs, para_idx, Some(previous_end), delta);
        }
    }

    /// [hwpx-cowork] 2026-12-24 표가 자라(또는 줄어) 옮긴 문단들의 저장 줄 원점을 지금 쪽 나눔에 맞춘다: 이제 쪽을 여는 줄은 원점에서 다시 세고, 전에
    /// 쪽을 열던 줄이 쪽 가운데가 됐으면 앞 줄에 잇는다. 옛 원점을 두면 다시 열 때 그 자리에서 쪽이 또 바뀐다(공개 문서 `issue7626` 의 표에 한 행: 화면과
    /// 한/글 2쪽, 다시 연 저장본 3쪽). **줄마다** 본다 — 쪽은 문단의 첫 줄에서만 열리지 않는다(표가 줄마다 하나씩 든 문단의 셋째 줄, 글이 두 쪽에 걸친 문단).
    ///
    /// 옮긴 문단에서 새 쪽 시작을 만나면 고치기 시작하고, 두 쪽 나눔이 다시 만나는 줄에서 그쳐 다음 옮긴 문단을 찾는다. 앞 쪽에서 이어지는 표나 떠 있는
    /// 개체로 시작하는 쪽은 그 아래 첫 글줄의 자리를 **그린 쪽에서** 읽어 거기부터 다시 센다. 글줄이 없거나 단이 여럿이면 원점을 알 수 없어 그치고
    /// 뒤는 있던 값을 둔다.
    ///
    /// 줄이 쪽 본문 아래에서 시작하는데 지금 쪽 나눔이 거기서 쪽을 안 바꿨으면, 화면이 옛 원점을 따라 뒤 글을 앞 글 위에 겹쳐 놓은 것이다(공개 문서
    /// `issue8692` 문단 783: 앞 문단이 40,802 까지 찼는데 화면은 옛 자리 2,460 — `issue8485` 문단 224 도 같다). 거기부터의 쪽 시작은 화면도 옛 원점도
    /// 믿을 수 없다. 옛 원점은 쪽이 실제로 차는 자리일 때만 두고, 그 밖에는 앞 줄에 이어 다시 여는 쪽이 새로 나누게 한다. 그대로 두면 빈자리가
    /// 넉넉한 쪽이 옛 원점에서 끝나 한 쪽이 는다(둘 다 한/글 90·119쪽, 앞의 저장본을 다시 열면 91·120쪽). 밀린 글이 몇 줄만 넘어온 쪽이 옛 원점에서 끝난
    /// 것도 같다(`issue6181` 문단 38, `issue6060` 127, `issue6036` 13 — 한/글은 셋 다 그 쪽에 잇는다). 꺼진 길의 저장 바이트를 바꾸지 않으려고 새 표 조판을 켠 문서에서만 한다.
    fn settle_page_origins(&self, section_idx: usize, paragraphs: &mut [Paragraph]) {
        let Some(result) = self.pagination.get(section_idx) else { return };
        let mut opens = page_openings(&result.pages, paragraphs);
        restore_inner_origins(paragraphs, &opens.unknown);
        // 쪽 나눔이 밀려 있으면 지난 쪽 시작밖에 모른다. 표는 지금 글로 다시 재어 적으므로 둘을 섞으면 뒤쪽이 모두 밀린다(공개 문서 `issue9228` 표 0/91/0 에
        // 치는 도중의 저장본: 한/글 21쪽, 섞으면 22쪽). 화면을 보지 않고 처음 옮긴 문단부터 줄 값으로 센다.
        let current = self.records_are_current(section_idx);
        if !current {
            opens = PageOpenings { unknown: opens.unknown, ..PageOpenings::default() };
        }
        let body = result.pages.iter().map(|page| px_to_hwpunit(page.layout.body_area.height, self.dpi)).max().unwrap_or(i32::MAX);
        // 지금 쪽 나눔을 믿을 수 없는 동안, 줄을 이어 셈한 그 쪽의 위끝.
        let mut loose = None::<i32>;
        // 그 위끝을 이어 셈한 값이 아니라 쪽 시작에서부터 셌는가(중간에 화면을 놓친 자리에서 시작했으면 그 쪽이 어디서 열렸는지 모른다).
        let mut sure = false;
        // 그 쪽의 처음부터 여기까지 줄 값만으로 쪽이 어디서 차는지 셀 수 있는가 — 쪽 아래를 차지하는 것(각주)도, 흐름 밖에 놓인 개체도, 줄을 다음 쪽으로 미루는
        // 문단 모양도 없었다.
        let mut plain = false;
        // 화면 없이 세기를 시작했는가(구역에 한 번 — 옮긴 문단은 이어져 있다).
        let mut counted = false;
        let above = |para: &Paragraph| self.styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0.0, |s| s.spacing_before);
        let below = |para: &Paragraph| self.styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0.0, |s| s.spacing_after);
        // 앞 줄의 아래끝(있던 자리, 새 자리)과 옮길 만큼. 고치는 중이 아니면 옮길 만큼이 없다.
        let (mut ends, mut carry) = (None::<(i32, i32)>, None::<i32>);
        // 그린 쪽에서 읽은 글줄 자리 — (문단, 가로 조각) → 단 위끝에서의 HU.
        let mut drawn = std::collections::HashMap::new();
        for at in 0..paragraphs.len() {
            let mut stops_after = false;
            let known = !opens.unknown.contains(&at);
            if !known {
                (carry, loose) = (None, None);
            }
            let shifted = paragraphs[at].stored_flow_shifted;
            for (page, continued) in opens.objects.get(&at).filter(|_| (carry.is_some() || shifted) && loose.is_none()).into_iter().flatten() {
                match self.first_drawn_row(section_idx, *page).filter(|((para, _), _)| (at..=at + 1).contains(para)) {
                    Some((row, y)) => _ = drawn.insert(row, y),
                    None if *continued => stops_after = true,
                    None => carry = None,
                }
            }
            let gap = px_to_hwpunit(above(&paragraphs[at]) + at.checked_sub(1).map_or(0.0, |before| below(&paragraphs[before])), self.dpi);
            let origin = px_to_hwpunit(above(&paragraphs[at]), self.dpi).max(0);
            let para = &mut paragraphs[at];
            let explicit = para.starts_flow_zone();
            let seats = para.line_segs.len() > 1
                && para.controls.iter().filter_map(crate::renderer::page_placement_list::control_common).any(|common| common.treat_as_char);
            let style = self.styles.para_styles.get(usize::from(para.para_shape_id));
            let simple = style.is_some_and(|s| !(s.widow_orphan || s.keep_with_next || s.keep_lines || s.page_break_before)) && fills_by_its_lines(para);
            plain &= simple;
            // 그 쪽의 위끝은 파일의 원점이다. 줄 자리가 본문을 넘으면 원점 없이 이어진 문서라 쪽의 위끝을 모른다.
            let first = para.line_segs.first().filter(|seg| !built(seg) && seg.vertical_pos <= body);
            if !current && known && shifted && loose.is_none() && !std::mem::replace(&mut counted, true) && first.is_some() {
                (loose, sure, carry) = (Some(0), true, Some(0));
            }
            let (mut row, mut lift) = (None, 0);
            for index in 0..para.line_segs.len() {
                let old = para.line_segs[index].vertical_pos;
                // 한 줄의 가로 조각들은 같은 자리다.
                if row != Some(old) {
                    let opening = opens.lines.contains(&(at, index));
                    let opened = ends.is_none_or(|(end, _)| old < end);
                    let linked = ends.map(|(_, end)| end + if index > 0 { 0 } else { gap } - old);
                    let fills = |top: i32, moved: i32| (old + moved + para.line_segs[index].text_height).saturating_sub(top) > body;
                    // 밀린 문단 가운데의 옛 원점(`restore_inner_origins` 가 0 으로 돌려놓은 것).
                    let inner = shifted && index > 0 && opened && old == 0;
                    let seen = drawn.get(&(at, index)).filter(|_| carry.is_some() || inner);
                    carry = match (carry, opening, opened) {
                        // 화면을 믿을 수 없는 동안: 사람이 나눈 쪽과 쪽이 실제로 차는 옛 원점에서 두 쪽 나눔이 다시 만난다.
                        _ if loose.is_some_and(|top| (explicit && index == 0) || (opened && linked.is_none_or(|moved| fills(top, moved)))) => {
                            loose = None;
                            None
                        }
                        (now, ..) if loose.is_some() => if opened { linked } else { now },
                        // 밀린 글이 몇 줄만 넘어온 쪽을 화면이 옛 원점에서 끝냈다. 한/글은 자리가 남은 쪽에 뒤 글을 잇는다.
                        (Some(_), true, true) if !(explicit && index == 0) && linked.is_some_and(|moved| !fills(0, moved)) => {
                            (loose, sure) = (Some(0), true);
                            linked
                        }
                        _ if seen.is_some() => seen.map(|y| y - old).filter(|moved| !opened || moved.abs() > ROUNDING_HU as i32),
                        (_, true, true) => None,
                        // 화면이 거기서 쪽을 안 바꿨다. 쪽 시작을 모르는 문단(다단, 개체로 여는 쪽)은 그대로 둔다.
                        (None, false, true) if inner && known && !opens.objects.contains_key(&at) => linked,
                        (now, true, false) if now.is_some() || (shifted && !built(&para.line_segs[index])) => {
                            Some(if index > 0 { 0 } else { origin } - old)
                        }
                        (Some(_), false, true) => linked,
                        (now, ..) => now,
                    };
                    let moved = carry.unwrap_or(0);
                    // 단이 여럿이면 줄 자리가 본문보다 커도 옆 단일 수 있다(공개 문서 `issue10288` 문단 22).
                    let lost = known && !opening && (carry.is_some() || (shifted && !built(&para.line_segs[index]))) && old + moved > body;
                    if loose.map_or(lost, |top| fills(top, moved)) {
                        sure &= loose.is_some();
                        // 쪽이 어디서 차는지 알 때는 새 원점을 적는다. 이어 두면 다시 여는 조판이 쪽마다 조금씩 일찍 넘겨 긴 문서의 끝이 밀리고(공개 문서
                        // `hwp3-sample16-hwp5-2022` 표 0/152/0 의 글 넣기: 줄 값으로 센 17쪽의 시작이 한/글과 같은데, 이어 두면 66쪽, 한/글 65쪽),
                        // 글자처럼 개체가 줄마다 하나씩 든 문단은 본문 아래의 줄마다 쪽을 나눈다(`issue6896` 문단 45 의 세 줄: 이어 두면 6쪽, 화면
                        // 5쪽, 한/글 4쪽 — 열 지우기).
                        (loose, carry) = if sure && (seats || plain) {
                            let top = if index > 0 { 0 } else { origin };
                            plain = simple;
                            (Some(0), Some(top - old))
                        } else {
                            (Some(old + moved), Some(moved))
                        };
                    }
                    if (opening || (!current && opened)) && loose.is_none() {
                        plain = simple;
                    }
                    // 다시 여는 조판은 덜 찬 쪽 뒤의 되감김을 0 일 때만 새 쪽으로 읽는다(`STORED_VPOS_REWIND_MIN_FILL`). 커진 표가 거의 빈 쪽에서 다음
                    // 쪽으로 넘어가면 문단 위 간격(500) 대신 0 을 적는다(공개 문서 `issue9833` 5구역 문단 2: 한/글·화면 33쪽, 500 이면 다시 열어 32쪽).
                    let short = ends.is_some_and(|(_, end)| f64::from(end) < f64::from(body) * STORED_VPOS_REWIND_MIN_FILL);
                    lift = if opening && loose.is_none() && index == 0 && carry == Some(origin - old) && short { origin } else { 0 };
                }
                row = Some(old);
                let moved = carry.unwrap_or(0);
                let seg = &mut para.line_segs[index];
                let end = old.saturating_add(line_spacing::line_advance(seg));
                ends = Some((end, end.saturating_add(moved)));
                seg.vertical_pos = old.saturating_add(moved - lift);
                if let Some(source) = para.source_line_seg_vertical_pos.as_mut().and_then(|all| all.get_mut(index)) {
                    *source = source.saturating_add(moved - lift);
                }
            }
            if shifted || carry.is_some() {
                self.join_cell_rows(section_idx, at, &mut paragraphs[at], loose.is_some(), &opens.split);
            }
            if stops_after {
                carry = None;
            }
        }
    }

    /// 옮긴 문단의 표가 지금 쪽에서 안 갈리거나(`split` 에 없음) 갈리는 자리를 알 수 없으면(`unsure`), 칸 줄에 남은 옛 갈림을 앞 줄에 잇는다. 한/글은
    /// 칸 줄의 세로 자리를 **칸 조각마다** 0 부터 적는다. 옛 갈림을 두면 다시 열 때 한 쪽에 다 드는 표를 거기서 또 자른다(공개 문서 `issue8485` 문단 209:
    /// 화면은 다음 쪽에 통째로 7,830, 다시 열면 두 쪽에 7,853 과 2,798. `issue9673` 문단 27 의 HWP 저장본: 두 쪽짜리 표가 세 쪽).
    /// 새 표 조판이 짠 표의 칸 줄은 `record_writes` 가 이미 적었다.
    fn join_cell_rows(&self, section_idx: usize, at: usize, para: &mut Paragraph, unsure: bool, split: &std::collections::HashSet<(usize, usize)>) {
        for (index, control) in para.controls.iter_mut().enumerate() {
            let Control::Table(table) = control else { continue };
            if (!unsure && split.contains(&(at, index))) || self.laid_by_record(section_idx, at, index) {
                continue;
            }
            for cell in &mut table.cells {
                // 앞 줄의 (있던 위끝, 있던 글 아래끝, 새 아래끝)과 옮길 만큼, 앞 문단의 아래 간격. 같은 자리의 줄은 가로 조각일 때만 한 줄이다(한 줄짜리
                // 칸 조각 둘은 둘 다 0 이다).
                let (mut before, mut moved, mut after) = (None::<(i32, i32, i32)>, 0, 0.0);
                for p in &mut cell.paragraphs {
                    let style = self.styles.para_styles.get(usize::from(p.para_shape_id));
                    let gap = px_to_hwpunit(style.map_or(0.0, |s| s.spacing_before) + after, self.dpi);
                    after = style.map_or(0.0, |s| s.spacing_after);
                    let mut ended = false;
                    for (row, seg) in p.line_segs.iter_mut().enumerate() {
                        let old = seg.vertical_pos;
                        let next = std::mem::replace(&mut ended, seg.is_last_segment());
                        if let Some((top, bottom, end)) = before {
                            if old < if row > 0 { top + i32::from(next) } else { bottom } {
                                moved = end + if row > 0 { 0 } else { gap } - old;
                            }
                        }
                        seg.vertical_pos = old.saturating_add(moved);
                        let end = seg.vertical_pos.saturating_add(line_spacing::line_advance(seg));
                        before = Some((old, old.saturating_add(seg.text_height), end));
                        if let Some(source) = p.source_line_seg_vertical_pos.as_mut().and_then(|all| all.get_mut(row)) {
                            *source = source.saturating_add(moved);
                        }
                    }
                }
            }
        }
    }

    /// 구역의 `page` 번째 쪽(한 단)에 그린 첫 본문 줄 — (문단, 가로 조각 번호)와 단 위끝에서의 자리(HU). 글자처럼 표만 든 줄은 글줄 마디가 없어 표에서
    /// 읽는다(공개 문서 `pic-in-head-01` 문단 32: 넘어온 떠 있는 표 아래의 둘째 줄).
    fn first_drawn_row(&self, section: usize, page: usize) -> Option<((usize, usize), i32)> {
        let before: usize = self.pagination.get(..section)?.iter().map(|result| result.pages.len()).sum();
        let current = self.dirty_sections.get(section) == Some(&false) && !self.typeset_tail_pending();
        let tree = self.build_page_tree_cached(u32::try_from(before + page).ok()?).ok().filter(|_| current)?;
        let mut found = None;
        let mut stack = vec![(&tree.root, None)];
        while let Some((node, top)) = stack.pop() {
            let top = match &node.node_type {
                RenderNodeType::Column(_) => Some(node.bbox.y),
                RenderNodeType::Page(_) | RenderNodeType::Body { .. } => top,
                RenderNodeType::TextLine(line) if line.section_index == Some(section) => {
                    let row = line.para_index.zip(line.line_index).map(|(para, row)| (para, row as usize));
                    if let (Some(row), Some(top)) = (row, top) {
                        if found.is_none_or(|(first, _)| row < first) {
                            found = Some((row, px_to_hwpunit(node.bbox.y - top, self.dpi)));
                        }
                    }
                    continue;
                }
                RenderNodeType::Table(table) if table.section_index == Some(section) => {
                    let host = table.para_index.and_then(|para| Some((para, self.document.sections.get(section)?.paragraphs.get(para)?)));
                    let row = host.zip(table.control_index).and_then(|((at, para), index)| match para.controls.get(index)? {
                        Control::Table(table) if table.common.treat_as_char => Some(((at, control_line_seg_index(para, index)?), table.outer_margin_top)),
                        _ => None,
                    });
                    if let (Some((row, margin)), Some(top)) = (row, top) {
                        if found.is_none_or(|(first, _)| row < first) {
                            found = Some((row, px_to_hwpunit(node.bbox.y - top, self.dpi) - i32::from(margin)));
                        }
                    }
                    continue;
                }
                _ => continue,
            };
            stack.extend(node.children.iter().map(|child| (child, top)));
        }
        found
    }

    fn sync_tac_host_row(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        control_idx: usize,
        measured_px: f64,
        previous_px: f64,
    ) -> bool {
        let Some(para) = self
            .document
            .sections
            .get(section_idx)
            .and_then(|section| section.paragraphs.get(para_idx))
        else {
            return false;
        };
        let Some(Control::Table(table)) = para.controls.get(control_idx) else {
            return false;
        };
        if self.laid_by_record(section_idx, para_idx, control_idx) {
            return self.sync_record_host_row(section_idx, para_idx, control_idx, previous_px);
        }
        if !table.common.treat_as_char || table.caption.is_some() || table.common.height == 0 {
            return false;
        }
        // 표 외곽 상자 전체가 그 줄의 글자 높이일 때만 표가 그 저장 줄을 소유한다.
        let Some(row) = control_line_seg_index(para, control_idx) else {
            return false;
        };
        let Some(seg) = para.line_segs.get(row) else {
            return false;
        };
        let declared = i64::from(table.common.height);
        let old_band =
            declared + i64::from(table.outer_margin_top) + i64::from(table.outer_margin_bottom);
        if seg.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || i64::from(seg.text_height) != old_band
        {
            return false;
        }
        let content = i64::from(px_to_hwpunit(measured_px, self.dpi));
        let delta = content - declared;
        if delta.abs() <= ROUNDING_HU || content <= 0 {
            return false;
        }
        let (Ok(content), Ok(delta), Ok(old_band)) = (
            u32::try_from(content),
            i32::try_from(delta),
            i32::try_from(old_band),
        ) else {
            return false;
        };
        let how = if self.table_route().0 != 0 { Shift::Live } else { Shift::Legacy };
        let paragraphs = &mut self.document.sections[section_idx].paragraphs;
        if let Some(Control::Table(table)) = paragraphs[para_idx].controls.get_mut(control_idx) {
            table.sync_ctrl_height(content);
        }
        let shifted = resize_row(paragraphs, para_idx, row, old_band, delta, 0, how);
        self.host_row_changed(section_idx, para_idx, shifted);
        true
    }

    /// [hwpx-cowork] 2026-12-23 새 길로 잰 표는 위에서 건너뛰는 둘도 맞춘다: 캡션 든 표(캡션 몫이 표 높이와 갈라져 있다)와 엔진이 지은 줄. 안 맞추면 화면의
    /// 뒤 글이 자란 표와 겹치거나 줄 간격이 옛 높이의 것으로 남아, 저장본을 다시 연 쪽 수와 다르다(`probe_objects_capside_saved` 11쪽 ↔ 13쪽,
    /// 공개 문서 `issue8733` 5쪽 ↔ 6쪽. 뒤의 값이 한/글과 같다).
    fn sync_record_host_row(&mut self, section_idx: usize, para_idx: usize, control_idx: usize, previous: f64) -> bool {
        let Some(Control::Table(table)) = self.document.sections[section_idx].paragraphs[para_idx].controls.get(control_idx)
        else {
            return false;
        };
        let measured = self.measured_sections.get(section_idx).and_then(|m| m.get_measured_table(para_idx, control_idx));
        let whole = measured.filter(|table| table.is_record()).and_then(|table| table.whole.as_ref()).filter(|whole| whole.fits(table));
        let Some(seat) = whole.map(|whole| whole.seat(table)) else {
            return false;
        };
        self.fit_record_host_row(section_idx, para_idx, control_idx, seat, previous)
    }

    /// 새 길 표의 높이와 캡션 몫(`seat`)으로 표가 놓인 줄과 표 높이를 맞춘다. `previous` = 지난 쪽 나눔이 앉힌 크기(표 + 캡션 몫, px).
    fn fit_record_host_row(&mut self, section_idx: usize, para_idx: usize, control_idx: usize, (height, extra): (i32, i32), previous: f64) -> bool {
        let laid = px_to_hwpunit(previous, self.dpi);
        let paragraphs = &mut self.document.sections[section_idx].paragraphs;
        let spacing = host_spacing(&self.styles, self.dpi);
        let Some(shifted) = fit_host_row(paragraphs, (para_idx, control_idx), height, extra, Some(laid), true, Shift::Live, spacing) else {
            return false;
        };
        if let Some(Control::Table(table)) = paragraphs[para_idx].controls.get_mut(control_idx) {
            table.sync_ctrl_height(height as u32);
        }
        self.host_row_changed(section_idx, para_idx, shifted);
        true
    }

    fn host_row_changed(&mut self, section_idx: usize, para_idx: usize, shifted: Vec<usize>) {
        self.recompose_paragraph(section_idx, para_idx);
        self.mark_paragraph_dirty(section_idx, para_idx);
        for index in shifted {
            self.mark_paragraph_dirty(section_idx, index);
        }
        self.mark_section_dirty(section_idx);
    }
}

/// 문단의 줄 간격을 줄 높이에서 셈하는 함수. 비율 간격은 표가 든 줄에서도 그 줄의 높이로 정해진다.
pub(crate) fn host_spacing(styles: &ResolvedStyleSet, dpi: f64) -> impl Fn(&Paragraph, i32) -> Option<i32> + '_ {
    move |para, height| {
        let style = styles.para_styles.get(usize::from(para.para_shape_id))?;
        Some(compute_line_spacing_hwp(style.line_spacing_type, style.line_spacing, height, dpi))
    }
}

/// [hwpx-cowork] 2026-12-24 자란 표의 뒤 줄을 옮기는 법.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Shift {
    /// 끈 길: 문단째.
    Legacy,
    /// 새 표 조판을 켠 편집 중 문서: 끈 길처럼 문단째. 문단 가운데의 쪽 원점(0)도 함께 밀려야 한다 — 0 그대로 두면 표가 자란 화면이 그 줄에서 쪽을
    /// 일찍 끝내 거의 빈 쪽이 생긴다(공개 문서 `pic-in-head-01` 표 0/30/0: 11쪽에 877px 이 빈다. 한/글·끈 길은 안 빈다).
    Live,
    /// 저장 사본: 처음 만나는 쪽 원점까지만 줄마다. 뒤의 원점은 [`DocumentCore::settle_page_origins`] 가 정한다.
    Saved,
}

/// [hwpx-cowork] 2026-12-24 문단의 저장 줄을 `delta` 만큼 옮겼다고 적는다. 모두 더해 0 이면 파일의 자리로 돌아온 것이라 옮기지 않은 문단이다. 표시를 남겨
/// 두면 [`DocumentCore::settle_page_origins`] 가 파일의 쪽 원점을 우리 화면의 쪽 시작으로 바꿔 적어, 표에 행 둘을 넣었다 지우기만 해도 다시 연 화면이 처음과
/// 달라진다(공개 문서 `issue9673` 0/6/0: 6쪽 표가 37.7px 내려간다. 끈 길은 처음과 같다).
fn note_moved(para: &mut Paragraph, delta: i32) {
    para.stored_flow_moved = para.stored_flow_moved.saturating_add(delta);
    para.stored_flow_shifted = para.stored_flow_moved != 0;
}

/// 표가 놓인 저장 줄(`row`, 글자 높이 `old_band`)을 `delta`, 그 줄의 간격을 `gap` 만큼 키우고 뒤 줄과 뒤 문단을 옮긴다. 옮긴 문단을 돌려준다.
///
/// 새 표 조판을 켠 문서에서는 표의 문단도 옮긴 문단으로 적는다(표째 다음 쪽으로 넘어가면 저장할 때 그 줄이 새 원점이 된다).
fn resize_row(
    paragraphs: &mut [Paragraph],
    para_idx: usize,
    row: usize,
    old_band: i32,
    delta: i32,
    gap: i32,
    how: Shift,
) -> Vec<usize> {
    let para = &mut paragraphs[para_idx];
    let old_end = paragraph_flow_end(para);
    let old_row = (para.line_segs[row].vertical_pos, para.line_segs[row].vertical_pos.saturating_add(line_spacing::line_advance(&para.line_segs[row])));
    let new_band = old_band.saturating_add(delta);
    for (index, seg) in para.line_segs.iter_mut().enumerate() {
        // 한컴은 문단의 모든 줄 line_height에 가장 높은 줄 높이를 적는다.
        if seg.line_height == old_band {
            seg.line_height = new_band;
        }
        if index == row {
            seg.text_height = new_band;
            seg.baseline_distance = ((i64::from(seg.baseline_distance) * i64::from(new_band)
                + i64::from(old_band) / 2)
                / i64::from(old_band)) as i32;
            seg.line_spacing = seg.line_spacing.saturating_add(gap);
        } else if index > row && how != Shift::Saved {
            seg.vertical_pos = seg.vertical_pos.saturating_add(delta + gap);
        }
    }
    if how != Shift::Legacy {
        note_moved(para, delta + gap);
    }
    if how == Shift::Saved {
        return shift_rows(paragraphs, (para_idx, row), old_row, delta + gap);
    }
    shift_source_positions(para, row + 1, delta + gap);
    let shifted = shift_following(paragraphs, para_idx + 1, old_end, delta + gap);
    if how == Shift::Live {
        for &at in &shifted {
            note_moved(&mut paragraphs[at], delta + gap);
        }
    }
    shifted
}

/// [hwpx-cowork] 2026-12-23 새 표 조판의 높이(`height`, 위·아래 캡션 몫 `extra`)를 표에 적기 전에 표가 놓인 본문 줄을 맞춘다. 한/글은
/// 글자처럼 개체가 든 줄을 열 때 새로 짓지만 우리 본문은 그 줄을 믿으므로, 표만 키워 저장하면 다시 연 화면에서 뒤 글과 겹친다. 줄 간격은 옛 높이로 셈한
/// 값이던 때만(`spacing`) 새 높이의 것으로 바꾼다. 바꾸지 않았으면 `None`. 표의 높이를 적은 줄이 아니면(글이 더 크거나 표가 둘) 두고, 엔진이 지은 줄은 저장기가 싣는 때(`built`)만 고친다.
/// 표 하나뿐인 한 줄은 캡션이 자라 옛 높이를 모를 때도 표의 줄이다.
pub(crate) fn fit_host_row(
    paragraphs: &mut [Paragraph],
    (para_idx, control_idx): (usize, usize),
    height: i32,
    extra: i32,
    laid: Option<i32>,
    built: bool,
    how: Shift,
    spacing: impl Fn(&Paragraph, i32) -> Option<i32>,
) -> Option<Vec<usize>> {
    let para = paragraphs.get(para_idx)?;
    let Control::Table(table) = para.controls.get(control_idx)? else { return None };
    let row = control_line_seg_index(para, control_idx).filter(|_| table.common.treat_as_char)?;
    let seg = para.line_segs.get(row)?;
    let around = extra + i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom);
    let old = i32::try_from(table.common.height).ok()?;
    let alone = || {
        para.line_segs.len() == 1
            && para.text.is_empty()
            && para.controls.iter().filter(|c| !crate::renderer::composer::control_is_width_neutral_marker(c)).count() == 1
    };
    let delta = height + around - seg.text_height;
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
    // 새 표 조판이 옮겼던 줄을 도로 옮길 때만 쓴다(`stored_flow_moved` 와 반대쪽). 처음 옮기는 데까지 쓰면 파일의 쪽 원점과 어긋난 줄이 생긴다: 행 둘을 넣기만 해도
    // 화면의 쪽이 3분의 2 비거나(공개 문서 `issue8931` 0/11/0, 한/글은 안 빈다) 저장본이 한 쪽 는다(`issue6896` 0/9/0: 5쪽, 한/글 4쪽).
    let returning = i64::from(para.stored_flow_moved) * i64::from(delta) < 0;
    let seated = returning && laid.is_some_and(|laid| (seg.text_height - laid - margins).abs() <= 1) && !shares_row();
    let owned = seg.text_height == old + around || seated || (seg.text_height >= old && delta > 0 && alone());
    let ours = built || seg.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0;
    let old_band = seg.text_height;
    if !(owned && ours && old_band > 0 && delta != 0) {
        return None;
    }
    let kept = spacing(para, old_band).filter(|old| *old == seg.line_spacing);
    let gap = kept.and_then(|old| Some(spacing(para, old_band + delta)? - old)).unwrap_or(0);
    Some(resize_row(paragraphs, para_idx, row, old_band, delta, gap, how))
}

/// [hwpx-cowork] 2026-12-24 `row` 줄 뒤의 줄과 문단을 `delta` 만큼 옮긴다. 쪽·단 시작으로 되감긴 줄을 만나면 거기서 그친다 — 문단 가운데의 줄도 본다.
/// `last` = `row` 줄의 (위끝, 아래끝), 바꾸기 전 값. 옮긴 뒤 문단을 돌려준다.
fn shift_rows(paragraphs: &mut [Paragraph], (first, row): (usize, usize), last: (i32, i32), delta: i32) -> Vec<usize> {
    let ((mut top, mut end), mut shifted) = (last, Vec::new());
    for (at, para) in paragraphs.iter_mut().enumerate().skip(first) {
        let from = if at == first { row + 1 } else { 0 };
        for index in from..para.line_segs.len() {
            let seg = &mut para.line_segs[index];
            let old = seg.vertical_pos;
            // 문단 안에서는 앞 줄보다 위로 가야 되감긴 것이다(한 줄의 가로 조각들은 같은 자리고, 줄 간격이 음수면 앞 줄과 겹친다).
            if old < if index > 0 { top } else { end } {
                return shifted;
            }
            (top, end) = (old, old.saturating_add(line_spacing::line_advance(seg)));
            seg.vertical_pos = old.saturating_add(delta);
            if let Some(source) = para.source_line_seg_vertical_pos.as_mut().and_then(|all| all.get_mut(index)) {
                *source = source.saturating_add(delta);
            }
            if index == 0 {
                note_moved(para, delta);
                shifted.push(at);
            }
        }
    }
    shifted
}

/// [hwpx-cowork] 2026-12-24 편집 중에 문단째 밀린([`Shift::Live`]) 문단 가운데의 쪽 원점을 저장 사본에서 0 으로 돌려놓는다. 그 뒤의 줄과 문단도 다음 쪽 원점까지
/// 같은 만큼 돌아온다. 이 뒤에 [`DocumentCore::settle_page_origins`] 가 지금 쪽 나눔과 견준다. 쪽 시작을 알 수 없는 문단(`unknown`)이 낀 구간은 견줄 수
/// 없으므로 끈 길처럼 밀린 채 둔다(공개 문서 `issue10288` 의 두 단).
fn restore_inner_origins(paragraphs: &mut [Paragraph], unknown: &std::collections::HashSet<usize>) {
    // 원점마다 — (문단, 줄), 떠 있는 만큼, 다음 원점까지 아는 문단뿐인가.
    let (mut before, mut runs) = (None::<(i32, i32)>, Vec::<((usize, usize), i32, bool)>::new());
    for (at, para) in paragraphs.iter().enumerate() {
        for (index, seg) in para.line_segs.iter().enumerate() {
            let old = seg.vertical_pos;
            if before.is_some_and(|(top, end)| old < if index > 0 { top } else { end }) {
                runs.push(((at, index), if index > 0 && para.stored_flow_shifted { old } else { 0 }, true));
            }
            before = Some((old, old.saturating_add(line_spacing::line_advance(seg))));
            if let Some(run) = runs.last_mut() {
                run.2 &= !unknown.contains(&at);
            }
        }
    }
    let (mut runs, mut lifted) = (runs.into_iter().peekable(), 0);
    for (at, para) in paragraphs.iter_mut().enumerate() {
        for index in 0..para.line_segs.len() {
            if let Some((_, lift, known)) = runs.next_if(|(from, ..)| *from == (at, index)) {
                lifted = if known { lift } else { 0 };
            }
            let seg = &mut para.line_segs[index];
            seg.vertical_pos = seg.vertical_pos.saturating_sub(lifted);
            if let Some(source) = para.source_line_seg_vertical_pos.as_mut().and_then(|all| all.get_mut(index)) {
                *source = source.saturating_sub(lifted);
            }
        }
    }
}

/// 문단이 쪽에서 차지하는 자리가 제 줄뿐인가 — 각주(칸 안의 것도)와 글자처럼 놓이지 않은 개체가 없다.
fn fills_by_its_lines(para: &Paragraph) -> bool {
    para.controls.iter().all(|control| match control {
        Control::Footnote(_) | Control::Endnote(_) => false,
        Control::Table(table) => table.common.treat_as_char && table.cells.iter().flat_map(|cell| &cell.paragraphs).all(fills_by_its_lines),
        _ => crate::renderer::page_placement_list::control_common(control).is_none_or(|common| common.treat_as_char),
    })
}

/// 엔진이 지은 줄인가.
fn built(seg: &LineSeg) -> bool {
    seg.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
}

/// 쪽 나눔에서 읽은 쪽 시작.
#[derive(Default)]
struct PageOpenings {
    /// 쪽을 여는 (문단, 가로 조각 번호).
    lines: std::collections::HashSet<(usize, usize)>,
    /// 글줄이 아닌 것(앞 쪽에서 이어지는 표 — `true`, 떠 있는 개체)으로 시작하는 쪽 — 그 문단 → 쪽 번호들.
    objects: std::collections::HashMap<usize, Vec<(usize, bool)>>,
    /// 쪽을 넘어 갈린 표 — (문단, 부호).
    split: std::collections::HashSet<(usize, usize)>,
    /// 단이 여럿인 쪽의 문단. 어느 줄이 원점인지 알 수 없다.
    unknown: std::collections::HashSet<usize>,
}
fn page_openings(pages: &[PageContent], paragraphs: &[Paragraph]) -> PageOpenings {
    let (mut out, mut last) = (PageOpenings::default(), None);
    let items = pages.iter().flat_map(|page| &page.column_contents).flat_map(|column| &column.items);
    out.split = items
        .filter_map(|item| match item {
            PageItem::PartialTable { para_index, control_index, is_continuation: true, .. } => Some((*para_index, *control_index)),
            _ => None,
        })
        .collect();
    for (number, page) in pages.iter().enumerate() {
        let ended = std::mem::replace(
            &mut last,
            page.column_contents.last().and_then(|column| column.items.last()).map(PageItem::para_index),
        );
        let [column] = page.column_contents.as_slice() else {
            out.unknown.extend(page.column_contents.iter().flat_map(|column| &column.items).map(PageItem::para_index));
            continue;
        };
        let Some(item) = column.items.first() else { continue };
        let at = item.para_index();
        let continues = ended == Some(at);
        let line = match item {
            PageItem::FullParagraph { .. } => Some(0),
            PageItem::PartialParagraph { start_line, .. } => paragraphs
                .get(at)
                .filter(|para| *start_line == 0 || para.physical_rows().count() == para.line_segs.len())
                .map(|_| *start_line),
            // 글자처럼 개체는 놓인 줄이 쪽을 연다(문단의 뒤 줄일 수 있다). 떠 있는 표는 앵커 줄이 앞 쪽에 있을 수 있다.
            PageItem::Table { control_index, .. } | PageItem::Shape { control_index, .. } => paragraphs.get(at).and_then(|para| {
                match para.controls.get(*control_index)? {
                    control if crate::renderer::page_placement_list::control_common(control).is_some_and(|common| common.treat_as_char) => control_line_seg_index(para, *control_index),
                    Control::Table(_) if !continues => Some(0),
                    _ => None,
                }
            }),
            _ => None,
        };
        match line {
            Some(line) => _ = out.lines.insert((at, line)),
            None => out.objects.entry(at).or_default().push((number, continues)),
        }
    }
    out
}

/// `from` 문단부터 같은 저장 흐름의 문단 vpos를 `delta`만큼 옮기고 옮긴 문단을 돌려준다.
/// 쪽·단 시작으로 vpos가 앞 문단 끝보다 작아지는 문단부터는 저장 좌표를 그대로 둔다.
fn shift_following(
    paragraphs: &mut [Paragraph],
    from: usize,
    mut previous_end: Option<i32>,
    delta: i32,
) -> Vec<usize> {
    let mut shifted = Vec::new();
    for (index, next) in paragraphs.iter_mut().enumerate().skip(from) {
        let Some(first) = next.line_segs.first() else {
            continue;
        };
        if previous_end.is_some_and(|end| first.vertical_pos < end) {
            break;
        }
        previous_end = paragraph_flow_end(next);
        next.stored_flow_shifted = true;
        for seg in &mut next.line_segs {
            seg.vertical_pos = seg.vertical_pos.saturating_add(delta);
        }
        shift_source_positions(next, 0, delta);
        shifted.push(index);
    }
    shifted
}

/// 한 단짜리 쪽의 첫 항목이 문단 첫 줄에서 시작하면 그 문단.
fn page_start_paragraph(page: &PageContent) -> Option<usize> {
    let [column] = page.column_contents.as_slice() else {
        return None;
    };
    match column.items.first()? {
        PageItem::FullParagraph { para_index } | PageItem::Table { para_index, .. } => {
            Some(*para_index)
        }
        PageItem::PartialParagraph {
            para_index,
            start_line: 0,
            ..
        } => Some(*para_index),
        _ => None,
    }
}

/// 저장 줄이 앞 문단 흐름에 이어 있으면 (첫 줄 vpos, 앞 문단 끝).
fn continues_previous(paragraphs: &[Paragraph], para_idx: usize) -> Option<(i32, i32)> {
    let first = paragraphs.get(para_idx)?.line_segs.first()?;
    let previous_end = paragraph_flow_end(paragraphs.get(para_idx.checked_sub(1)?)?)?;
    (first.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0 && first.vertical_pos >= previous_end)
        .then_some((first.vertical_pos, previous_end))
}

/// HWPX 저장이 되돌려 쓰는 원본 vpos도 같은 줄만큼 옮긴다.
fn shift_source_positions(para: &mut Paragraph, from: usize, delta: i32) {
    if let Some(positions) = para.source_line_seg_vertical_pos.as_mut() {
        for position in positions.iter_mut().skip(from) {
            *position = position.saturating_add(delta);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 표를 키웠다 도로 줄여 줄이 파일의 자리로 돌아오면 옮긴 표시도 꺼진다(저장이 파일의 쪽 원점을 그대로 둔다). 덜 줄이면 켜진 채다. 끈 길은 그대로 남긴다.
    #[test]
    fn a_paragraph_moved_back_to_its_file_position_is_no_longer_marked_as_moved() {
        let run = |how: Shift, heights: &[i32]| {
            let row = |y: i32, h: i32| LineSeg { vertical_pos: y, line_height: h, text_height: h, tag: 393_216, ..Default::default() };
            let mut table = crate::model::table::Table::default();
            table.common.treat_as_char = true;
            table.common.height = 4_000;
            let host = Paragraph { line_segs: vec![row(0, 4_000)], controls: vec![Control::Table(Box::new(table))], ..Paragraph::new_empty() };
            // 셋째 문단은 다음 쪽 원점이라 옮기지 않는다.
            let text = |y: i32| Paragraph { line_segs: vec![row(y, 1_000)], ..Paragraph::new_empty() };
            let mut paragraphs = vec![host, text(4_000), text(0)];
            let mut laid = 4_000;
            for &height in heights {
                assert!(fit_host_row(&mut paragraphs, (0, 0), height, 0, Some(laid), true, how, |_, _| None).is_some());
                laid = height;
            }
            let marks = paragraphs.iter().map(|p| (p.stored_flow_shifted, p.stored_flow_moved)).collect::<Vec<_>>();
            (marks, paragraphs[1].line_segs[0].vertical_pos)
        };
        assert_eq!(run(Shift::Live, &[9_000]), (vec![(true, 5_000), (true, 5_000), (false, 0)], 9_000));
        assert_eq!(run(Shift::Live, &[9_000, 6_000]), (vec![(true, 2_000), (true, 2_000), (false, 0)], 6_000));
        assert_eq!(run(Shift::Live, &[9_000, 6_000, 4_000]), (vec![(false, 0), (false, 0), (false, 0)], 4_000));
        assert_eq!(run(Shift::Saved, &[9_000, 4_000]), (vec![(false, 0), (false, 0), (false, 0)], 4_000));
        // 끈 길은 표시를 끄지 않는다.
        let row = |y: i32| LineSeg { vertical_pos: y, line_height: 1_000, text_height: 1_000, tag: 393_216, ..Default::default() };
        let mut paragraphs = [0, 1_000].map(|y| Paragraph { line_segs: vec![row(y)], ..Paragraph::new_empty() });
        resize_row(&mut paragraphs, 0, 0, 1_000, 500, 0, Shift::Legacy);
        resize_row(&mut paragraphs, 0, 0, 1_500, -500, 0, Shift::Legacy);
        assert_eq!((paragraphs[1].stored_flow_shifted, paragraphs[1].line_segs[0].vertical_pos), (true, 1_000));
    }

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
        // `moved` = 그 전에 이 표가 자라며 옮긴 만큼.
        let fit = |moved: i32, others: Vec<Control>| {
            let row = |y: i32, h: i32| LineSeg { vertical_pos: y, line_height: h, text_height: h, tag: 393_216, ..Default::default() };
            let controls = [vec![table(4_000, true)], others].concat();
            let host = Paragraph { line_segs: vec![row(0, 9_000)], controls, stored_flow_moved: moved, ..Paragraph::new_empty() };
            let mut paragraphs = vec![host, Paragraph { line_segs: vec![row(9_000, 1_000)], ..Paragraph::new_empty() }];
            let moved = fit_host_row(&mut paragraphs, (0, 0), 4_000, 0, Some(9_000), true, Shift::Live, |_, _| None);
            (moved.is_some(), paragraphs[0].line_segs[0].text_height, paragraphs[1].line_segs[0].vertical_pos)
        };
        assert_eq!(fit(5_000, vec![]), (true, 4_000, 4_000));
        assert_eq!(fit(5_000, vec![table(9_000, false)]), (true, 4_000, 4_000));
        assert_eq!(fit(5_000, vec![table(9_000, true)]), (false, 9_000, 9_000));
        // 옮긴 적이 없거나 더 멀어지는 쪽이면 파일의 줄을 둔다.
        assert_eq!(fit(0, vec![]), (false, 9_000, 9_000));
        assert_eq!(fit(-5_000, vec![]), (false, 9_000, 9_000));
    }

    /// 표가 자라 새 문단이 둘째 쪽을 열면, 그 뒤 줄들의 쪽 원점도 지금 쪽 나눔대로 적힌다(새 길). 꺼진 길은 지금처럼 옛 원점을 둔다.
    #[test]
    fn page_origins_behind_a_moved_page_start_follow_the_pages() {
        // `pages` = 쪽마다 첫 항목(과 끝 항목). 문단마다 줄 하나(높이 1,000), 7 만 두 줄. 전에는 3·6 과 7 의 둘째 줄이 쪽을 열었다. 옛 원점은 쪽이
        // 찬 자리라야 원점이므로 5 와 7 의 첫 줄은 쪽 아래쪽(본문 끝에서 2,500 위)에 있다.
        let low = {
            let mut core = DocumentCore::new_empty();
            core.create_blank_document_native().unwrap();
            px_to_hwpunit(core.pagination[0].pages[0].layout.body_area.height, core.dpi) - 2_500
        };
        let written = |route: u16, pages: &[&[PageItem]]| {
            let mut core = DocumentCore::new_empty();
            core.create_blank_document_native().unwrap();
            let row = |y: i32| LineSeg { vertical_pos: y, line_height: 1_000, text_height: 1_000, tag: 393_216, ..Default::default() };
            let para = |rows: &[i32]| Paragraph { line_segs: rows.iter().map(|y| row(*y)).collect(), ..Paragraph::new_empty() };
            let mut first = core.document.sections[0].paragraphs[0].clone();
            first.line_segs = vec![row(0)];
            let rest: [&[i32]; 7] = [&[60_000], &[64_000], &[0], &[1_000], &[low], &[0], &[low, 0]];
            core.document.sections[0].paragraphs = std::iter::once(first).chain(rest.map(para)).collect();
            let page = core.pagination[0].pages[0].clone();
            core.pagination[0].pages = pages
                .iter()
                .map(|items| {
                    let mut page = page.clone();
                    page.column_contents[0].items = items.to_vec();
                    page
                })
                .collect();
            core.document.sections[0].paragraphs[2].stored_flow_shifted = true;
            core.typeset_resume.table_route.set(Some(crate::renderer::list_layout::RouteMask(route)));
            let mut saved = core.document.clone();
            core.write_page_starts(&mut saved, &[(0, 2)]);
            let rows = saved.sections[0].paragraphs[2..].iter().flat_map(|p| &p.line_segs);
            rows.map(|seg| seg.vertical_pos).collect::<Vec<_>>()
        };
        let full = |para_index| PageItem::FullParagraph { para_index };
        let line = |para_index, start_line| PageItem::PartialParagraph { para_index, start_line, end_line: 2 };
        let old = [0, 0, 1_000, low, 0, low, 0];
        assert_eq!(written(0, &[&[full(0)], &[full(2)], &[full(5)], &[line(7, 1)]]), old);
        assert_eq!(
            written(1, &[&[full(0)], &[full(2)], &[full(5)], &[line(7, 1)]]),
            [0, 1_000, 2_000, 0, 1_000, low + 1_000, 0]
        );
        assert_eq!(written(1, &[&[full(0)], &[full(2)], &[full(5)]]), [0, 1_000, 2_000, 0, 1_000, low + 1_000, low + 2_000]);
        // 두 쪽 나눔이 다시 만나면 뒤는 그대로다.
        assert_eq!(written(1, &[&[full(0)], &[full(2)], &[full(6)]]), [0, 1_000, 2_000, low + 1_000, 0, low, 0]);
        // 개체로 시작하는 쪽에서 그친다. 그 문단은 있던 자리(앞보다 위)에 남아 새 쪽으로 읽힌다.
        let shape = PageItem::Shape { para_index: 5, control_index: 0 };
        assert_eq!(written(1, &[&[full(0)], &[full(2)], &[shape]]), [0, 1_000, 2_000, low, 0, low, 0]);
        // 앞 쪽에서 시작한 표가 이어지는 쪽이면 표의 문단까지는 앞 쪽에 잇는다.
        let table = |start_row| PageItem::PartialTable {
            para_index: 5,
            control_index: 0,
            start_row,
            end_row: start_row + 1,
            is_continuation: start_row > 0,
            start_cut: Vec::new(),
            end_cut: Vec::new(),
            is_block_split: false,
            start_cut_is_block: false,
            row_cursor_is_nested: false,
            end_row_height_override: None,
            start_row_height_override: None,
            straddle_row_relief: Vec::new(),
            straddle_page_bands: Vec::new(),
            fragment_row_heights: None,
            fragment_block_frames: Vec::new(),
            end_row_owns_stored_frame: false,
        };
        assert_eq!(
            written(1, &[&[full(0)], &[full(2), table(0)], &[table(1)]]),
            [0, 1_000, 2_000, low + 1_000, 0, low, 0]
        );
    }

    /// 문단 가운데의 쪽 원점은 편집 중에는 문단과 함께 밀리고(0 으로 두면 자란 표 뒤의 쪽이 거기서 일찍 끝난다 — 공개 문서 `pic-in-head-01`), 저장
    /// 사본에서는 그 줄이 지금도 쪽을 열면 0 으로, 아니면 앞 줄에 이어 적는다.
    #[test]
    fn a_page_origin_inside_a_paragraph_moves_while_editing_and_is_written_as_zero() {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        core.typeset_resume.table_route.set(Some(crate::renderer::list_layout::RouteMask(1)));
        let page = core.pagination[0].pages[0].clone();
        let base = px_to_hwpunit(page.layout.body_area.height, core.dpi) - 6_000;
        let row = |y: i32| LineSeg { vertical_pos: y, line_height: 1_000, text_height: 1_000, tag: 393_216, ..Default::default() };
        let para = |rows: &[i32]| Paragraph { line_segs: rows.iter().map(|y| row(*y)).collect(), ..Paragraph::new_empty() };
        let mut first = core.document.sections[0].paragraphs[0].clone();
        first.line_segs = vec![row(0)];
        let mut paragraphs = vec![first, para(&[base]), para(&[base + 1_000, 0, 1_000]), para(&[2_000]), para(&[0])];
        assert_eq!(resize_row(&mut paragraphs, 1, 0, 1_000, 500, 0, Shift::Live), [2, 3]);
        let rows = |all: &[Paragraph]| all[2..].iter().flat_map(|p| &p.line_segs).map(|seg| seg.vertical_pos).collect::<Vec<_>>();
        assert_eq!(rows(&paragraphs), [base + 1_500, 500, 1_500, 2_500, 0]);
        core.document.sections[0].paragraphs = paragraphs;
        let full = |para_index| PageItem::FullParagraph { para_index };
        let line = PageItem::PartialParagraph { para_index: 2, start_line: 1, end_line: 3 };
        let mut saved = |items: Vec<PageItem>| {
            let made = items.into_iter().map(|item| {
                let mut page = page.clone();
                page.column_contents[0].items = vec![item];
                page
            });
            core.pagination[0].pages = made.collect();
            let mut saved = core.document.clone();
            core.write_page_starts(&mut saved, &core.shifted_page_starts());
            rows(&saved.sections[0].paragraphs)
        };
        assert_eq!(saved(vec![full(0), line.clone(), full(4)]), [base + 1_500, 0, 1_000, 2_000, 0]);
        assert_eq!(saved(vec![full(0), full(4)]), [base + 1_500, base + 2_500, base + 3_500, base + 4_500, 0]);
        // 쪽 나눔이 밀려 있으면 지난 쪽 시작을 믿지 않고 줄 값으로 센다: 옛 원점은 쪽이 차는 자리일 때만 남는다.
        core.dirty_sections[0] = true;
        core.pagination[0].pages.truncate(1);
        let mut kept = core.document.clone();
        core.write_page_starts(&mut kept, &core.shifted_page_starts());
        assert_eq!(rows(&kept.sections[0].paragraphs), [base + 1_500, base + 2_500, base + 3_500, base + 4_500, 0]);
    }

    /// 화면이 옛 원점을 따라 뒤 글을 겹쳐 놓은 자리(줄이 쪽 본문 아래에서 시작하는데 쪽이 안 바뀜)부터는 옛 원점을 앞 줄에 잇고, 쪽이 실제로 차는 옛
    /// 원점에서 그친다(공개 문서 `issue8692`·`issue8485` 의 글 넣기 — 한/글 90·119쪽, 옛 원점을 두면 다시 열어 91·120쪽).
    #[test]
    fn origins_behind_an_overfilled_page_are_joined_until_a_page_really_ends() {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        let page = core.pagination[0].pages[0].clone();
        let body = px_to_hwpunit(page.layout.body_area.height, core.dpi);
        let row = |y: i32| LineSeg { vertical_pos: y, line_height: 1_000, text_height: 1_000, tag: 393_216, ..Default::default() };
        let para = |y: i32| Paragraph { line_segs: vec![row(y)], ..Paragraph::new_empty() };
        let mut first = core.document.sections[0].paragraphs[0].clone();
        first.line_segs = vec![row(0)];
        // 2 가 새 쪽을 열고(밀린 자리 64,000), 4 는 그 쪽의 본문 아래에서 시작한다. 5 와 7 은 옛 원점이다.
        let rest = [60_000, 64_000, 114_000, 64_000 + body + 2_000, 0, body - 2_500, 0, 1_000];
        core.document.sections[0].paragraphs = std::iter::once(first).chain(rest.map(para)).collect();
        core.pagination[0].pages = [0, 2, 5, 7]
            .map(|para_index| {
                let mut page = page.clone();
                page.column_contents[0].items = vec![PageItem::FullParagraph { para_index }];
                page
            })
            .to_vec();
        core.document.sections[0].paragraphs[2].stored_flow_shifted = true;
        core.typeset_resume.table_route.set(Some(crate::renderer::list_layout::RouteMask(1)));
        let mut saved = core.document.clone();
        core.write_page_starts(&mut saved, &core.shifted_page_starts());
        let rows: Vec<_> = saved.sections[0].paragraphs[2..].iter().map(|p| p.line_segs[0].vertical_pos).collect();
        assert_eq!(rows, [0, 50_000, body + 2_000, body + 3_000, 2 * body + 500, 0, 1_000]);

        // 밀린 줄 하나만 넘어온 쪽을 화면이 옛 원점(3)에서 끝냈다: 3 을 그 줄에 잇는다. 4 에서 쪽이 차므로 새 원점을 적고, 5 는 그 쪽에 자리가 있어 잇는다
        // (공개 문서 `hwp3-sample16-hwp5-2022` 표 0/152/0 의 글 넣기 — 한/글 65쪽과 쪽마다의 시작).
        let paragraphs = &mut core.document.sections[0].paragraphs;
        paragraphs.truncate(6);
        paragraphs[2].line_segs = vec![row(64_000), row(65_000)];
        for (at, y) in [(3, 0), (4, body - 1_500), (5, 0)] {
            paragraphs[at].line_segs = vec![row(y)];
        }
        let line = PageItem::PartialParagraph { para_index: 2, start_line: 1, end_line: 2 };
        let full = |para_index| PageItem::FullParagraph { para_index };
        core.pagination[0].pages = [full(0), line, full(3), full(5)]
            .map(|item| {
                let mut page = page.clone();
                page.column_contents[0].items = vec![item];
                page
            })
            .to_vec();
        let mut saved = core.document.clone();
        core.write_page_starts(&mut saved, &core.shifted_page_starts());
        let rows: Vec<_> = saved.sections[0].paragraphs[2..].iter().flat_map(|p| &p.line_segs).map(|seg| seg.vertical_pos).collect();
        assert_eq!(rows, [64_000, 0, 1_000, 0, 1_000]);

        // 그 쪽에 각주가 있으면 쪽이 어디서 차는지 줄 값만으로 셀 수 없다: 앞 줄에 잇기만 한다.
        let note = Control::Footnote(Box::default());
        core.document.sections[0].paragraphs[3].controls = vec![note];
        let mut saved = core.document.clone();
        core.write_page_starts(&mut saved, &core.shifted_page_starts());
        let rows: Vec<_> = saved.sections[0].paragraphs[2..].iter().flat_map(|p| &p.line_segs).map(|seg| seg.vertical_pos).collect();
        assert_eq!(rows, [64_000, 0, 1_000, body - 500, body + 500]);
        core.document.sections[0].paragraphs[3].controls.clear();

        // 4 가 글자처럼 표를 줄마다 하나씩 든 문단이면 쪽이 차는 그 줄에 새 원점을 적고 뒤를 거기서부터 센다(`issue6896` 문단 45).
        let mut made = DocumentCore::new_empty();
        made.create_blank_document_native().unwrap();
        made.create_table_native(0, 0, 0, 1, 1).unwrap();
        let mut table = made.document.sections[0].paragraphs.iter().flat_map(|p| &p.controls).find(|c| matches!(c, Control::Table(_))).cloned().unwrap();
        if let Control::Table(table) = &mut table {
            table.common.treat_as_char = true;
        }
        let four = &mut core.document.sections[0].paragraphs[4];
        four.line_segs = vec![row(body - 1_500), row(body - 500)];
        four.controls = vec![table.clone(), table];
        let mut saved = core.document.clone();
        core.write_page_starts(&mut saved, &core.shifted_page_starts());
        let rows: Vec<_> = saved.sections[0].paragraphs[2..].iter().flat_map(|p| &p.line_segs).map(|seg| seg.vertical_pos).collect();
        assert_eq!(rows, [64_000, 0, 1_000, 0, 1_000, 2_000]);
    }

    /// 옮긴 문단의 표가 한 쪽에 다 들면 칸 줄에 남은 옛 갈림을 앞 줄에 잇는다. 지금도 갈리는 표는 갈리는 자리를 알 때 그대로 둔다.
    #[test]
    fn cell_rows_split_by_an_old_page_are_joined_when_the_table_fits_one() {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        core.create_table_native(0, 0, 0, 1, 1).unwrap();
        let at = core.document.sections[0].paragraphs.iter().position(|p| p.controls.iter().any(|c| matches!(c, Control::Table(_)))).unwrap();
        let mut para = core.document.sections[0].paragraphs[at].clone();
        let index = para.controls.iter().position(|c| matches!(c, Control::Table(_))).unwrap();
        let row = |y: i32| LineSeg { vertical_pos: y, line_height: 1_000, text_height: 1_000, line_spacing: 500, tag: 393_216, ..Default::default() };
        let cell = |rows: &[i32]| Paragraph { line_segs: rows.iter().map(|y| row(*y)).collect(), ..Paragraph::new_empty() };
        if let Control::Table(table) = &mut para.controls[index] {
            table.cells[0].paragraphs = vec![cell(&[0, 1_500]), cell(&[0, 0, 1_500])];
        }
        let rows = |para: &Paragraph| match &para.controls[index] {
            Control::Table(table) => table.cells[0].paragraphs.iter().flat_map(|p| &p.line_segs).map(|seg| seg.vertical_pos).collect::<Vec<_>>(),
            _ => unreachable!(),
        };
        let joined = |unsure: bool, split: &[(usize, usize)]| {
            let mut para = para.clone();
            core.join_cell_rows(0, at, &mut para, unsure, &split.iter().copied().collect());
            rows(&para)
        };
        assert_eq!(joined(false, &[]), [0, 1_500, 3_000, 4_500, 6_000]);
        assert_eq!(joined(true, &[(at, index)]), [0, 1_500, 3_000, 4_500, 6_000]);
        assert_eq!(joined(false, &[(at, index)]), [0, 1_500, 0, 0, 1_500]);
    }
}
