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
use crate::storage::Storage;
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

/// 한 구역의 본문 글자처럼 표마다 새 길의 측정, 또는 옛 길로 가는 까닭. 열쇠 = (문단, 조판 부호).
///
/// 떠 있는 표는 여기 없다 — 쪽에 놓는 코드가 아직 없어 측정만 새 길이면 그릴 기록이 없다. 그 종류의 비트를 켜면 `route_split` 이 오른다.
#[derive(Debug, Default)]
pub(crate) struct RecordTables {
    tables: HashMap<(usize, usize), Result<Arc<Measured>, Reason>>,
}

impl RecordTables {
    /// 구역의 문단 가운데 `range` 의 표만 재고, 번호는 그 첫 문단을 0 으로 센다. `kept(문단)` 이 참이면 그 문단의 표는 지난 측정을 그대로 쓴다(바뀌지 않은 문단은 제 표의 측정이 맞다는 증서다).
    pub(crate) fn measure(
        cx: &ListCx<'_>,
        paragraphs: &[Paragraph],
        range: Range<usize>,
        mask: RouteMask,
        previous: Option<&MeasuredSection>,
        kept: impl Fn(usize) -> bool,
    ) -> Self {
        let known: HashMap<(usize, usize), &MeasuredTable> = previous
            .into_iter()
            .flat_map(|section| &section.tables)
            .filter(|t| range.contains(&t.para_index) && kept(t.para_index))
            .map(|t| ((t.para_index, t.control_index), t))
            .collect();
        let mut scope = RouteScope {
            site: TableSite::Body,
            mask,
            columns: 1,
            line_grid: cx.line_grid,
            sole: paragraphs.len() == 1,
            styles: Some(cx.styles),
        };
        let mut tables = HashMap::new();
        for (para, host) in paragraphs.iter().enumerate().take(range.end) {
            scope.columns = columns_at(host, scope.columns);
            if para < range.start {
                continue;
            }
            for (control, owned) in host.controls.iter().enumerate() {
                let Control::Table(table) = owned else { continue };
                if !table.common.treat_as_char {
                    continue;
                }
                let at = (para, control);
                let made = match known.get(&at).and_then(|t| t.as_record(cx, table)) {
                    Some(known) => known,
                    None => measure(cx, host, control, table, scope).map(Arc::new),
                };
                tables.insert((para - range.start, control), made);
            }
        }
        Self { tables }
    }

    pub(crate) fn get(&self, para: usize, control: usize) -> Option<&Result<Arc<Measured>, Reason>> {
        self.tables.get(&(para, control))
    }

    /// 새 길로 짠 표가 든 문단(차례대로, 겹치지 않게).
    pub(crate) fn hosts(&self) -> Vec<usize> {
        let mut hosts: Vec<usize> =
            self.tables.iter().filter(|(_, made)| made.is_ok()).map(|((para, _), _)| *para).collect();
        hosts.sort_unstable();
        hosts.dedup();
        hosts
    }

    /// 이 구역 문단의 표에 새 길의 크기를 얹는다.
    pub(crate) fn seat<'a>(&self, paragraphs: &'a [Paragraph]) -> SeatScope<'a> {
        SeatScope::new(paragraphs, self.tables.iter().filter_map(|(at, made)| Some((*at, &*made.as_ref().ok()?.whole))))
    }

    /// 첫 문단만 잰 벌(`range` 가 문단 하나)의 크기를 `host` 의 표에 얹은 채 `run` 을 돌린다 — 편집이 본문 줄을 다시 지을 때.
    pub(crate) fn seated_host(&self, host: &mut Paragraph, run: impl FnOnce(&mut Paragraph)) {
        let swap = |host: &Paragraph, control: usize, packed: u64| match host.controls.get(control) {
            Some(Control::Table(table)) => table.seat.swap(packed),
            _ => 0,
        };
        let mut before = Vec::new();
        for ((_, control), made) in self.tables.iter().filter(|((para, _), _)| *para == 0) {
            if let (Some(Control::Table(table)), Ok(made)) = (host.controls.get(*control), made) {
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
            // 낡은 기록의 크기는 얹지 않는다. 구역의 표를 쪽마다 모두 훑는 자리라 여기서는 행·열·칸 수만 견주고, 그릴 표는 그리기가 다시 다 견준다.
            let shape = whole.shape;
            let same = (shape.rows, shape.cols, shape.cells as usize) == (table.row_count, table.col_count, table.cells.len());
            if !table.common.treat_as_char || !same {
                continue;
            }
            let packed = seat_of(table, whole);
            let before = table.seat.swap(packed);
            // 정규화 사본은 정규화할 때 얹은 값을 들고 온다. 그 값으로 줄을 지었으므로 지금 값과 다르면 줄과 표가 따로 논다.
            if before != 0 && before != packed {
                tally("inline_height_split");
            }
            seated.push((&**table, before));
        }
        Self { seated }
    }

    /// 측정에 든 새 길 표의 크기를 얹는다. 스위치가 꺼져 있으면(`on` 이 거짓) 아무것도 보지 않는다.
    pub(crate) fn from_measured(on: bool, paragraphs: &'a [Paragraph], measured: &[MeasuredTable]) -> Self {
        if !on {
            return Self { seated: Vec::new() };
        }
        Self::new(
            paragraphs,
            measured
                .iter()
                .filter(|t| matches!(t.route, TableRoute::Record(_)))
                .filter_map(|t| Some(((t.para_index, t.control_index), &**t.whole.as_ref()?))),
        )
    }
}

impl Drop for SeatScope<'_> {
    fn drop(&mut self) {
        while let Some((table, before)) = self.seated.pop() {
            table.seat.swap(before);
        }
    }
}

impl MeasuredTable {
    /// 새 길로 짠 표의 측정. 옛 칸은 기록에서 채운다 — HU 를 px 로 바꾸는 자리는 여기 하나다.
    pub(crate) fn from_record<S: Storage>(
        made: &Measured,
        table: &Table,
        (para_index, control_index): (usize, usize),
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
            route: made.route,
            whole: Some(made.whole.clone()),
            spec: Some(made.spec.clone()),
        })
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
            route: Default::default(),
            whole: None,
            spec: None,
        })
    }

    /// 새 길로 잰 표인가. 이런 표는 선언 높이나 저장 줄에 맞추는 옛 손질을 받지 않는다 — 하나라도 받으면 표 상자와 뒤 문단이 따로 논다.
    pub(crate) fn is_record(&self) -> bool {
        matches!(self.route, TableRoute::Record(_))
    }

    /// 바뀌지 않은 문단의 측정을 다시 쓴다. 작업자에게서 받은 측정에는 바뀌지 않는 입력이 없으므로 다시 만든다.
    fn as_record(&self, cx: &ListCx<'_>, table: &Table) -> Option<Result<Arc<Measured>, Reason>> {
        let route = self.route;
        if let TableRoute::Legacy(reason) = route {
            // 기본값(`kind_off`)은 '묻지 않았음'일 수 있다 — 다시 묻는다.
            return (reason != Reason(0)).then_some(Err(reason));
        }
        let whole = self.whole.clone().filter(|whole| whole.fits(table))?;
        let spec = match &self.spec {
            Some(spec) => spec.clone(),
            None => Arc::new(table_spec(table, cx.styles).ok()?),
        };
        Some(Ok(Arc::new(Measured { route, spec, whole })))
    }
}
