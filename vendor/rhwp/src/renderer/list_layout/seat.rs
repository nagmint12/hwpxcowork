//! [hwpx-cowork] 2026-12-23 새 길의 측정 — 구역의 표를 원본 칸으로 한 번 재고, 그 크기를 높이를 묻는 모든 자리에 나눠 준다.
//!
//! 글자처럼 표의 높이는 구역 측정·렌더 정규화·줄 짓기·줄에 앉히기가 저마다 다시 재거나 파일의 선언 높이를 읽어 왔다. 새 길에서는 여기서 잰 값
//! 하나만 쓴다: 구역 측정은 [`RecordTables`] 에서 꺼내고, 나머지는 표에 얹은 값(`Table::seat_height`)을 읽는다. 표에 얹는 일은
//! [`SeatScope`] 가 사는 동안(정규화·쪽 나눔·그리기)뿐이라 문서의 값은 바뀌지 않는다.
use super::*;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::table::{Table, TableSeat};
use crate::renderer::height_measurer::{compute_row_blocks_with_storage, MeasuredSection, MeasuredTable};
use crate::renderer::hwpunit_to_px;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::storage::Storage;
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

/// 한 구역의 본문 표마다의 측정과 놓이는 꼴. 열쇠 = (문단, 조판 부호).
#[derive(Debug, Default)]
pub(crate) struct RecordTables {
    tables: HashMap<(usize, usize), (Seating, Arc<Measured>)>,
}

/// 두 표의 칸 글이 같은 줄로 적혀 있는가. 그림·도형이 든 칸은 속까지 보지 않고 다르다고 답한다(그때는 베낀다).
fn same_cells(a: &Table, b: &Table) -> bool {
    let caption = |table: &Table| table.caption.as_ref().map_or(0, |caption| caption.paragraphs.len());
    let same = |a: &[Paragraph], b: &[Paragraph]| a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same_rows(a, b));
    a.cells.len() == b.cells.len()
        && a.cells.iter().zip(&b.cells).all(|(a, b)| same(&a.paragraphs, &b.paragraphs))
        && caption(a) == caption(b)
        && a.caption.iter().zip(&b.caption).all(|(a, b)| same(&a.paragraphs, &b.paragraphs))
}
fn same_rows(a: &Paragraph, b: &Paragraph) -> bool {
    a.text == b.text
        && a.line_segs == b.line_segs
        && a.controls.len() == b.controls.len()
        && a.controls.iter().zip(&b.controls).all(|(a, b)| match (a, b) {
            (Control::Table(a), Control::Table(b)) => (a.common.width, a.common.height) == (b.common.width, b.common.height) && same_cells(a, b),
            (a, _) => crate::renderer::page_placement_list::control_common(a).is_none(),
        })
}

impl RecordTables {
    /// 구역의 문단 가운데 `range` 의 표만 재고, 번호는 그 첫 문단을 0 으로 센다. `kept(문단)` 이 참이면 그 문단의 표는 지난 측정을 그대로 쓴다(바뀌지 않은 문단은 제 표의 측정이 맞다는 증서다).
    pub(crate) fn measure(
        cx: &ListCx<'_>,
        paragraphs: &[Paragraph],
        range: Range<usize>,
        previous: Option<&MeasuredSection>,
        kept: impl Fn(usize) -> bool,
    ) -> Self {
        let known: HashMap<(usize, usize), &MeasuredTable> = previous
            .into_iter()
            .flat_map(|section| &section.tables)
            .filter(|t| range.contains(&t.para_index) && kept(t.para_index))
            .map(|t| ((t.para_index, t.control_index), t))
            .collect();
        let (mut tables, mut columns) = (HashMap::new(), 1);
        for (para, host) in paragraphs.iter().enumerate().take(range.end) {
            columns = columns_at(host, columns);
            if para < range.start {
                continue;
            }
            for (control, owned) in host.controls.iter().enumerate() {
                let Control::Table(table) = owned else { continue };
                let made = known.get(&(para, control)).and_then(|t| t.as_record(cx, table)).unwrap_or_else(|| Arc::new(measure(cx, table)));
                tables.insert((para - range.start, control), (Seating::of(table, columns), made));
            }
        }
        Self { tables }
    }

    pub(crate) fn get(&self, para: usize, control: usize) -> Option<&(Seating, Arc<Measured>)> {
        self.tables.get(&(para, control))
    }

