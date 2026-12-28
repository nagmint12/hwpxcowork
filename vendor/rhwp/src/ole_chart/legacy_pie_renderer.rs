//! [hwpx-cowork] 2026-12-28 저장된 표현 속성으로 그리는 구형 원형 차트.
//!
//! 정답은 한/글 2022 PDF 다 — 문서 issue8759 47~50쪽과, 같은 자료의 값·라벨 자리·칸 배치·틀 크기를 바꾼
//! 시험지 `x13_pie`(원 15개·라벨 51개). 그 실측이 덮는 범위 — 원 하나, 위에서 시작해 시계 방향 — 밖의 자료는
//! 그리지 않고 `None` 을 돌려준다.
//!
//! 한/글의 규칙
//! 1. 플롯 안쪽 상자의 위에서 범주 이름의 높이와 틈을 뺀 나머지가 원의 자리다.
//! 2. 바깥 라벨은 원에서 틈만큼 떨어진 점에 제 상자의 모서리(가까운 45° 방향)를 댄다.
//! 3. 반지름은 라벨 상자가 모두 원의 자리 안에 드는 가장 큰 값이다.
//! 4. 안쪽 라벨은 반지름의 0.6 자리에 가운데를 둔다.
//! 5. 범주 이름은 원과 라벨 묶음의 위끝에서 같은 틈만큼 위에 놓인다.

use std::f64::consts::{FRAC_PI_8, TAU};
use std::fmt::Write;

use super::legacy_column_layout::{inset, plot_area, title_slot};
use super::legacy_column_renderer::{frame_and_title, legend_items, plain, supported};
use super::legacy_legend_layout::LegendLayout;
use super::legacy_presentation::{Presentation, Text};
use super::svg_renderer::{escape_xml_text, font_attributes, series_fill};
use super::OleChart;

const PIE: usize = 14;
const LABEL_INSIDE: u16 = 5;
const LABEL_OUTSIDE: u16 = 6;
/// 원과 바깥 라벨 사이, 범주 이름과 그 아래 사이의 틈.
const GAP_TWIP: f64 = 145.0;
const INSIDE_RATIO: f64 = 0.6;
/// 라벨 줄의 걸음 = 글자 크기의 1.3배.
const LINE_PITCH: f64 = 1.3;

struct Label<'a> {
    text: &'a Text,
    outside: bool,
    /// 원 가운데에서 조각 가운데를 보는 방향(아래가 +).
    dir: [f64; 2],
    half: [f64; 2],
}

impl Label<'_> {
    /// 방향이 세로에 가까우면 가로 가운데, 가로에 가까우면 세로 가운데를 댄다(문턱 22.5°, 실측 18°와 23° 사이).
    fn side(&self, axis: usize) -> f64 {
        if self.dir[axis].abs() < FRAC_PI_8.sin() {
            0.0
        } else {
            self.dir[axis].signum()
        }
    }
    fn center(&self, radius: f64, gap: f64) -> [f64; 2] {
        [0, 1].map(|axis| {
            if self.outside {
                self.dir[axis] * (radius + gap) + self.side(axis) * self.half[axis]
            } else {
                self.dir[axis] * radius * INSIDE_RATIO
            }
        })
    }
    /// 이 라벨 상자가 자리(가운데에서의 반폭·반높이) 안에 드는 가장 큰 반지름.
    fn largest_radius(&self, room: [f64; 2], gap: f64) -> f64 {
        [0, 1]
            .into_iter()
            .filter(|&axis| self.outside && self.dir[axis].abs() > 1e-6)
            .map(|axis| {
                let reach = self.half[axis] * (1.0 + self.side(axis).abs());
                (room[axis] - reach) / self.dir[axis].abs() - gap
            })
            .fold(f64::INFINITY, f64::min)
    }
}

