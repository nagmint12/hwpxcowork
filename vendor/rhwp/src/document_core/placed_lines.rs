//! [hwpx-cowork] 2026-12-27 고친 본문 줄의 세로 자리를 저장 사본에 적는다.
//!
//! 한/글도 우리 조판도 파일의 세로 자리를 읽지 않지만, 예전 판의 프로그램과 다른 도구는 읽는다. 고치지 않은 줄은 파일에 있던 값 그대로 두고(`Paragraph::file_vertical_pos` — 편집은 이 값을
//! 건드리지 않는다), 고친 첫 문단이 선 단부터 쪽이 파일과 다시 만나는 자리까지는 화면에 놓인 자리를 적는다. 한/글이 저장하는 값과 같은 것이다: 단 위끝에서 잰 줄 위끝, 쪽을 여는 줄이면
//! 문단 위 간격. 쪽 나눔이 밀려 있으면 화면을 아직 모르므로 앞 줄에 이어 센다.
use crate::document_core::DocumentCore;
use crate::model::document::Document;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::renderer::composer::line_spacing::line_advance;
use crate::renderer::pagination::PageItem;
use std::collections::{BTreeMap, HashSet};

/// 픽셀을 거치며 생기는 어긋남(1px = 75HU 의 자리 몇 개)보다 크고 눈에 보이는 거리(1/4px)보다 작다.
const SNAP_HU: i32 = 15;

/// [hwpx-cowork] 2026-12-27 px 를 HU 로 반올림한다. `renderer::px_to_hwpunit` 은 버림이라 간격 568(7.5733px)이 567 이 될 수 있고, 앞 줄에 이은 자리가 1 작게 적힌다.
fn px_to_hwpunit(px: f64, dpi: f64) -> i32 {
    crate::renderer::typeset::fit_boundary::hu(px, dpi) as i32
}

impl DocumentCore {
    /// 고친 줄이 있어 자리를 새로 적을 구역들.
    pub(crate) fn sections_with_moved_lines(&self) -> Vec<usize> {
        (0..self.document.sections.len()).filter(|&section| self.rewritten_span(section).is_some()).collect()
    }

    /// 저장 사본의 그 구역들에 줄 자리를 적는다.
    pub(crate) fn write_moved_lines(&self, document: &mut Document, sections: &[usize]) {
        for &section in sections {
            let (Some(span), Some(own)) = (self.rewritten_span(section), document.sections.get_mut(section)) else { continue };
            self.join_moved_lines(&mut own.paragraphs, span);
            self.write_placed_lines(section, span, &mut own.paragraphs);
        }
    }

    /// 고친 첫 문단부터, 고친 끝 문단 뒤에서 파일에서도 단을 열던 문단 앞까지의 줄을 앞 줄에 이어 센다. 그린 자리를 아는 줄은 뒤에서 그 자리로 바꿔 적는다.
    fn join_moved_lines(&self, paragraphs: &mut [Paragraph], (first, last): (usize, usize)) {
        let space = |para: &Paragraph| self.styles.para_styles.get(usize::from(para.para_shape_id)).map_or((0.0, 0.0), |style| (style.spacing_before.max(0.0), style.spacing_after.max(0.0)));
        // 앞 문단 끝 줄의 (아래끝, 파일에서의 위끝).
        let mut above = first.checked_sub(1).and_then(|at| {
            let (line, top) = paragraphs[at].line_segs.last().zip(tops(&paragraphs[at]).pop())?;
            Some((top.saturating_add(line_advance(line)), top))
        });
        for at in first..paragraphs.len() {
            let olds = tops_in_file(&paragraphs[at]).map(<[i32]>::to_vec);
            let opens = above.zip(olds.as_ref()).is_some_and(|((_, above), olds)| olds.first().is_some_and(|top| *top < above));
            if opens && at > last {
                return;
            }
            let after = at.checked_sub(1).map_or(0.0, |above| space(&paragraphs[above]).1);
            let gap = px_to_hwpunit(space(&paragraphs[at]).0 + after, self.dpi);
            let para = &mut paragraphs[at];
            // 문단 안에서 쪽을 넘던 자리는 그대로 둔다. 개체의 양옆으로 갈린 조각들은 자리가 같다.
            let kept = |row: usize| olds.as_ref().and_then(|olds| Some((*olds.get(row.checked_sub(1)?)?, *olds.get(row)?)));
            let mut top = match (above, &olds) {
                (Some((end, _)), _) if !opens => end.saturating_add(gap),
                (_, Some(olds)) => olds.first().copied().unwrap_or(0),
                _ => gap,
            };
            for row in 0..para.line_segs.len() {
                match kept(row) {
                    Some((before, own)) if own < before => top = own,
                    Some((before, own)) if own == before => {}
                    _ if row > 0 => top = top.saturating_add(line_advance(&para.line_segs[row - 1])),
                    _ => {}
                }
                para.line_segs[row].vertical_pos = top;
            }
            para.file_vertical_pos = None;
            if let Some(line) = para.line_segs.last() {
                above = Some((top.saturating_add(line_advance(line)), olds.and_then(|olds| olds.last().copied()).unwrap_or(i32::MIN)));
            }
        }
    }

