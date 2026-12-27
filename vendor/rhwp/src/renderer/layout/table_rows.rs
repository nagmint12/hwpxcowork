//! 불변 표를 빌린 계산 범위에서만 살아 있는 행 탐색 결과.
//!
//! 캐시는 Weak만 보유한다. Strong 소유자는 항상 같은 Table의 borrow를
//! 함께 보유하므로 임시 표가 소멸한 뒤 주소가 재사용돼도 결과가 남지 않는다.



#[cfg(test)]
mod tests {
    use crate::doclang::ir::Table;
    use super::*;
    use crate::model::table::Cell;

}