pub(super) fn render(
    chart: &OleChart,
    p: &Presentation,
    [width, height]: [f64; 2],
    dpi: f64,
) -> Option<String> {
    if p.chart_type != PIE
        || ![width, height, dpi]
            .iter()
            .all(|v| v.is_finite() && *v > 0.0)
        || chart.categories.len() != 1
        || chart.series.len() != p.series.len()
        || p.turns != [90.0, 90.0]
        || !p.plot_section.visible
        || !supported(p.backdrop.as_ref())
    {
        return None;
    }
    let values: Vec<f64> = chart
        .series
        .iter()
        .map(|series| series.values.first().copied().unwrap_or(0.0))
        .map(|value| if value.is_finite() { value.max(0.0) } else { 0.0 })
        .collect();
    let total: f64 = values.iter().sum();
    if total <= 0.0 {
        return None;
    }
    let unit = dpi / 1440.0;
    let gap = GAP_TWIP * unit;
    let (title_center, reserved_top) = title_slot(p, width, dpi)?;
    let legend = match p.legend_font.as_ref() {
        Some(font) => {
            let pad = inset(p.legend_section.as_ref()?);
            Some(LegendLayout::new(p, font, width, height, dpi, pad)?)
        }
        None => None,
    };
    let area = plot_area(p, [width, height], reserved_top, legend.as_ref(), dpi)?;

    let name = p.labels[0]
        .as_ref()
        .filter(|label| p.axis_styles[0].labels_visible && plain(&label.font));
    let name_height = name.map_or(0.0, |label| f64::from(label.metrics.extent[1]) * unit);
    let top = area[1] + if name.is_some() { name_height + gap } else { 0.0 };
    let room = [(area[2] - area[0]) / 2.0, (area[3] - top) / 2.0];
    let center = [(area[0] + area[2]) / 2.0, (top + area[3]) / 2.0];

    let mut turned = 0.0;
    let mut slices = Vec::with_capacity(values.len());
    let mut labels = Vec::new();
    for (series, value) in p.series.iter().zip(&values) {
        let span = value / total * TAU;
        slices.push([turned, turned + span]);
        let middle = turned + span / 2.0;
        turned += span;
        if let Some((Some(text), place @ (LABEL_INSIDE | LABEL_OUTSIDE))) = series.points.first() {
            labels.push(Label {
                text,
                outside: *place == LABEL_OUTSIDE,
                dir: [middle.sin(), -middle.cos()],
                half: [0, 1].map(|axis| f64::from(text.metrics.extent[axis]) * unit / 2.0),
            });
        }
    }
    let radius = labels
        .iter()
        .map(|label| label.largest_radius(room, gap))
        .fold(room[0].min(room[1]), f64::min);
    if radius <= 0.0 {
        return None;
    }

    let mut svg = String::new();
    frame_and_title(&mut svg, p, [width, height], title_center, dpi);
    let [cx, cy] = center;
    for (index, [from, to]) in slices.into_iter().enumerate() {
        let fill = series_fill(Some(p), index);
        if to - from >= TAU - 1e-9 {
            let _ = write!(svg, "<circle cx=\"{cx:.4}\" cy=\"{cy:.4}\" r=\"{radius:.4}\" fill=\"{fill}\"/>");
        } else if to > from {
            let [x1, x2] = [from, to].map(|turn| cx + radius * turn.sin());
            let [y1, y2] = [from, to].map(|turn| cy - radius * turn.cos());
            let large = u8::from(to - from > TAU / 2.0);
            let _ = write!(svg, "<path d=\"M{cx:.4} {cy:.4}L{x1:.4} {y1:.4}A{radius:.4} {radius:.4} 0 {large} 1 {x2:.4} {y2:.4}Z\" fill=\"{fill}\"/>");
        }
    }
    let mut highest = cy - radius;
    for label in &labels {
        let [dx, dy] = label.center(radius, gap);
        let box_top = cy + dy - label.half[1];
        highest = highest.min(box_top);
        let attrs = font_attributes(Some(&label.text.font), dpi, "");
        let pitch = label.text.font.size * LINE_PITCH * dpi / 72.0;
        for (index, line) in label.text.value.lines().enumerate() {
            let y = box_top + (index as f64 + 0.5) * pitch;
            let _ = write!(svg, "<text x=\"{:.4}\" y=\"{y:.4}\" {attrs} text-anchor=\"middle\" dominant-baseline=\"central\">{}</text>", cx + dx, escape_xml_text(line));
        }
    }
    if let Some(label) = name {
        let attrs = font_attributes(Some(&label.font), dpi, "");
        let y = highest - gap - name_height / 2.0;
        let _ = write!(svg, "<text x=\"{cx:.4}\" y=\"{y:.4}\" {attrs} text-anchor=\"middle\" dominant-baseline=\"central\">{}</text>", escape_xml_text(&chart.categories[0]));
    }
    if let Some(legend) = legend {
        legend_items(&mut svg, p, &legend, dpi)?;
    }
    Some(svg)
}
