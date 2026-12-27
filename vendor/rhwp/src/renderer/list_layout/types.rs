//! [hwpx-cowork] 2026-12-23 목록·표 조각의 공용 꼴. 이 파일은 `crate::` 를 들여오지 않는다 — 시험이 글꼴·문서 없이 돈다.
//!
//! 기록에 남는 꼴(serde 를 단 것)에는 해시 표·주소·본문 문단 번호·쪽 번호를 넣지 않는다. 뒤쪽 미루기와 작업자 묶음이
//! 이 성질에 기댄다. 까닭은 한/글 2022 의 표 조각·행 기록·칸 조각과 같은 값을 한 기록에 두어 조판·그리기·질의·다음
//! 조각이 함께 읽게 하는 것이다. 단위는 정수 HU.
use std::ops::Range;
use std::sync::Arc;

pub(crate) type Hu = i32;

// ── 칸 조각 Q · 행 기록 R · 표 조각 P ────────────────────────────────
/// `Slot::flags` 의 값.
pub(crate) const RESUMED: u16 = 0x1;
pub(crate) const CONTINUES: u16 = 0x2;
pub(crate) const EMPTY: u16 = 0x4;
pub(crate) const DONE: u16 = 0x8;
pub(crate) const SHADOW: u16 = 0x8000;
/// `RowRec::flags` 의 값.
pub(crate) const ROW_RESUMED: u16 = 0x1;
pub(crate) const ROW_CONTINUES: u16 = 0x2;
/// 칸이 없는 슬롯(열이 모자라는 행).
pub(crate) const NO_CELL: u32 = u32::MAX;

/// 행 기록의 열 자리 하나. `cell` = `Table.cells` 차례(그림자면 주인 칸), 좌표는 표 조각 왼쪽 위 기준.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Slot {
    pub cell: u32,
    pub piece: u16,
    pub flags: u16,
    pub x: Hu,
    pub y: Hu,
    pub w: Hu,
    pub h: Hu,
}
impl Slot {
    pub(crate) const HOLE: Slot = Slot {
        cell: NO_CELL,
        piece: 0,
        flags: 0,
        x: 0,
        y: 0,
        w: 0,
        h: 0,
    };
    pub(crate) fn has(&self, flag: u16) -> bool {
        self.flags & flag != 0
    }
    pub(crate) fn owned(&self) -> bool {
        self.cell != NO_CELL && !self.has(SHADOW)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct RowRec {
    pub row: u16,
    pub flags: u16,
    pub y: Hu,
}

/// 표 조각 하나. `more` = 다음 조각이 남았는가.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct TablePiece {
    pub k: u32,
    pub cols: u16,
    pub more: bool,
    pub band: Hu,
    pub w: Hu,
    pub h: Hu,
    pub rows: Vec<RowRec>,
    /// `rows.len() × cols`
    pub slots: Vec<Slot>,
}

/// 조각을 다시 짜지 않아도 되는 가장 작은 A(이 값 이상이면 결과가 같다). `None` = 이미 잘렸다.
pub(crate) type Need = Option<Hu>;

/// 쪽·칸 조각에 남는 표 조각 기록. 그리기·질의·저장·다음 조각이 이것만 읽는다.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct TablePieceRecord {
    pub(crate) piece: TablePiece,
    pub need: Need,
    /// 열 경계 g[0..=cols] (테두리 격자).
    pub col_edges: Vec<Hu>,
    /// 내용이 있는 칸 조각만, 행 기록 → 왼쪽 차례. `slot` = `piece.slots` 색인.
    pub(crate) contents: Vec<CellContent>,
    /// 다음 조각의 입력. 본문이 놓은 기록에만 있다(`piece.more` 와 함께 있고 없다). 안쪽 표의 기록에는 없다 — 다음 조각의 입력은 바깥
    /// 칸의 대기열(`ListCarry::queue`)로 옮겨 간다.
    pub(crate) next: Option<Box<TableCarry>>,
    /// k ≥ 1 이고 band ≠ 0: 조각 0 의 제목 행만 잘라 낸 기록(모든 뒤 조각이 같은 `Arc`).
    pub header: Option<Arc<TablePieceRecord>>,
}
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct CellContent {
    pub slot: u32,
    pub list: Arc<ListPiece>,
}