    /// [hwpx-cowork] 2026-12-25 쪽 나눔이 읽는 사본(`copy`)에서 새 길로 놓을 떠 있는 표의 칸을 원본(`source`)으로 되돌린다.
    ///
    /// 렌더 사본은 옛 길을 위해 칸 글의 줄을 다시 지어 둔다. 새 길의 측정은 원본 칸을 읽는데 쪽 조각을 사본으로 짜면 같은 한도에서 다른 높이가
    /// 나온다 — 안쪽 표의 줄이 다시 지어진 공개 문서 `issue1891` 문단 212: 한/글 첫 조각 55,942 ↔ 56,612, 표 전체 77,514 ↔ 75,758.
    pub(crate) fn restore_float_cells(&self, source: &[Paragraph], copy: &mut [Paragraph]) {
        for ((para, control), _) in self.tables.iter().filter(|(_, (seating, _))| *seating != Seating::Inline) {
            let own = source.get(*para).and_then(|p| p.controls.get(*control));
            let mirrored = copy.get_mut(*para).and_then(|p| p.controls.get_mut(*control));
            let (Some(Control::Table(own)), Some(Control::Table(mirrored))) = (own, mirrored) else { continue };
            if !same_cells(own, mirrored) {
                mirrored.cells = own.cells.clone();
                mirrored.caption = own.caption.clone();
            }
        }
    }

    /// 새 길로 짠 표가 든 문단(차례대로, 겹치지 않게).
    pub(crate) fn hosts(&self) -> Vec<usize> {
        let mut hosts: Vec<usize> = self.tables.iter().filter(|(_, (seating, _))| *seating == Seating::Inline).map(|((para, _), _)| *para).collect();
        hosts.sort_unstable();
        hosts.dedup();
        hosts
    }

    /// 이 구역 문단의 표에 새 길의 크기를 얹는다.
    pub(crate) fn seat<'a>(&self, paragraphs: &'a [Paragraph]) -> SeatScope<'a> {
        SeatScope::new(paragraphs, self.tables.iter().map(|(at, (_, made))| (*at, &*made.whole)))
    }

    /// 첫 문단만 잰 벌(`range` 가 문단 하나)의 크기를 `host` 의 표에 얹은 채 `run` 을 돌린다 — 편집이 본문 줄을 다시 지을 때.
    pub(crate) fn seated_host(&self, host: &mut Paragraph, run: impl FnOnce(&mut Paragraph)) {
        let swap = |host: &Paragraph, control: usize, packed: u64| match host.controls.get(control) {
            Some(Control::Table(table)) => table.seat.swap(packed),
            _ => 0,
        };
        let mut before = Vec::new();
        for ((_, control), (_, made)) in self.tables.iter().filter(|((para, _), _)| *para == 0) {
            if let Some(Control::Table(table)) = host.controls.get(*control) {
                before.push((*control, swap(host, *control, seat_of(table, &made.whole))));
            }
        }
        run(host);
        for (control, packed) in before {
            swap(host, control, packed);
        }
    }
}

/// 통째 표를 줄에 앉힐 크기: 표 틀의 높이와, 위·아래 캡션이 간격까지 합쳐 더 차지하는 높이. 바깥 여백은 줄이 따로 더한다.
fn seat_of(table: &Table, whole: &WholeTable) -> u64 {
    let margin = Hu::from(table.outer_margin_top).max(0) + Hu::from(table.outer_margin_bottom).max(0);
    let body = whole.table.record.piece.h;
    TableSeat::pack(body, whole.size.1 - margin - body)
}

impl WholeTable {
    /// [hwpx-cowork] 2026-12-24 이 기록이 **지금** 표의 것인가 — 낡은 기록을 막는 자리는 이 함수 하나다. 쪽 나눔을 미룬 동안 표를 고치면 기록이 앞 표의
    /// 것으로 남을 수 있다. 행을 지운 표를 앞 칸 수의 기록으로 그리다 엔진이 멈췄다(공개 문서 `issue9673`·`issue5699`, 용지를 바꾼 직후 행 지우기).
    /// 다르면 기록을 읽지 않고 옛 길로 가거나 다시 짠다.
    pub(crate) fn fits(&self, table: &Table) -> bool {
        self.shape == TableShape::of(table)
    }
    /// 본문 줄에서 차지할 (표 틀 높이, 위·아래 캡션과 간격이 더 차지하는 높이).
    pub(crate) fn seat(&self, table: &Table) -> (Hu, Hu) {
        TableSeat::unpack(seat_of(table, self)).unwrap_or_default()
    }
}

