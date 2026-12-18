//! [hwpx-cowork] 2026-11-28 구조 정리 K12a: 도형·그림의 그리기 틀 — renderingInfo 합성 행렬
//! C = T×R×S(이동 T·회전 R·배율 S)를 한 번 셈한 값과, 저장 크기 `sz` 가 행렬 상자와 어긋날 때의 배율 K = sz / bbox(R×S×orgSz).
//!
//! - 입력은 파서가 한 번 합성한 `ShapeComponentAttr.render_{sx,b,tx,c,sy,ty}`(HWPX `parse_rendering_info`, HWP5 같은 합성)뿐이다.
//!   원본 바이트(`raw_rendering`)의 transMatrix 를 다시 풀지 않는다 — 그리는 점 = C·p 하나(한/글
//!   2022 실측 6사본 — `911fd28bbc`). `hp:offset` 은 그리기 점에 쓰지 않는다.
//! - bbox 의 폭·높이는 이동과 무관하므로 R×S 상자의 폭·높이 = C 상자의 폭·높이다(T 를 따로 빼지 않는다).
//! - [hwpx-cowork] 2026-11-30 K12b(ⓒ): 그리기 소비자가 이 틀만 읽는다 — `layout/shape_layout.rs` 의 `rotated_shape_frame`
//!   (원본 바이트 transMatrix 를 풀던 `rendering_translation` 은 지움)·`group_point_frame`·선·다각형·묶음 자식 점(`point`)·
//!   묶음 맞춤 상자·직선 회전 판정(`bbox_hu`), `renderer/image_geometry.rs picture_transform`(기저축 = `c`).
//!   orgSz 가 0 인 개체(가로·세로 직선)도 틀을 받는다 — 점 사상 C 는 orgSz 와 상관없다(상자 폭·높이만 0).
use crate::model::shape::ShapeComponentAttr;

/// 그리기 틀(HU — 개체 원점 기준).
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(dead_code)] // org_size_hu·flip·mirrored 는 아직 읽는 곳 없음(기록 칸)
pub(crate) struct ShapeDrawFrame {
    /// 합성 행렬 C = [a, b, tx, c, d, ty] — (x', y') = (a·x + b·y + tx, c·x + d·y + ty).
    pub(crate) c: [f64; 6],
    /// 원래 크기 orgSz(폭, 높이).
    pub(crate) org_size_hu: (f64, f64),
    /// C×orgSz 상자(왼쪽, 위, 폭, 높이).
    pub(crate) bbox_hu: (f64, f64, f64, f64),
    /// 배율 K = sz / bbox 폭·높이(저장 크기를 받지 않으면 (1, 1) — 묶음 자식처럼 행렬 상자가 곧 그리는 상자).
    pub(crate) k: (f64, f64),
    /// 저장된 뒤집기(수평, 수직) — 개체 속성 그대로.
    pub(crate) flip: (bool, bool),
    /// R×S 의 행렬식이 음수(거울 상)인가.
    pub(crate) mirrored: bool,
}

impl ShapeDrawFrame {
    /// 그리는 점 = C·p(HU, 개체 원점 기준) — 한/글이 꼭짓점을 바꾸는 한 행렬.
    pub(crate) fn point(&self, x: f64, y: f64) -> (f64, f64) {
        let c = &self.c;
        (c[0] * x + c[1] * y + c[2], c[3] * x + c[4] * y + c[5])
    }

    /// C×orgSz 상자의 네 꼭짓점(왼쪽 위 → 오른쪽 위 → 오른쪽 아래 → 왼쪽 아래 — orgSz 차례).
    pub(crate) fn corners(&self) -> [(f64, f64); 4] {
        let (ow, oh) = self.org_size_hu;
        [self.point(0.0, 0.0), self.point(ow, 0.0), self.point(ow, oh), self.point(0.0, oh)]
    }

    /// 행렬 대각의 부호(수평, 수직)가 음수인가 — 축 정렬 묶음 자식의 점 원점이 오른쪽·아래 변인지.
    pub(crate) fn axis_negative(&self) -> (bool, bool) {
        (self.c[0] < 0.0, self.c[4] < 0.0)
    }

    /// 행렬에 회전·전단 성분이 있는가.
    pub(crate) fn has_rotation(&self) -> bool {
        self.c[1].abs() > 1e-6 || self.c[3].abs() > 1e-6
    }
}