/// 앞 조각에서 읽는 것 전부.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct TableCarry {
    /// 만들 조각 번호.
    pub k: u32,
    pub band: Hu,
    /// 앞 조각 마지막 행 기록의 슬롯. 그림자는 주인 칸 조각으로 바꿔 둔다.
    pub last: Vec<Slot>,
    /// 이어지는 칸마다 (칸, 앞 조각들이 차지한 높이 합 S).
    pub spent: Vec<(u32, Hu)>,
    /// 내용이 남은 칸마다 (칸, 다음 시작).
    pub lists: Vec<(u32, ListCarry)>,
    pub header: Option<Arc<TablePieceRecord>>,
}

// ── 칸 목록 조각 ─────────────────────────────────────────────────
/// 목록 안 개체 주소(문단, 조판 부호 차례). 차례 = 문서 차례.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, serde::Serialize, serde::Deserialize,
)]
pub(crate) struct ObjKey {
    pub para: u32,
    pub control: u16,
}

/// 문단 안 다시 시작 자리. `utf16` = 원시 글자 자리(조판 부호 8), `line` = 문단의 몇째 물리 줄, `seg` = 그 줄 앞까지
/// 이 문단이 쓴 가로 조각 수(한 줄에 조각이 둘 이상이면 `line` 보다 크다). 뒤 조각의 `ParaRec.first_seg` 가 여기서 나오므로 '뒤가 같은가'에서도
/// 견준다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct LineStart {
    pub para: u32,
    pub line: u32,
    pub utf16: u32,
    pub seg: u32,
    pub stored: bool,
}

/// 앞 칸 조각에서 이어받는 것. `start = None` = 글은 끝났고 `queue` 만 남음.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct ListCarry {
    /// 만들 칸 조각 번호.
    pub piece: u16,
    pub start: Option<LineStart>,
    pub queue: Vec<Queued>,
    /// 이미 놓아 본 개체와 그때의 칸 조각 번호. 다시 놓지 않게 한다.
    pub tried: Vec<(ObjKey, u16)>,
    #[serde(skip)]
    pub built: BuiltLines,
}
/// 앞 조각이 이미 지은 줄 — 이어지는 문단 전체의 줄과 그 줄을 정한 입력의 열쇠. 긴 문단이 여러 조각에 걸칠 때 조각마다 문단 끝까지 다시 짓지
/// 않게 할 뿐이다. 결과가 아니라서 싣지도 견주지도 않고, 열쇠가 다르면 쓰지 않는다.
#[derive(Debug, Clone, Default)]
pub(crate) struct BuiltLines(pub Option<(crate::renderer::layout_memo::MemoKey, Arc<Vec<Line>>)>);
impl PartialEq for BuiltLines {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}
/// 다음 조각 맨 위에 놓을 개체. `table = None` 이고 `piece == 0` 이면 아직 한 조각도 못 놓은 것.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Queued {
    pub key: ObjKey,
    pub piece: u32,
    pub table: Option<TableCarry>,
}

/// 가로 조각 하나(= 지금 `LineSeg` 하나). 한 물리 줄의 조각들은 y·메트릭이 같다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct LineRec {
    pub utf16: u32,
    pub y: Hu,
    pub box_h: Hu,
    pub text_h: Hu,
    pub baseline: Hu,
    pub spacing: Hu,
    /// 줄 칸 본체와 줄 위 덧붙임. `LineSeg` 에 없는 값.
    pub body: Hu,
    pub top_extra: Hu,
    pub x: Hu,
    pub w: Hu,
    pub tag: u32,
}
/// 이 조각에 든 문단 몫. `first_seg` = 그 문단의 몇째 가로 조각부터인가, `end` = 이 몫이 끝나는 글자 자리(제외), `more` = 문단이 다음
/// 조각으로 이어지는가. `end` 로는 알 수 없다 — 줄바꿈으로 끝나는 문단의 빈 끝 줄만 넘어가면 두 몫의 `end` 가 같다.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct ParaRec {
    pub para: u32,
    pub first_seg: u32,
    pub end: u32,
    pub more: bool,
    pub lines: Range<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) enum Wrap {
    Square,
    TopBottom,
    Behind,
    Front,
}

