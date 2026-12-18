//! HWP 도형 그림자와 HWPX의 공식 이름 대응.

const HWPX_NAMES: [&str; 15] = [
    "NONE",
    "PARELLEL_LEFTTOP",
    "PARELLEL_RIGHTTOP",
    "PARELLEL_LEFTBOTTOM",
    "PARELLEL_RIGHTBOTTOM",
    "SHEAR_LEFTTOP",
    "SHEAR_RIGHTTOP",
    "SHEAR_LEFTBOTTOM",
    "SHEAR_RIGHTBOTTOM",
    "PERS_LEFTTOP",
    "PERS_RIGHTTOP",
    "PERS_LEFTBOTTOM",
    "PERS_RIGHTBOTTOM",
    "SCALE_NARROW",
    "SCALE_ENLARGE",
];

pub(crate) fn from_hwpx(name: &str) -> u32 {
    HWPX_NAMES
        .iter()
        .position(|candidate| *candidate == name)
        .map(|index| index as u32)
        .unwrap_or_else(|| match name {
            // 공식 모델의 이전 버전 읽기 별칭과 과거 rhwp 저장본을 수용한다.
            "DROP" | "LEFT_TOP" => 1,
            "CONTINUOUS" | "RIGHT_TOP" => 2,
            "LEFT_BOTTOM" => 3,
            "RIGHT_BOTTOM" => 4,
            "CENTER" | "INSIDE" | "OUTSIDE" => 5,
            _ => 0,
        })
}

pub(crate) fn to_hwpx(kind: u32) -> &'static str {
    HWPX_NAMES.get(kind as usize).copied().unwrap_or("NONE")
}

/// 평행 그림자의 기본 이동량. 저장 offset은 이 값에 부호를 보존해 더한다.
/// 다른 계열의 기울임·원근·배율을 단순 이동으로 대체하지 않는다.
pub(crate) fn parallel_preset_hu(kind: u32) -> Option<(i32, i32)> {
    match kind {
        1 => Some((-600, -600)),
        2 => Some((600, -600)),
        3 => Some((-600, 600)),
        4 => Some((600, 600)),
        _ => None,
    }
}

/// 독립 개체의 선언 원점은 본체와 그림자를 합친 외곽의 왼쪽 위다.
/// 묶음 자식의 renderingInfo 원점과는 별개의 배치 계약이다.
pub(crate) fn parallel_body_origin_hu(kind: u32, x: i32, y: i32) -> Option<(f64, f64)> {
    let (base_x, base_y) = parallel_preset_hu(kind)?;
    Some((
        (-(f64::from(base_x) + f64::from(x))).max(0.0),
        (-(f64::from(base_y) + f64::from(y))).max(0.0),
    ))
}

/// [hwpx-cowork] 2026-11-25: 평행 그림자가 개체 차지 상자에 더하는 네 변(왼, 오른, 위, 아래) HU.
/// 그림자 상자 = 도형 상자를 (기본 이동 ±600 + 저장 오프셋)만큼 옮긴 것이고, 도형 상자 밖으로 나간 몫을 그 변에 더한다.
/// 한/글 2022 실측(시험지 tacobj·tacobj2, 글자처럼·자리차지 사각형 높이 1500·3000·6000): 오른아래 (0,0) → 높이 +600,
/// (300,300) → +900, (600,600) → +1200, (1000,1000) → +1600, (1000,0) → +600, (0,1000) → +1600, 왼위 (+600) → 0,
/// 왼위 (−600) → +1200, 왼아래 (+600) → +1200, 오른위 (+600) → 0, 오른아래 (−600) → 0. 기울임·원근·배율 그림자는 재지 않아 None.
pub(crate) fn parallel_extent_hu(kind: u32, offset_x: i32, offset_y: i32) -> Option<(i32, i32, i32, i32)> {
    let (base_x, base_y) = parallel_preset_hu(kind)?;
    let shift_x = base_x.saturating_add(offset_x);
    let shift_y = base_y.saturating_add(offset_y);
    Some((
        (-shift_x).max(0),
        shift_x.max(0),
        (-shift_y).max(0),
        shift_y.max(0),
    ))
}

#[cfg(test)]
mod extent_tests {
    //! 고정형: 한/글 2022(12.0.0.3146) 실측 차지 높이 증가량(시험지 tacobj·tacobj2·tacobj3, 2026-11-25 KST, 재저장 줄 vertsize).
    use super::parallel_extent_hu;

    #[test]
    fn parallel_shadow_extent_matches_hangul_rows() {
        // (종류, 오프셋 x, y) → 한/글 줄 높이 증가(위 + 아래)
        let rows = [
            (4, 0, 0, 600),
            (4, 300, 300, 900),
            (4, 600, 600, 1200),
            (4, 1000, 1000, 1600),
            (4, 1000, 0, 600),
            (4, 0, 1000, 1600),
            (1, 600, 600, 0),
            (1, -600, -600, 1200),
            (3, 600, 600, 1200),
            (2, 600, 600, 0),
            (4, -600, -600, 0),
        ];
        for (kind, x, y, grow) in rows {
            let (_, _, top, bottom) = parallel_extent_hu(kind, x, y).unwrap();
            assert_eq!(top + bottom, grow, "kind {kind} offset ({x},{y})");
        }
        // 뒤 그림 x 변화(tacobj3): 오른아래 600 → +1200, 오른아래 (1000,0) → +1600, 왼위 −600 → +1200(왼쪽), 오른위 +600 → +1200
        assert_eq!(parallel_extent_hu(4, 600, 600).unwrap().1, 1200);
        assert_eq!(parallel_extent_hu(4, 1000, 0).unwrap().1, 1600);
        assert_eq!(parallel_extent_hu(1, -600, -600).unwrap().0, 1200);
        assert_eq!(parallel_extent_hu(2, 600, 600).unwrap().1, 1200);
        assert!(parallel_extent_hu(0, 600, 600).is_none());
        assert!(parallel_extent_hu(5, 600, 600).is_none());
    }
}
