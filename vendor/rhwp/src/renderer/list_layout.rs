//! [hwpx-cowork] 2026-12-23 한/글 2022 와 같은 구조의 목록·표 조각 조판.
//!
//! 표 조각 고리와 칸 목록 고리를 상태를 바꾸지 않는 함수 둘로 둔다. 표 조각은 칸마다 목록 고리를
//! 부르고, 목록 고리는 칸 안의 표를 만나면 다시 표 조각을 부른다. 한 조각의 결과는 `TablePieceRecord` 하나이고 다음
//! 조각의 입력도 그 안에 있다. 시험은 `tests/` 에 있다.
//!
//! 본문 글자처럼 표(1종)는 측정·줄 짓기·그리기가 모두 이 결과를 읽는다(`lane::DEFAULT_ROUTE` — 2026-12-24 켬). 떠 있는 표를 쪽에 놓는 일은
//! 아직 없다. 나머지 종류까지 부르는 곳이 생기면 아래 `allow` 를 뗀다.
#![allow(dead_code, unused_imports)]

mod engine;
mod facts;
mod lane;
mod list;
mod memo;
mod seat;
mod shadow;
mod stored;
mod table;
mod types;

#[cfg(test)]
mod tests;

pub(crate) use engine::*;
pub(crate) use facts::{
    axis_inserts, can_split, cell_line_grid, cell_padding, column_width, list_axis, model_control, para_facts, table_spec,
    to_axis, to_file, to_model, AxisInsert, InlineSizes,
};
pub(crate) use lane::*;
pub(crate) use list::*;
pub(crate) use memo::{list_key, list_memo, ListMemo};
pub(crate) use seat::*;
pub(crate) use shadow::*;
pub(crate) use stored::{keeps_stored_lines, same_spans, settle_file_rows, stored_rows};
pub(crate) use table::*;
pub(crate) use types::*;
