//! [hwpx-cowork] 2026-11-24 Windows 레거시 CJK 비트맵 내장 글꼴(EBLC/gasp) 외곽선 유지 정책.
//!
//! 실측 근거(Windows 11 / Chromium Canvas2D / DirectWrite / `C:\Windows\Fonts\batang.ttc`·`gulim.ttc`·`NGULIM.TTF`):
//! - 바탕·바탕체·궁서·궁서체·굴림·굴림체·돋움·돋움체·새굴림 등은 SFNT `EBLC`/`EBDT` 에 11~25 ppem
//!   1-bit 비트맵을 내장하고 `gasp` 에서 `11..=25` 를 `GRIDFIT` 전용(`DOGRAY` 없음)으로 지정한다.
//! - Chromium(Skia + DirectWrite)은 Canvas2D 변환 행렬(CTM)이 축 정렬(`|m21| < 1/2048 ≈ 0.000488`)일 때
//!   물리 크기 약 26.0px 이하에서는 내장 1-bit 비트맵(또는 그 리샘플링)을, 26.5px 이상에서는 TrueType
//!   벡터 외곽선을 선택한다. 이로 인해 11pt 바탕 본문이 DPR 1.25 의 140%(25.67px)와 150%(27.50px)에서,
//!   9pt 바탕 각주가 DPR 1.50 의 140%(25.20px)와 150%(27.00px)에서 글꼴 모양 자체가 달라진다.
//! - 반면 장치 공간 수평 전단 `|m21| = 0.0008`(DirectWrite 임계치 `1/2048` 초과, 27px 글자 꼭대기 이동량
//!   약 `0.022 물리 px` ≈ 1/46 px, 기준선 이동 0px)을 글자 원점에서 주면 DirectWrite가 내장 비트맵을
//!   건너뛰고 `NATURAL_SYMMETRIC` 벡터 외곽선 래스터라이저로 그려 100%~200% 전 배율에서 균일한 모양을 낸다.
//! - `휴먼명조`(gasp 없음)·`맑은 고딕`·`함초롬바탕`·`HY*`·`KoPub*` 등 현대/비-EBLC 글꼴에는 적용하지 않아
//!   기존 수직 힌팅과 선명도를 보존한다.

/// DirectWrite/Skia 축 정렬 판별 임계치(`1/2048 ≈ 0.000488`)보다 넉넉하고,
/// 27px 글자 꼭대기에서도 ~0.022 물리 픽셀(1/46 px)로 불가시한 장치 공간 수평 전단값.
pub const TARGET_DEVICE_SHEAR: f64 = 0.0008;

/// 이미 축 비정렬(회전·기울임) 상태인지 판별하는 장치 공간 임계치.
const AXIS_ALIGNED_EPS: f64 = 0.0006;

/// `EBLC`/`gasp` 최대 ppem 이후 DirectWrite가 리샘플링 비트맵을 유지하는 경계 여유.
/// 실측: `batang.ttc`(max_ppem=25)는 26.00px까지 리샘플링 비트맵, 26.50px부터 완전 벡터.
const PPEM_GUARD: f64 = 2.0;

/// CSS `font` 문자열(`"bold 14.667px '바탕', Batang, serif"`) 또는
/// `font-family` 체인(`"'__rhwp_ttf__바탕', \"바탕\", serif"`)에서 첫 번째 패밀리 이름을 추출한다.
pub fn primary_family_from_font_spec(spec: &str) -> Option<&str> {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return None;
    }
    let family_list = match trimmed.find("px ") {
        Some(idx) => trimmed[idx + 3..].trim_start(),
        None => trimmed,
    };
    let first = family_list.split(',').next()?.trim();
    let unquoted = first.trim_matches(|ch| ch == '\'' || ch == '"').trim();
    let stripped = unquoted
        .strip_prefix("__rhwp_ttf__")
        .or_else(|| unquoted.strip_prefix("__rhwp_intrinsic__"))
        .unwrap_or(unquoted)
        .trim();
    (!stripped.is_empty()).then_some(stripped)
}