    /// 자리를 화면에서 읽을 단들: (쪽, 그 쪽의 몇째 단 기록). 고친 첫 문단이 선 단부터, 고친 끝 문단을 지나 파일에서도 단을 열던 문단이 단을 열 때까지 — 그 뒤는 파일과 같은 쪽이다.
    /// 쪽 나눔이 밀려 있으면 없다.
    fn columns_placed_anew(&self, section: usize, (first, last): (usize, usize)) -> Vec<(usize, usize)> {
        let pages = self.pagination.get(section).filter(|_| self.records_are_current(section)).map_or(&[][..], |result| &result.pages);
        let columns = pages.iter().enumerate();
        let columns = columns.flat_map(|(at, page)| page.column_contents.iter().enumerate().map(move |(column, own)| ((at, column), own)));
        let paragraphs = &self.document.sections[section].paragraphs;
        let opens_as_before = |at: usize| {
            let top = |at: usize, end: bool| paragraphs.get(at)?.file_vertical_pos.as_ref().and_then(|own| if end { own.last() } else { own.first() }).copied();
            top(at, false).is_some_and(|own| at.checked_sub(1).and_then(|above| top(above, true)).is_some_and(|above| own < above))
        };
        let from = columns.skip_while(|(_, column)| column.items.iter().map(PageItem::para_index).max().is_none_or(|at| at < first));
        let until = |column: &crate::renderer::pagination::ColumnContent| match column.items.first() {
            Some(PageItem::FullParagraph { para_index } | PageItem::PartialParagraph { para_index, start_line: 0, .. } | PageItem::Table { para_index, .. }) => *para_index > last + 1 && opens_as_before(*para_index),
            _ => false,
        };
        from.take_while(|(_, column)| !until(column)).map(|(at, _)| at).collect()
    }

    /// 저장 자리를 버리고 연 구역에서 연 때와 다른 첫 문단과 끝 문단(줄·모양·개체를 고쳤거나, 새로 생겼거나, 앞의 문단이 없어졌다). 그런 구역이 아니거나 고친 것이 없으면 `None`.
    fn rewritten_span(&self, section: usize) -> Option<(usize, usize)> {
        let paragraphs = &self.document.sections.get(section)?.paragraphs;
        paragraphs.iter().flat_map(|para| &para.line_segs).any(LineSeg::is_file_line).then_some(())?;
        let own = |at: &usize| crate::renderer::opened_seat::rewritten(paragraphs, *at);
        Some(((0..paragraphs.len()).find(own)?, (0..paragraphs.len()).rfind(own)?))
    }