impl TableShape {
    pub(crate) fn of(table: &Table) -> Self {
        // FNV-1a 를 값 단위로. 칸 수에 비례하고 글은 길이만 본다.
        fn mix(hash: &mut u64, value: u64) {
            *hash = (*hash ^ value).wrapping_mul(0x0000_0100_0000_01b3);
        }
        fn list(hash: &mut u64, paragraphs: &[Paragraph]) {
            mix(hash, paragraphs.len() as u64);
            for p in paragraphs {
                mix(hash, p.text.len() as u64);
                mix(hash, p.controls.len() as u64);
                for control in &p.controls {
                    if let Control::Table(inner) = control {
                        let inner = TableShape::of(inner);
                        mix(hash, u64::from(inner.rows) << 16 | u64::from(inner.cols));
                        mix(hash, inner.inside);
                    }
                }
            }
        }
        let mut inside = 0xcbf2_9ce4_8422_2325;
        for cell in &table.cells {
            let at = [cell.row, cell.col, cell.row_span, cell.col_span];
            mix(&mut inside, at.iter().fold(0, |all, part| all << 16 | u64::from(*part)));
            list(&mut inside, &cell.paragraphs);
        }
        if let Some(caption) = &table.caption {
            list(&mut inside, &caption.paragraphs);
        }
        Self { rows: table.row_count, cols: table.col_count, cells: table.cells.len() as u32, inside }
    }
}

/// 표에 새 길의 크기를 얹어 둔 동안의 표지. 사라질 때 앞의 값으로 되돌린다(안쪽 범위가 먼저 사라진다).
pub(crate) struct SeatScope<'a> {
    seated: Vec<(&'a Table, u64)>,
}

impl<'a> SeatScope<'a> {
    fn new<'w>(
        paragraphs: &'a [Paragraph],
        tables: impl Iterator<Item = ((usize, usize), &'w WholeTable)>,
    ) -> Self {
        let mut seated = Vec::new();
        for ((para, control), whole) in tables {
            let Some(Control::Table(table)) = paragraphs.get(para).and_then(|p| p.controls.get(control)) else {
                continue;
            };
            // 낡은 기록의 크기는 얹지 않고 표에 적힌 높이를 얹는다 — 얹힌 크기가 없으면 줄이 그 표를 모르고 지나가 화면에서 빠진다(크기는 그리기가 지금 표로 다시 짠다).
            // 구역의 표를 쪽마다 모두 훑는 자리라 여기서는 행·열·칸 수만 견주고, 그릴 표는 그리기가 다시 다 견준다.
            let shape = whole.shape;
            let same = (shape.rows, shape.cols, shape.cells as usize) == (table.row_count, table.col_count, table.cells.len());
            if !table.common.treat_as_char {
                continue;
            }
            let packed = if same { seat_of(table, whole) } else { TableSeat::pack((table.common.height as i32).max(1), 0) };
            let before = table.seat.swap(packed);
            // 정규화 사본은 정규화할 때 얹은 값을 들고 온다. 그 값으로 줄을 지었으므로 지금 값과 다르면 줄과 표가 따로 논다.
            if before != 0 && before != packed {
                tally("inline_height_split");
            }
            seated.push((&**table, before));
        }
        Self { seated }
    }

    /// 측정에 든 표의 크기를 얹는다.
    pub(crate) fn from_measured(paragraphs: &'a [Paragraph], measured: &[MeasuredTable]) -> Self {
        Self::new(paragraphs, measured.iter().filter_map(|t| Some(((t.para_index, t.control_index), &**t.whole.as_ref()?))))
    }
}

impl Drop for SeatScope<'_> {
    fn drop(&mut self) {
        while let Some((table, before)) = self.seated.pop() {
            table.seat.swap(before);
        }
    }
}

impl MeasuredSection {
    /// 본문 표마다의 측정. 문단 번호는 `paragraphs` 의 첫 문단이 0 이고 `records` 도 같은 번호다. 정규화 사본에만 있는 표처럼 기록이 없는 표는 그 표만 짠다.
    pub(crate) fn of<S: Storage>(paragraphs: &[Paragraph], records: Option<&RecordTables>, styles: &ResolvedStyleSet, dpi: f64, storage: &S) -> Result<Self, S::Error> {
        let mut tables = Vec::new();
        for (para, host) in paragraphs.iter().enumerate() {
            for (control, object) in host.controls.iter().enumerate() {
                let Control::Table(table) = object else { continue };
                let own = match records.and_then(|records| records.get(para, control)) {
                    Some((seating, made)) => MeasuredTable::from_record(made, table, (para, control, *seating), dpi, storage)?,
                    None => MeasuredTable { para_index: para, control_index: control, ..MeasuredTable::alone(table, styles, dpi, storage)? },
                };
                storage.push(&mut tables, own)?;
            }
        }
        Ok(Self { paragraphs: paragraphs.len(), tables })
    }
}