/// 칸 조각 하나에 놓인 개체. 좌표는 칸 안쪽 왼쪽 위 기준 차지 상자.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct ObjectRec {
    pub key: ObjKey,
    pub piece: u32,
    pub inline: bool,
    pub wrap: Wrap,
    pub more: bool,
    pub x: Hu,
    pub y: Hu,
    pub w: Hu,
    pub h: Hu,
    pub table: Option<NestedTable>,
}
/// 표 틀 왼쪽 위(차지 상자 기준: 바깥 여백·위/왼 캡션 뒤)와 이 조각이 그리는 캡션 상자.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
pub(crate) struct NestedTable {
    pub frame: (Hu, Hu),
    pub caption: Option<[Hu; 4]>,
    pub record: Arc<TablePieceRecord>,
    /// `caption` 상자의 높이를 낸 문단 목록. 자리는 캡션 상자의 왼쪽 위 기준이고 `used` 가 글 높이다(옆 캡션의 상자 높이는 표 높이라 이것과
    /// 다르다). 상자가 없거나 줄 층이 캡션을 못 지었으면(높이는 옛 셈) `None`.
    #[serde(default)]
    pub caption_list: Option<Arc<ListPiece>>,
}
/// 진단 JSON(`replayTable`·`getTableRecords`)의 꼴은 판정 도구와의 약속이라 캡션 목록을 싣지 않는다. 조판 묶음(bincode)에는 싣는다.
impl serde::Serialize for NestedTable {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let packed = !serializer.is_human_readable();
        let mut out = serializer.serialize_struct("NestedTable", 3 + usize::from(packed))?;
        out.serialize_field("frame", &self.frame)?;
        out.serialize_field("caption", &self.caption)?;
        out.serialize_field("record", &self.record)?;
        if packed {
            out.serialize_field("caption_list", &self.caption_list)?;
        }
        out.end()
    }
}
/// 한도 없이 짠 표 전체 — 나뉘지 않는 표의 그리기·질의가 읽는다. `size` = 차지 크기(바깥 여백·캡션 포함).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct WholeTable {
    pub table: NestedTable,
    pub size: (Hu, Hu),
    /// [hwpx-cowork] 2026-12-24 쪽 나눔이 같은 표를 한도를 넣어 이어 짤 때의 문맥.
    pub setup: super::ListSetup,
    /// 짤 때의 표 모양. 읽는 자리는 모두 [`WholeTable::fits`] 로 지금 표와 견준다.
    pub shape: TableShape,
}
/// 기록이 번호로 가리키는 것의 수 — 행·열·칸, 칸마다 자리와 문단 수, 문단마다 글 길이와 부호 수(안쪽 표와 캡션까지).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct TableShape {
    pub rows: u16,
    pub cols: u16,
    pub cells: u32,
    pub inside: u64,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct ListPiece {
    pub piece: u16,
    pub paras: Vec<ParaRec>,
    pub lines: Vec<LineRec>,
    pub objects: Vec<ObjectRec>,
    /// max(마지막 줄의 끝, 개체 아래끝). K = used + 위아래 여백.
    pub used: Hu,
    /// 이 결과가 그대로 나오는 가장 작은 한도. `None` = 한도에 잘렸다.
    pub need: Need,
}