    /// 6종 표 옆에서 줄 고리가 새로 지은 줄(`typeset/table/record_place/free.rs`)로 문단마다 줄을 바꾼 것. 그 줄은 조판의 계획에만 있고 문단에는 편집이 단 폭으로 지은 줄이 남아 있어, 자리만 적으면
    /// 줄 수가 달라 뒤 문단이 끝 줄보다 위에 적힌다 — 다시 열면 거기서 단이 바뀐 것으로 읽는다(시험지 `z8_cols` col-lx-mid 의 표 뒤 문단에 글을 침: 문단 43 이 화면 열네 줄 · 저장 열여섯 줄, 문단 44 가
    /// 다음 쪽). 한/글이 저장한 파일에도 조각으로 나뉜 줄이 적혀 있다. 줄마다 그 줄이 놓인 단(`columns` 의 몇째)도 돌려준다 — 새로 놓은 단이 아니면 `None`.
    fn rows_built_beside_tables(&self, section: usize, columns: &[(usize, usize)], paragraphs: &[Paragraph]) -> BTreeMap<usize, Vec<(LineSeg, Option<usize>)>> {
        let mut built = BTreeMap::<usize, Option<Vec<(LineSeg, Option<usize>)>>>::new();
        let wanted: HashSet<usize> = columns.iter().flat_map(|&(page, column)| &self.pagination[section].pages[page].column_contents[column].items).map(PageItem::para_index).collect();
        let all = self.pagination[section].pages.iter().enumerate();
        for (spot, column) in all.flat_map(|(page, all)| all.column_contents.iter().enumerate().map(move |(at, column)| ((page, at), column))) {
            let unit = columns.binary_search(&spot).ok();
            for (at, plan) in column.inline_flow_plans.iter().filter(|(at, _)| wanted.contains(at)) {
                let (Some(rows), Some(para)) = (&plan.text_rows, paragraphs.get(*at)) else { continue };
                let (from, to) = plan.line_range.unwrap_or((0, rows.len()));
                let style = self.styles.para_styles.get(usize::from(para.para_shape_id));
                let top = plan.start + plan.text_spacing_before.unwrap_or_else(|| style.map_or(0.0, |style| style.spacing_before));
                let top = px_to_hwpunit(top, self.dpi);
                // [hwpx-cowork] 2026-12-27 계획의 줄은 상호 참조의 번호까지 든 글의 자리다. 파일에 적는 줄은 파일에 적히는 글만 센다.
                let inserts = crate::renderer::list_layout::body_axis(para).map_or_else(Vec::new, |(_, inserts)| inserts);
                let in_file = |at: u32| if inserts.is_empty() { at } else { crate::renderer::list_layout::to_file(&inserts, at) };
                // 앞 단의 줄에 바로 이어져야 한 문단의 줄이다.
                let own = built.entry(*at).or_insert_with(|| Some(Vec::new()));
                let joined = own.as_mut().filter(|own| own.len() == from && to <= rows.len());
                match joined {
                    Some(own) => own.extend(rows[from..to].iter().map(|row| (LineSeg { vertical_pos: row.vertical_pos + top, text_start: in_file(row.text_start), ..row.clone() }, unit))),
                    None => *own = None,
                }
                // 이 조각이 문단의 끝이 아니면 다음 단의 계획이 잇는다. 끝까지 지었는지는 마지막 조각이 말한다.
                if plan.stopped_at.is_some() && plan.line_range.is_none() {
                    *own = None;
                }
            }
        }
        // 글 높이까지 — 편집이 지은 줄과 시작만 같고 거기 앉은 개체가 다른 줄이 있다(시험지 `z1_after` 문단 50: 100 에서 시작하는 줄이 편집 1,500 · 화면 1,100).
        let key = |line: &LineSeg| (line.text_start, line.column_start, line.segment_width, line.text_height, line.line_spacing);
        let ends = |at: usize| {
            let last = self.pagination[section].pages.iter().rev().flat_map(|page| page.column_contents.iter().rev()).find_map(|column| column.inline_flow_plans.get(&at));
            last.is_some_and(|plan| plan.stopped_at.is_none() && plan.line_range.is_none_or(|(_, to)| Some(to) == plan.text_rows.as_ref().map(Vec::len)))
        };
        let changed = |at: usize, rows: Vec<(LineSeg, Option<usize>)>| {
            let had = &paragraphs.get(at)?.line_segs;
            // 줄 없이 연 문단에는 줄을 만들어 넣지 않는다.
            if rows.is_empty() || had.iter().all(LineSeg::is_built) || !ends(at) {
                return None;
            }
            if rows.len() == had.len() && rows.iter().zip(had).all(|((a, _), b)| key(a) == key(b)) {
                return None;
            }
            let tag = had[0].tag & !LineSeg::TAG_IMPLEMENTATION_PROPERTY;
            Some((at, rows.into_iter().map(|(row, unit)| (match had.iter().find(|line| key(line) == key(&row)) {
                Some(line) => LineSeg { vertical_pos: row.vertical_pos, ..line.clone() },
                None => LineSeg { tag, ..row },
            }, unit)).collect()))
        };
        built.into_iter().filter_map(|(at, rows)| changed(at, rows?)).collect()
    }