impl MeasuredTable {
    /// 새 길로 짠 표의 측정. 옛 칸은 기록에서 채운다 — HU 를 px 로 바꾸는 자리는 여기 하나다.
    pub(crate) fn from_record<S: Storage>(
        made: &Measured,
        table: &Table,
        (para_index, control_index, seating): (usize, usize, Seating),
        dpi: f64,
        storage: &S,
    ) -> Result<Self, S::Error> {
        let px = |hu: Hu| hwpunit_to_px(hu, dpi);
        let piece = &made.whole.table.record.piece;
        let heights = row_heights(piece, made.spec.spacing);
        let mut cumulative_heights = storage.vec(heights.len() + 1)?;
        storage.push(&mut cumulative_heights, 0.0)?;
        for (row, height) in piece.rows.iter().zip(&heights) {
            storage.push(&mut cumulative_heights, px(row.y + height))?;
        }
        let row_heights = storage.collect(heights.iter().map(|height| px(*height)))?;
        let (row_block_start, row_block_end) = compute_row_blocks_with_storage(table, heights.len(), storage)?;
        let (body, extra) = TableSeat::unpack(seat_of(table, &made.whole)).unwrap_or_default();
        Ok(Self {
            para_index,
            control_index,
            unwrapped_table_depth: 0,
            // 위·아래 캡션과 간격까지. 옆 캡션은 높이에 들지 않는다.
            total_height: px(body + extra),
            row_heights,
            row_frame_heights: None,
            baseline_row_heights: None,
            fragment_block_frames: Vec::new(),
            // 옛 측정과 같은 뜻: 위·아래 캡션의 글 높이만이고 간격은 `total_height` 에만 든다.
            caption_height: made.whole.table.caption.filter(|_| extra > 0).map_or(0.0, |caption| px(caption[3])),
            cell_spacing: px(made.spec.spacing),
            cumulative_heights,
            repeat_header: table.repeat_header,
            has_header_cells: table.cells.iter().any(|c| c.row == 0 && c.is_header),
            cells: Vec::new(),
            page_break: table.layout_page_break(),
            row_block_start,
            row_block_end,
            seating,
            whole: Some(made.whole.clone()),
            spec: Some(made.spec.clone()),
        })
    }

    /// 어디에 놓이는지 모르는 부름(본문 밖 문단의 줄 짓기, 가져온 HTML 표)이 묻는 표 하나의 측정.
    pub(crate) fn alone<S: Storage>(table: &Table, styles: &ResolvedStyleSet, dpi: f64, storage: &S) -> Result<Self, S::Error> {
        let styles = styles.for_lists();
        Self::from_record(&measure(&ListSetup::PLAIN.cx(&styles, dpi), table), table, (0, 0, Seating::of(table, 1)), dpi, storage)
    }

    /// 줄 짓기가 글자처럼 표의 크기를 물을 때, 이미 얹힌 새 길의 크기로 답한다(`Table::seat`).
    pub(crate) fn seated(table: &Table, dpi: f64) -> Option<Self> {
        let (body, extra) = table.seat.get()?;
        let gap = table.caption.as_ref().map_or(0, |c| Hu::from(c.spacing));
        Some(Self {
            para_index: 0,
            control_index: 0,
            unwrapped_table_depth: 0,
            total_height: hwpunit_to_px(body + extra, dpi),
            row_heights: Vec::new(),
            row_frame_heights: None,
            baseline_row_heights: None,
            fragment_block_frames: Vec::new(),
            caption_height: hwpunit_to_px((extra - gap).max(0), dpi),
            cell_spacing: 0.0,
            cumulative_heights: vec![0.0],
            repeat_header: false,
            has_header_cells: false,
            cells: Vec::new(),
            page_break: Default::default(),
            row_block_start: Vec::new(),
            row_block_end: Vec::new(),
            seating: Seating::Inline,
            whole: None,
            spec: None,
        })
    }

    /// 바뀌지 않은 문단의 측정을 다시 쓴다. 작업자에게서 받은 측정에는 바뀌지 않는 입력이 없으므로 다시 만든다.
    fn as_record(&self, cx: &ListCx<'_>, table: &Table) -> Option<Arc<Measured>> {
        let whole = self.whole.clone().filter(|whole| whole.fits(table))?;
        let spec = match &self.spec {
            Some(spec) => spec.clone(),
            None => Arc::new(table_spec(table, cx.styles).ok()?),
        };
        Some(Arc::new(Measured { spec, whole }))
    }
}