// ── 표·목록 입력 ─────────────────────────────────────────────────
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Split {
    None,
    Table,
    Cell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CellSpec {
    pub row: u16,
    pub col: u16,
    pub row_span: u16,
    pub col_span: u16,
    /// 선언 높이 cellSz.h, 최소 높이 max(여유, 위 + 아래 여백), 위 + 아래 여백.
    pub decl_h: Hu,
    pub min_h: Hu,
    pub pad_v: Hu,
    pub header: bool,
}

/// 표 하나의 바뀌지 않는 입력. 조각마다 다시 만들지 않는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TableSpec {
    pub rows: u16,
    pub cols: u16,
    pub(crate) split: Split,
    pub repeat_header: bool,
    pub no_adjust: bool,
    pub protect: bool,
    pub separate_line: bool,
    pub spacing: Hu,
    /// 파일에 적힌 차례 그대로. 열 차례로 정렬하지 않는다 — 한/글은 한 행의 칸을 이 차례로 놓고, 열이 다 차면 남는 칸은 버린다.
    pub(crate) cells: Vec<CellSpec>,
    /// 열 경계(폭 축 +283 이 든 `hancom_column_boundaries_hu`)와 행 경계(크기 보호 표의 칸 높이에만).
    pub col_edges: Vec<Hu>,
    pub row_edges: Vec<Hu>,
    // 아래는 `TableSpec::new` 가 채운다.
    pub header_rows: u16,
    pub group_first: Vec<u16>,
    /// 행 r 에서 시작하는 칸 = `order[row_at[r]..row_at[r + 1]]`(문서 차례).
    pub row_at: Vec<u32>,
    pub order: Vec<u32>,
}