    /// 저장 사본의 구역 하나에 적는다. 그리지 않은 줄(숨긴 빈 줄 등)은 앞 줄에 잇는다.
    fn write_placed_lines(&self, section: usize, span: (usize, usize), paragraphs: &mut [Paragraph]) {
        let columns = self.columns_placed_anew(section, span);
        if columns.is_empty() {
            return;
        }
        let content = |(page, column): (usize, usize)| &self.pagination[section].pages[page].column_contents[column];
        let built = self.rows_built_beside_tables(section, &columns, paragraphs);
        // 줄마다 (그린 자리, 몇째 단).
        let mut rows = BTreeMap::<(usize, usize), (i32, usize)>::new();
        // 저장된 자리를 따른 단에도 줄이 있는 문단은 그린 줄만 적는다.
        let mut kept: HashSet<usize> = self.pagination[section].pages.iter().enumerate()
            .flat_map(|(page, all)| all.column_contents.iter().enumerate().map(move |(at, column)| ((page, at), column)))
            .filter(|(at, _)| columns.binary_search(at).is_err())
            .flat_map(|(_, column)| &column.items).map(PageItem::para_index).collect();
        let mut hosts = HashSet::<usize>::new();
        for (page, &spot) in columns.iter().enumerate() {
            let column = content(spot);
            hosts.extend(column.items.iter().map(PageItem::para_index));
            // 한 줄에 표가 둘이면 줄의 위끝은 높은 쪽의 것이다(시험지 `t12_side` 문단 48: 18,062 와 7,200 이 아래끝을 맞춘다).
            let mut own = BTreeMap::<(usize, usize), i32>::new();
            let drawn = self.drawn_rows_by_column(section, spot.0).unwrap_or_default();
            for (_, line, y) in drawn.into_iter().filter(|(column, ..)| *column == spot.1) {
                own.entry(line).and_modify(|top| *top = y.min(*top)).or_insert(y);
            }
            // 떠 있는 개체와 한 문단인 글자처럼 표가 다음 쪽으로 가면 앞 쪽에 빈 앵커 줄이 한 번 더 그려진다. 줄은 표가 앉은 쪽에 있다(한/글 2022: 공개 문서 `manager-relocation-form` 표 0/3/1 에 행 하나 — 0/7,340).
            let seated: HashSet<(usize, usize)> = column.items.iter().filter_map(|item| {
                let (PageItem::Table { para_index, control_index } | PageItem::PartialTable { para_index, control_index, is_continuation: false, .. }) = item else { return None };
                let para = paragraphs.get(*para_index)?;
                let inline = crate::renderer::page_placement_list::control_common(para.controls.get(*control_index)?)?.treat_as_char;
                Some((*para_index, crate::renderer::layout::control_line_seg_index(para, *control_index).filter(|_| inline)?))
            }).collect();
            for ((at, row), y) in own {
                if seated.contains(&(at, row)) {
                    rows.remove(&(at, row));
                }
                rows.entry((at, row)).or_insert((y.max(0), page));
            }
        }
        // 줄째 바꾼 문단의 자리는 그 계획이 안다 — 그린 쪽의 줄 번호와 표의 줄은 문단에 남은 옛 줄로 센 것이다(시험지 `z2_beside` 문단 742: 어울림 옆의 글자처럼 표 셋).
        for (at, own) in built {
            rows.retain(|(para, _), _| *para != at);
            hosts.remove(&at);
            for (row, (line, unit)) in own.iter().enumerate() {
                match unit {
                    Some(unit) => { rows.insert((at, row), (line.vertical_pos.max(0), *unit)); }
                    None => { kept.insert(at); }
                }
            }
            (paragraphs[at].line_segs, paragraphs[at].file_vertical_pos) = (own.into_iter().map(|(line, _)| line).collect(), None);
        }
        // 새로 놓은 자리의 줄은 화면이 표의 높이로 놓았다. 고친 표의 문단은 저장된 자리에 남아 아래에서 안 지날 수 있으므로 여기서 본다.
        for at in hosts {
            if let Some(para) = paragraphs.get_mut(at) {
                (0..para.line_segs.len()).for_each(|row| raise_to_table(para, row));
            }
        }
        // 그린 자리는 픽셀에서 온 값이라 몇 HU 다르다. 앞 줄에 이은 자리나 쪽의 위끝과 그만큼만 다르면 셈한 값을 적는다 — 한/글이 적는 값이고, 문단 위 간격보다 1 모자란 원점(999 ↔ 1,000)은 다시 열 때 다른
        // 자리로 읽힌다(공개 문서 `rowbreak-problem-pages` 표 0/2 에 행 하나: 문단 6 의 표가 4,488 이 아니라 3,490).
        let snap = |y: i32, to: i32| if (y - to).abs() <= SNAP_HU { to } else { y };
        let space = |para: &Paragraph| self.styles.para_styles.get(usize::from(para.para_shape_id)).map_or((0.0, 0.0), |style| (style.spacing_before.max(0.0), style.spacing_after.max(0.0)));
        // 앞 줄의 아래끝(새 자리, 있던 자리)과 그 줄의 쪽.
        let mut last = None::<(i32, i32, Option<usize>)>;
        let Some((&(first, _), _)) = rows.first_key_value() else { return };
        // [hwpx-cowork] 2026-12-27 저장된 자리에 남은 문단도 뒤 줄을 잇는 자다. 잊으면 그 뒤 첫 줄은 그린 자리 그대로 적혀 1 어긋나고, 다시 열면 그 줄부터 427 위에 놓였다(공개 문서 `issue8947` 문단 1: 한/글 6,746 ↔ 6,745).
        let seat_of = |at: usize| columns.iter().rposition(|&spot| content(spot).items.iter().any(|item| item.para_index() == at));
        let stays_at = |para: &Paragraph, at: usize| {
            let (line, top) = para.line_segs.last().zip(tops(para).pop())?;
            let end = top.saturating_add(line_advance(line));
            Some((end, end, Some(seat_of(at)?)))
        };
        if let Some(above) = first.checked_sub(1) {
            last = stays_at(&paragraphs[above], above);
        }
        let end = columns.iter().flat_map(|&spot| &content(spot).items).map(PageItem::para_index).max().unwrap_or(first);
        for at in first..=end.min(paragraphs.len().saturating_sub(1)) {
            let below = at.checked_sub(1).map_or(0.0, |above| space(&paragraphs[above]).1);
            let para = &mut paragraphs[at];
            let before = space(para).0;
            let (origin, gap) = (px_to_hwpunit(before, self.dpi), px_to_hwpunit(before + below, self.dpi));
            let mut moved = false;
            // 쪽 끝에서 감춘 빈 줄은 앞 쪽의 끝, 놓일 자리에 적는다(한/글도 그런다: 공개 문서 `issue10506__teacher-eval-survey-full40` 표 0/4 에 행 하나 — 빈 줄 17·18 이 둘 다 69,273). 그린 자리는 다음 쪽 맨
            // 위라, 그대로 적으면 0 이 둘 이어져 다시 열 때 빈 줄 하나만 든 쪽이 생긴다.
            if let Some((top, ..)) = last.filter(|_| self.pagination[section].hidden_empty_paras.contains(&at)) {
                para.line_segs.iter_mut().for_each(|line| line.vertical_pos = top);
                para.file_vertical_pos = None;
                continue;
            }
            // 개체의 양옆으로 갈린 조각은 한 줄이라 같은 자리다 — 하나만 셈한 값으로 바꾸면 뒤 조각이 되감긴 줄로 읽힌다. (그린 자리와 쪽, 적은 자리)
            let mut piece = None::<((i32, usize), i32)>;
            let olds = tops(para);
            for (row, old) in olds.iter().copied().enumerate() {
                let drawn = rows.get(&(at, row)).copied();
                // [hwpx-cowork] 2026-12-26 글이 앞 조각에서 끝나 그리지 않은 옆 조각도 앞 조각과 한 줄이다 — 앞 줄에 이으면 뒤 문단이 한 줄씩 내려간다(시험지 `s5_near` 문단 385: 폭 20,000 과 4,820).
                let same_line = row > 0 && drawn.is_none() && old == olds[row - 1] && para.line_segs[row].column_start > para.line_segs[row - 1].column_start;
                if same_line {
                    let top = para.line_segs[row - 1].vertical_pos;
                    moved |= top != para.line_segs[row].vertical_pos;
                    para.line_segs[row].vertical_pos = top;
                    continue;
                }
                if let Some((_, top)) = piece.filter(|(before, _)| drawn == Some(*before)) {
                    moved |= top != para.line_segs[row].vertical_pos;
                    para.line_segs[row].vertical_pos = top;
                    continue;
                }
                let top = match (drawn, last) {
                    (Some((y, page)), Some((end, _, Some(above)))) if above == page => Some(snap(y, end.saturating_add(if row > 0 { 0 } else { gap }))),
                    // 제 떠 있는 표 뒤로 쪽을 넘어온 줄은 화면이 앞 간격 없이 쪽 맨 위에 두지만 한/글은 앞 간격에 적는다(500). 0 이면 문단째 그 쪽에서 시작한 것으로 읽힌다.
                    (Some((y, _)), _) if row == 0 && y < origin && crate::renderer::typeset::line_follows_its_own_table(para) => Some(origin),
                    (Some((y, _)), _) => Some(snap(y, if row > 0 { 0 } else { origin })),
                    (None, Some((end, before, _))) if !kept.contains(&at) && (end != before || old >= before) => Some(end.saturating_add(old.saturating_sub(before).max(0))),
                    _ => None,
                };
                let advance = line_advance(&para.line_segs[row]);
                let page = drawn.map(|(_, page)| page).or(last.and_then(|(.., page)| page));
                last = top.map(|top| (top.saturating_add(advance), old.saturating_add(advance), page));
                let top = top.unwrap_or(old);
                piece = drawn.map(|drawn| (drawn, top));
                moved |= top != para.line_segs[row].vertical_pos;
                para.line_segs[row].vertical_pos = top;
            }
            if last.is_none() && kept.contains(&at) {
                last = stays_at(para, at);
            }
            if moved {
                para.file_vertical_pos = None;
            }
        }
    }
}