/// Windows DirectWrite에서 작은 크기에 1-bit 내장 비트맵(`EBLC`) 또는 비-AA `gasp` 구간이
/// 발동하는 레거시 CJK 글꼴이면 그 최대 ppem을 반환한다.
pub fn embedded_bitmap_max_ppem(family_or_spec: &str) -> Option<f64> {
    let primary = primary_family_from_font_spec(family_or_spec)?;
    let key: String = primary
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .map(|ch| ch.to_ascii_lowercase())
        .collect();
    match key.as_str() {
        // Windows batang.ttc (EBLC 11..=25, gasp={10:2, 25:1, 65535:3})
        "바탕" | "batang" | "바탕체" | "batangche" | "궁서" | "gungsuh" | "궁서체"
        | "gungsuhche" => Some(25.0),
        // Windows gulim.ttc (EBLC 11..=25, gasp={10:2, 25:1, 65535:3})
        "굴림" | "gulim" | "굴림체" | "gulimche" | "돋움" | "dotum" | "돋움체" | "dotumche" => {
            Some(25.0)
        }
        // Windows NGULIM.TTF (EBLC 11..=25, DirectWrite 1-bit EBLC 실측)
        "새굴림" | "newgulim" => Some(25.0),
        // Windows 레거시 일본어/중국어 CJK 비트맵 내장 글꼴 (EBLC/gasp 실측)
        "msmincho" | "mspmincho" | "ｍｓ明朝" | "ｍｓｐ明朝" | "ms明朝" | "msp明朝" => {
            Some(48.0)
        }
        "msgothic" | "mspgothic" | "msuigothic" | "ｍｓゴシック" | "ｍｓｐゴシック"
        | "msゴシック" | "mspゴシック" => Some(22.0),
        "simsun" | "nsimsun" | "simsun-extb" | "宋体" | "新宋体" => Some(24.0),
        "mingliu" | "pmingliu" | "mingliu_hkscs" | "mingliu-extb" | "pmingliu-extb" | "細明體"
        | "新細明體" => Some(48.0),
        _ => None,
    }
}