/// 조판 문맥에 꽂는 값(칸 문맥).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ListHost {
    pub kind: ListKind,
    /// 안 여백을 뺀 폭(4HU 내림·1440 하한은 줄 층이 한다)과 여백.
    pub width: Hu,
    pub pad_left: Hu,
    pub pad_right: Hu,
    /// `None` = 한도 없음(−1).
    pub limit: Option<Hu>,
    /// 칸은 `<=`, 본문은 `<`.
    pub closed: bool,
    /// 방식 비트 0x8: 첫 줄도 안 들면 '못 놓음'을 낼 수 있음(새 칸).
    pub may_reject: bool,
}
impl ListHost {
    pub(crate) fn accepts(&self, bottom: Hu) -> bool {
        self.limit
            .is_none_or(|l| if self.closed { bottom <= l } else { bottom < l })
    }
    /// [hwpx-cowork] 2026-12-26 개체에 주는 한도. 글상자에는 없다 — 연결된 글상자의 줄은 상자 높이에서 끊겨 다음 상자로 가지만, 떠 있는 표는 나눔이 '나눔'이어도 나뉘지 않고
    /// 다음 상자로 넘어가지도 않은 채 제 앵커 자리에서 잘린다(한/글 2022 실측 `k3_chain` 의 tbl_split·tbl_whole·sq).
    pub(crate) fn object_limit(&self) -> Option<Hu> {
        self.limit.filter(|_| self.kind != ListKind::TextBox)
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ListKind {
    TableCell,
    TextBox,
    Caption,
}

/// 줄 놓기에 필요한 문단 성질. 앞·뒤 간격은 격자로 **올린 뒤**의 값이다(구역 호환 비트 0 이면 올리지 않은 값).
#[derive(Debug, Clone, Default)]
pub(crate) struct ParaFacts {
    pub before: Hu,
    pub after: Hu,
    pub keep_lines: bool,
    pub keep_next: bool,
    pub widow: bool,
    /// 줄 위끝을 올리는 격자. 0 = 올리지 않음(격자 없음·문단 snapToGrid 끔·호환 비트 0).
    pub y_grid: Hu,
    /// 문단 첫머리에서 단 정의가 다시 나오면(1단이어도) 앞 단 묶음과의 간격 = 구역의 `spaceColumns`(단 정의의 단 사이 간격이 아니다).
    /// 그 앞의 글은 한 묶음으로 닫히고 y 는 여기서 새로 센다. 문단 가운데(글 뒤)의 단 정의와 목록 첫 문단의 것은 `None`(한/글 q23).
    pub new_band: Option<Hu>,
    pub objects: Vec<ObjFacts>,
    /// 받아들일 수 있는 저장 줄(물리 줄마다). 저장된 세로 위치는 읽지 않으므로 `y` 는 늘 0 이고 쓰지 않는다.
    pub stored: Vec<Line>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HAlign {
    Left,
    Center,
    Right,
}
#[derive(Debug, Clone)]
pub(crate) struct ObjFacts {
    pub key: ObjKey,
    pub utf16: u32,
    pub inline: bool,
    pub wrap: Wrap,
    pub hold_anchor: bool,
    pub allow_overlap: bool,
    pub is_table: bool,
    pub can_split: bool,
    /// 세로 오프셋(음수 처리까지 끝난 값)과 가로 자리 식의 입력.
    pub v_off: Hu,
    /// [hwpx-cowork] 2026-12-27 캡션 안의 쪽·종이 기준 개체는 앵커 줄이 아니라 캡션 위끝(높이 0 인 틀)에서 정렬한다.
    pub v_frame: Option<HAlign>,
    pub h_from: Hu,
    pub h_to: Hu,
    pub h_off: Hu,
    pub h_align: HAlign,
    /// 차지 상자. 나눌 수 있는 표는 0 이고 `ListEnv::table` 이 낸다. 글자처럼 개체는 줄을 짓기 전에 정해져 있다.
    pub size: (Hu, Hu),
    /// 글자처럼 개체의 기준선 몫(보통 차지 높이 × 85%). 줄 기준선에서 이만큼 위가 개체 위끝이다.
    pub ascent: Hu,
}
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Compat {
    /// 문단 비트 7: 마지막 줄 뒤 간격·문단 아래 간격도 사용 높이에.
    pub keep_tail: bool,
    /// 개체 비트 3·4·6·7.
    pub both_overlap: bool,
    pub budget_by_piece: bool,
    pub free_table_anchor: bool,
    pub push_anchor: bool,
}

/// 지은 물리 줄 하나. `y` = 줄 층이 정한 줄 위끝(개체에 막혀 내려갔으면 내려간 자리). `first_seg` 는 목록 고리가 세어 채운다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Line {
    pub para: u32,
    pub line: u32,
    pub first_seg: u32,
    pub utf16: u32,
    pub end: u32,
    pub y: Hu,
    pub box_h: Hu,
    pub text_h: Hu,
    pub baseline: Hu,
    pub spacing: Hu,
    pub body: Hu,
    pub pitch: Hu,
    pub top_extra: Hu,
    pub spans: Vec<Span>,
    pub last: bool,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Span {
    pub utf16: u32,
    pub x: Hu,
    pub w: Hu,
    pub tag: u32,
}

/// 줄을 막는 개체. `own_empty_anchor` 는 줄 층이 문단을 보고 정한다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Blocker {
    pub key: ObjKey,
    pub x: Hu,
    pub y: Hu,
    pub w: Hu,
    pub h: Hu,
    pub wrap: Wrap,
    pub more: bool,
}
/// 밀림 상태: 1 = 개체가 줄을 막아 내림, 2 = 이 줄부터 다음 조각.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Push {
    None,
    Down,
    Next,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Carved {
    pub y: Hu,
    pub spans: Vec<(Hu, Hu)>,
    pub push: Option<Push>,
}

/// 새 길이 끝까지 못 짜는 까닭. 이름은 `lane::REASONS` 의 것이거나 0 이어야 하는 셈(`list.stalled` 등)의 것.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Halt(pub &'static str);
impl Halt {
    /// 순수 함수가 스스로 멈추는 까닭. 하나라도 나오면 새 길의 잘못이다.
    pub(crate) const LIST_STALLED: Halt = Halt("list.stalled");
    pub(crate) const PIECE_STALLED: Halt = Halt("piece.stalled");
    pub(crate) const BUILD_END: Halt = Halt("line.build_end");
    pub(crate) const ALL: [Halt; 3] = [Self::LIST_STALLED, Self::PIECE_STALLED, Self::BUILD_END];
}

// ── 바깥과 닿는 두 자리 ───────────────────────────────────────────
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ListRet {
    Done,
    More,
    Nothing,
}
pub(crate) struct CellOut {
    pub ret: ListRet,
    /// K = 사용 높이 + 위아래 여백. `Nothing` 이면 안 읽는다.
    pub content_h: Hu,
    pub list: Option<Arc<ListPiece>>,
    pub next: Option<ListCarry>,
}
/// 표 조각 → 칸 조판. `budget` = 행 예산 b, `carry` 는 이어받은 칸에만.
pub(crate) trait CellLayer {
    fn lay(
        &mut self,
        cell: u32,
        slot: &Slot,
        budget: Option<Hu>,
        carry: Option<&ListCarry>,
    ) -> Result<CellOut, Halt>;
    /// 결정 대조용. 제품에서는 아무것도 안 한다.
    fn event(&mut self, _event: PieceEvent<'_>) {}
}
pub(crate) enum PieceEvent<'a> {
    Row(Option<u16>, &'a TablePiece),
    Laid(Option<Hu>, i8, &'a TablePiece),
    Closed(bool, Hu),
}

pub(crate) enum RowStep {
    Next { y: Hu },
    Redo,
    Stop,
}
pub(crate) enum BuildEnd {
    /// 문단 끝까지 지음. 고리는 끝 줄에서 `Stop` 을 주므로 여기까지 오면 줄 층이 `last` 를 빠뜨린 것이다.
    Finished,
    Redo,
    Stopped,
    /// 밀림 2: 이 줄부터 다음 조각. 줄 층이 제 줄 상자 높이로 깎다가 알았고 그 줄은 짓지 않았다(`on_line` 을 부르지 않는다).
    Pushed,
}
pub(crate) enum TableOut {
    /// −3: 첫 행도 못 둠.
    NoFit,
    /// 차지 크기와 기록. `need` = 이 결과가 그대로 나오는 가장 작은 A(여백·캡션을 빼기 전 값).
    Placed {
        w: Hu,
        h: Hu,
        table: NestedTable,
        next: Option<TableCarry>,
        need: Need,
    },
}
/// 목록 고리 → 줄 짓기·표(엔진 구현은 `engine.rs`, 시험은 가짜 줄).
pub(crate) trait ListEnv {
    fn paras(&self) -> u32;
    fn facts(&self, para: u32) -> std::rc::Rc<ParaFacts>;
    fn compat(&self) -> Compat;
    /// 줄 상자 높이 `box_h` 를 y 부터 깎는다.
    fn carve(
        &self,
        para: u32,
        line: u32,
        y: Hu,
        box_h: Hu,
        blockers: &[Blocker],
    ) -> Result<Carved, Halt>;
    /// `at` 부터 물리 줄을 하나씩 지어 `on_line` 에 준다. 첫 글자가 어느 조각에도 안 들면(폭 0 인 빈 앵커 조각에 양수 들여쓰기도
    /// 이 경우다) 개체 아래로 내려 짓고, 그 자리를 `Line.y` 로 알린다.
    fn build(
        &self,
        at: LineStart,
        y: Hu,
        blockers: &[Blocker],
        on_line: &mut dyn FnMut(Line) -> RowStep,
    ) -> Result<BuildEnd, Halt>;
    /// 표 하나를 짠다. `budget` = 안쪽 표에 주는 A.
    fn table(
        &self,
        key: ObjKey,
        carry: Option<&TableCarry>,
        budget: Option<Hu>,
        force: bool,
    ) -> Result<TableOut, Halt>;
    /// 글자처럼 표를 줄에 앉힐 때 쓰는, 이미 한도 없이 짜 둔 기록.
    fn inline_table(&self, _key: ObjKey) -> Option<NestedTable> {
        None
    }
}
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum ListOut {
    Done(ListPiece),
    More(ListPiece, ListCarry),
    Nothing,
}