/// 줄이 거기 글자처럼 놓인 표보다 낮으면 표의 높이로 올린다. 표가 글이나 다른 개체와 한 문단이면 표를 고쳐도 줄이 못 따라온다(`fit_host_row` 는 표의 것인 줄만 옮긴다). 낮은 채로 두면 뒤 문단만 놓인 자리로
/// 적혀, 다시 연 조판이 모자란 높이를 한 번 더 더한다.
fn raise_to_table(para: &mut Paragraph, row: usize) {
    use crate::model::control::Control;
    // 제 떠 있는 개체와 한 문단이면 한/글은 자란 줄을 그 개체 아래로 내린다(표본 `hwpx-01` 0/3/1 에 행 셋: 4,567 → 13,634). 화면은 줄을 두고 표만 키우므로 줄만 올리면 다시 연 화면에서 표와 뒤 글이 겹친다.
    if para.controls.iter().filter_map(crate::renderer::page_placement_list::control_common).any(|common| !common.treat_as_char) {
        return;
    }
    let band = |(index, control): (usize, &Control)| match control {
        Control::Table(table) if table.common.treat_as_char && crate::renderer::layout::control_line_seg_index(para, index) == Some(row) => {
            Some(i32::try_from(table.common.height).unwrap_or(0) + i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom))
        }
        _ => None,
    };
    let Some(band) = para.controls.iter().enumerate().filter_map(band).max() else { return };
    let old = para.line_segs[row].text_height;
    if old <= 0 || band <= old + 10 {
        return;
    }
    // 한/글은 문단의 모든 줄에 가장 높은 줄의 높이를 적는다.
    para.line_segs.iter_mut().filter(|line| line.line_height == old).for_each(|line| line.line_height = band);
    let line = &mut para.line_segs[row];
    line.baseline_distance = (i64::from(line.baseline_distance) * i64::from(band) / i64::from(old)) as i32;
    (line.text_height, line.line_height) = (band, line.line_height.max(band));
}