/// 현재 Canvas2D 변환 행렬(`ctm = [a, b, c, d]`, 글자 로컬 scale 적용 전)에서
/// 내장 1-bit 비트맵을 건너뛰기 위한 로컬 수평 전단값(`ctx.transform(sx, 0, skew, sy, 0, 0)`)을 계산한다.
///
/// 대상 글꼴이 아니거나, 물리 크기가 내장 비트맵 구간을 이미 벗어났거나,
/// 이미 회전/합성 기울임으로 축 비정렬 상태이면 `0.0`을 반환한다.
pub fn outline_bypass_skew_local(
    family_or_spec: &str,
    font_size: f64,
    ctm: [f64; 4],
    extra_scale_y: f64,
    already_skewed: bool,
) -> f64 {
    if already_skewed {
        return 0.0;
    }
    let Some(max_ppem) = embedded_bitmap_max_ppem(family_or_spec) else {
        return 0.0;
    };
    let [a, b, c, d] = ctm;
    if ![font_size, a, b, c, d, extra_scale_y]
        .iter()
        .all(|v| v.is_finite())
        || font_size <= 0.0
    {
        return 0.0;
    }
    let axis_aligned_0_180 = b.abs() < AXIS_ALIGNED_EPS && c.abs() < AXIS_ALIGNED_EPS;
    let axis_aligned_90_270 = a.abs() < AXIS_ALIGNED_EPS && d.abs() < AXIS_ALIGNED_EPS;
    if !axis_aligned_0_180 && !axis_aligned_90_270 {
        return 0.0;
    }
    let dev_scale_x = a.hypot(b);
    let dev_scale_y = c.hypot(d) * extra_scale_y.abs();
    if dev_scale_x <= 1e-6 || dev_scale_y <= 0.0 {
        return 0.0;
    }
    let effective_ppem = font_size * dev_scale_y;
    if effective_ppem > max_ppem + PPEM_GUARD {
        return 0.0;
    }
    TARGET_DEVICE_SHEAR / dev_scale_x
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_primary_family_from_descriptors_and_aliases() {
        assert_eq!(
            primary_family_from_font_spec("14.667px \"바탕\", \"Batang\", serif"),
            Some("바탕")
        );
        assert_eq!(
            primary_family_from_font_spec(
                "bold 14.667px '__rhwp_ttf__바탕', \"바탕\", \"Batang\", serif"
            ),
            Some("바탕")
        );
        assert_eq!(
            primary_family_from_font_spec("italic 12.000px 'RHWP Old Hangul', \"바탕\""),
            Some("RHWP Old Hangul")
        );
        assert_eq!(
            primary_family_from_font_spec("바탕, 한컴바탕"),
            Some("바탕")
        );
        assert_eq!(primary_family_from_font_spec("한컴바탕"), Some("한컴바탕"));
    }

    #[test]
    fn identifies_legacy_embedded_bitmap_families_and_excludes_modern_faces() {
        for name in [
            "바탕",
            "Batang",
            "바탕체",
            "BatangChe",
            "굴림",
            "Gulim",
            "굴림체",
            "GulimChe",
            "돋움",
            "Dotum",
            "돋움체",
            "DotumChe",
            "궁서",
            "Gungsuh",
            "궁서체",
            "GungsuhChe",
            "새굴림",
            "New Gulim",
            "MS Mincho",
            "MS Gothic",
            "SimSun",
        ] {
            assert!(
                embedded_bitmap_max_ppem(name).is_some(),
                "{name} must be recognized"
            );
        }
        // 현대 폰트 및 DirectWrite에서 EBLC 없이 선명하게 그려지는 휴먼명조는 제외한다.
        for excluded in [
            "맑은 고딕",
            "Malgun Gothic",
            "함초롬바탕",
            "한컴바탕",
            "휴먼명조",
            "HumanMyeongJo",
            "HY견명조",
            "KoPubWorld바탕체 Medium",
            "Noto Serif KR",
            "RHWP Old Hangul",
            "Arial",
        ] {
            assert_eq!(
                embedded_bitmap_max_ppem(excluded),
                None,
                "{excluded} must not trigger embedded-bitmap bypass"
            );
        }
    }

    #[test]
    fn produces_constant_device_shear_only_within_bitmap_range() {
        // 11pt 바탕(14.667px) @ DPR 1.25, 140% → scale=1.75, eff=25.67px (EBLC 구간)
        let skew_140 = outline_bypass_skew_local(
            "14.667px \"바탕\", \"Batang\"",
            14.667,
            [1.75, 0.0, 0.0, 1.75],
            1.0,
            false,
        );
        assert!((skew_140 * 1.75 - TARGET_DEVICE_SHEAR).abs() < 1e-12);

        // 11pt 바탕(14.667px) @ DPR 1.25, 150% → scale=1.875, eff=27.50px (이미 완전 벡터)
        let skew_150 = outline_bypass_skew_local(
            "14.667px \"바탕\", \"Batang\"",
            14.667,
            [1.875, 0.0, 0.0, 1.875],
            1.0,
            false,
        );
        assert_eq!(skew_150, 0.0);

        // 9pt 바탕(12px) @ DPR 1.50, 140% → scale=2.10, eff=25.20px (EBLC 구간)
        let skew_foot_140 = outline_bypass_skew_local(
            "12.000px \"바탕\", \"Batang\"",
            12.0,
            [2.10, 0.0, 0.0, 2.10],
            1.0,
            false,
        );
        assert!((skew_foot_140 * 2.10 - TARGET_DEVICE_SHEAR).abs() < 1e-12);

        // 9pt 바탕(12px) @ DPR 1.50, 150% → scale=2.25, eff=27.00px (경계 포함, 단차 0)
        let skew_foot_150 = outline_bypass_skew_local(
            "12.000px \"바탕\", \"Batang\"",
            12.0,
            [2.25, 0.0, 0.0, 2.25],
            1.0,
            false,
        );
        assert!((skew_foot_150 * 2.25 - TARGET_DEVICE_SHEAR).abs() < 1e-12);

        // 이미 합성 기울임이 적용됐거나 회전된 CTM에서는 추가 전단을 주지 않는다.
        assert_eq!(
            outline_bypass_skew_local("바탕", 14.667, [1.0, 0.0, 0.0, 1.0], 1.0, true),
            0.0
        );
        let angle = 15.0_f64.to_radians();
        assert_eq!(
            outline_bypass_skew_local(
                "바탕",
                14.667,
                [angle.cos(), angle.sin(), -angle.sin(), angle.cos()],
                1.0,
                false
            ),
            0.0
        );
        // 180도/90도 축 정렬 변환은 여전히 EBLC 대상이며 장치 전단 크기가 보존된다.
        let skew_180 =
            outline_bypass_skew_local("바탕", 14.667, [-1.4, 0.0, 0.0, -1.4], 1.0, false);
        assert!((skew_180 * 1.4 - TARGET_DEVICE_SHEAR).abs() < 1e-12);
        let skew_90 =
            outline_bypass_skew_local("바탕", 14.667, [0.0, 1.4, -1.4, 0.0], 1.0, false);
        assert!((skew_90 * 1.4 - TARGET_DEVICE_SHEAR).abs() < 1e-12);

        // paint_override가 한컴바탕으로 바꾼 경우 비적용
        assert_eq!(
            outline_bypass_skew_local("14.667px '한컴바탕'", 14.667, [1.0, 0.0, 0.0, 1.0], 1.0, false),
            0.0
        );
    }
}