/// 그리기 틀의 생산자 하나. 행렬 값이 유한하지 않으면 `None`(파서는 늘 유한한 값을 남긴다 — 소비자는 그리기 틀 없는 개체로 둔다).
/// orgSz 가 0 이면 상자 폭·높이 0(K = (1, 1)).
pub(crate) fn draw_frame(sa: &ShapeComponentAttr, sz_hu: Option<(f64, f64)>) -> Option<ShapeDrawFrame> {
    let c = [sa.render_sx, sa.render_b, sa.render_tx, sa.render_c, sa.render_sy, sa.render_ty];
    if !c.iter().all(|v| v.is_finite()) {
        return None;
    }
    let (ow, oh) = (sa.original_width as f64, sa.original_height as f64);
    let at = |x: f64, y: f64| (c[0] * x + c[1] * y + c[2], c[3] * x + c[4] * y + c[5]);
    let corners = [at(0.0, 0.0), at(ow, 0.0), at(ow, oh), at(0.0, oh)]; // = ShapeDrawFrame::corners
    let min_x = corners.iter().map(|p| p.0).fold(f64::MAX, f64::min);
    let max_x = corners.iter().map(|p| p.0).fold(f64::MIN, f64::max);
    let min_y = corners.iter().map(|p| p.1).fold(f64::MAX, f64::min);
    let max_y = corners.iter().map(|p| p.1).fold(f64::MIN, f64::max);
    let (bw, bh) = (max_x - min_x, max_y - min_y);
    let k = match sz_hu {
        Some((sw, sh)) if bw > 1e-6 && bh > 1e-6 => (sw / bw, sh / bh),
        _ => (1.0, 1.0),
    };
    Some(ShapeDrawFrame {
        c,
        org_size_hu: (ow, oh),
        bbox_hu: (min_x, min_y, bw, bh),
        k,
        flip: (sa.horz_flip, sa.vert_flip),
        mirrored: c[0] * c[4] - c[1] * c[3] < 0.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attr(ow: u32, oh: u32, c: [f64; 6]) -> ShapeComponentAttr {
        ShapeComponentAttr {
            original_width: ow,
            original_height: oh,
            render_sx: c[0],
            render_b: c[1],
            render_tx: c[2],
            render_c: c[3],
            render_sy: c[4],
            render_ty: c[5],
            ..Default::default()
        }
    }

    /// 지어낸 값: 크기 바뀐 사각형 — 이동 T(1317, 2546)를 배율 S 의 이동(−1317, −2546)이 지워 합성 이동 0(911fd28bbc 의 꼴).
    #[test]
    fn composed_translation_is_used_not_trans_matrix() {
        let f = draw_frame(&attr(10000, 5000, [1.5, 0.0, 0.0, 0.0, 2.0, 0.0]), Some((15000.0, 10000.0))).unwrap();
        assert_eq!(f.bbox_hu, (0.0, 0.0, 15000.0, 10000.0));
        assert_eq!(f.k, (1.0, 1.0));
        assert!(!f.mirrored);
    }

    /// 지어낸 값: 90° 회전 + 저장 크기가 행렬 상자의 두 배 → K = 2, 행렬식 양수.
    #[test]
    fn rotated_frame_scale_k_from_bbox() {
        let f = draw_frame(&attr(4000, 2000, [0.0, -1.0, 2000.0, 1.0, 0.0, 0.0]), Some((4000.0, 8000.0))).unwrap();
        assert_eq!(f.bbox_hu, (0.0, 0.0, 2000.0, 4000.0));
        assert_eq!(f.k, (2.0, 2.0));
        assert!(!f.mirrored);
        // orgSz 0(가로 직선 꼴)도 틀을 받는다 — 상자 폭 0, K (1, 1). 유한하지 않은 행렬만 None.
        let line = draw_frame(&attr(0, 2000, [1.0, 0.0, 5.0, 0.0, 1.0, 7.0]), Some((10.0, 10.0))).unwrap();
        assert_eq!(line.bbox_hu, (5.0, 7.0, 0.0, 2000.0));
        assert_eq!(line.k, (1.0, 1.0));
        assert_eq!(line.point(3.0, 4.0), (8.0, 11.0));
        assert!(draw_frame(&attr(10, 10, [f64::NAN, 0.0, 0.0, 0.0, 1.0, 0.0]), None).is_none());
    }
}