/// 파일에 적혀 있던 줄 자리. 줄이 달라진 문단이면 없다.
fn tops_in_file(para: &Paragraph) -> Option<&[i32]> {
    para.positions_to_save().map(Vec::as_slice).filter(|source| source.len() == para.line_segs.len())
}

/// 저장 사본에 지금 적혀 있는 줄 자리.
fn tops(para: &Paragraph) -> Vec<i32> {
    tops_in_file(para).map_or_else(|| para.line_segs.iter().map(|line| line.vertical_pos).collect(), <[i32]>::to_vec)
}

#[cfg(test)]
mod tests {
    use crate::document_core::DocumentCore;

    /// 문서를 열어 문단 `at` 끝에 `text` 를 넣고 저장해 다시 읽은 본문 줄의 세로 자리.
    fn saved(path: &str, at: usize, text: &str) -> Vec<Vec<i32>> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(path);
        let mut core = DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap();
        core.paginate_if_needed();
        let end = core.document.sections[0].paragraphs[at].text.chars().count();
        core.insert_text_native(0, at, end, text).unwrap();
        core.paginate_if_needed();
        assert!(core.rewritten_span(0).is_some_and(|span| !core.columns_placed_anew(0, span).is_empty()), "이 시험의 전제: 새로 놓은 단이 있다");
        let core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        core.document.sections[0].paragraphs.iter().map(|p| p.tops_in_file()).collect()
    }

    /// 쪽을 아직 다시 나누지 않은 채 저장해도 고친 문단 뒤는 앞 줄에 이어 적고, 파일에서 쪽을 열던 문단부터는 파일의 값 그대로다.
    #[test]
    fn lines_are_joined_to_the_line_above_while_pagination_waits() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/hwpx/record-floats/a1_split.hwpx");
        let mut core = DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap();
        core.paginate_if_needed();
        // 방금 지은 줄은 HWPX 에 싣지 않는다 — 그런 문단에는 파일의 자리가 없다.
        let tops = |core: &DocumentCore| core.document.sections[0].paragraphs.iter().map(|p| p.file_vertical_pos.clone()).collect::<Vec<_>>();
        let before: Vec<Vec<i32>> = tops(&core).into_iter().map(Option::unwrap).collect();
        core.split_paragraph_native(0, 3, 0, None).unwrap();
        core.dirty_sections[0] = true;
        assert!(!core.records_are_current(0), "이 시험의 전제: 쪽 나눔이 밀려 있다");
        let after = tops(&DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap());
        let opens = (5..before.len()).find(|&at| before[at][0] < *before[at - 1].last().unwrap()).unwrap();
        assert!(opens > 8, "이 시험의 전제 {opens}");
        assert_eq!((&after[3], &after[4]), (&None, &None), "고친 두 문단");
        let written = |at: usize| after[at].clone().unwrap();
        assert!((0..3).all(|at| written(at) == before[at]), "앞은 그대로다");
        for at in 4..opens {
            assert_eq!(written(at + 1), before[at].iter().map(|top| top + 1_980).collect::<Vec<_>>(), "문단 {at}");
        }
        assert!((opens..before.len()).all(|at| written(at + 1) == before[at]), "파일에서 쪽을 열던 문단부터");
    }

    /// 표만 든 줄의 위끝은 그린 글줄 마디(높이 0, 바탕선)가 아니라 줄의 위끝이고, 위 캡션이 달린 표의 줄은 캡션부터다. 캡션의 글줄은 본문 문단 0 의 줄이 아니다. 기대값은 같은 손질을 줄
    /// 없이 한/글 2022 가 새로 지은 것이다(공개 문서 `36388711` 문단 1, `customs-aeo` 문단 75~78).
    #[test]
    fn lines_of_objects_are_saved_at_their_own_tops() {
        let near = |a: &[i32], b: &[i32]| a.len() == b.len() && a.iter().zip(b).all(|(a, b)| (a - b).abs() <= 10);
        let long = "표를 키워 보려고 여러 줄에 걸치게 넣는 시험 글입니다. ".repeat(12).chars().take(160).collect::<String>();
        let dir = std::fs::read_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/hwpx/opengov")).unwrap();
        let name = dir.map(|file| file.unwrap().file_name().into_string().unwrap()).find(|name| name.starts_with("36388711") && name.ends_with(".hwpx")).unwrap();
        let lines = saved(&format!("samples/hwpx/opengov/{name}"), 2, &long);
        assert!(near(&lines[1], &[2_260]), "{:?}", lines[1]);
        let lines = saved("samples/hwpx/record-floats/customs_aeo.hwpx", 71, "가");
        assert_eq!(lines[0], [0], "앞 쪽의 문단 0");
        for (at, top) in [(74, 43_117), (75, 45_293), (76, 67_434), (77, 68_594), (78, 70_770)] {
            assert!(near(&lines[at], &[top]), "문단 {at}: {:?} ↔ 한/글 {top}", lines[at]);
        }
    }

    /// 두 단 문서의 표 1/2 에 행 하나: 표 아래의 줄은 모두 자란 만큼 내려가 적힌다. 낮은 빈 줄만 새 자리로 적으면 뒤의 높은 줄이 되감긴 줄이 되어 다시 열 때 단이 바뀌었다. 기대값은 한/글 2022 에서 같은 문서를 열어 행을
    /// 넣고 저장한 줄이다.
    #[test]
    fn every_line_below_a_grown_table_is_saved_moved() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/hwpx/record-floats/exam_social_insert.hwpx");
        let mut core = DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap();
        core.paginate_if_needed();
        core.insert_table_row_native(1, 2, 0, 0, true).unwrap();
        core.paginate_if_needed();
        let core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        let hangul: [(usize, &[i32]); 9] =
            [(3, &[27_640]), (4, &[28_340]), (5, &[29_040, 31_000]), (6, &[33_280]), (7, &[48_390]), (8, &[61_044]), (11, &[63_144]), (12, &[65_774]), (13, &[82_022])];
        for (at, tops) in hangul {
            let saved: Vec<i32> = core.document.sections[1].paragraphs[at].line_segs.iter().map(|line| line.vertical_pos).collect();
            assert!(saved.len() == tops.len() && saved.iter().zip(tops).all(|(a, b)| (a - b).abs() <= 15), "문단 {at}: {saved:?} ↔ 한/글 {tops:?}");
        }
    }
}
