//! [hwpx-cowork] 2026-12-28 저장된 표현 속성으로 그리는 구형 누적 가로막대형 차트.
//!
//! 정답은 한/글 2022 PDF 다 — 문서 issue8759 51쪽(100% 누적)과 시험지 `x13_pie` 의 가로막대 사례.
//! 계열의 저장된 자리(`order`)가 모두 같으면 한 막대에 쌓고, 쌓는 차례는 `stack_order` 가 정한다(작은 것이 축에
//! 붙는다). 범주는 위에서 아래로 선다. 나란히 놓는 가로막대와 눈금을 파일에 적지 않은 보통 축은 옛 자료만
//! 든 실제 문서가 없어 재지 못했다 — `None` 을 돌려준다.

use std::fmt::Write;

use super::legacy_column_layout::{inset, plot_area, tick_sides, title_slot};
use super::legacy_column_renderer::{frame_and_title, legend_items, line, plain, supported};
use super::legacy_legend_layout::LegendLayout;
use super::legacy_presentation::Presentation;
use super::svg_renderer::{escape_xml_text, font_attributes, format_axis_value, series_fill};
use super::OleChart;

const HORIZONTAL_BAR: usize = 11;

pub(super) fn render(
    chart: &OleChart,
    p: &Presentation,
    [width, height]: [f64; 2],
    dpi: f64,
) -> Option<String> {
    let order = p.series.first()?.order;
    if p.chart_type != HORIZONTAL_BAR
        || ![width, height, dpi]
            .iter()
            .all(|v| v.is_finite() && *v > 0.0)
        || chart.categories.is_empty()
        || chart.series.len() != p.series.len()
        || p.series.iter().any(|s| s.secondary || s.order != order)
        || !p.plot_section.visible
        || !supported(p.backdrop.as_ref())
        || p.axis_styles.iter().any(|s| s.minor_grid.enabled)
    {
        return None;
    }
    let unit = dpi / 1440.0;
    let category = p.labels[0].as_ref().filter(|label| plain(&label.font))?;
    let value = p.labels[1].as_ref().filter(|label| plain(&label.font))?;
    let (category_axis, value_axis) = (p.axis_styles[0], p.axis_styles[1]);
    let (title_center, reserved_top) = title_slot(p, width, dpi)?;
    let legend = match p.legend_font.as_ref() {
        Some(font) => {
            let pad = inset(p.legend_section.as_ref()?);
            Some(LegendLayout::new(p, font, width, height, dpi, pad)?)
        }
        None => None,
    };
    let area = plot_area(p, [width, height], reserved_top, legend.as_ref(), dpi)?;

    // 축과 글 사이의 틈은 저장된 글 자리에서 온다 — 범주는 축의 왼쪽, 값은 축의 아래.
    let size = |label: &super::legacy_presentation::Text, axis: usize| {
        f64::from(label.metrics.extent[axis]) * unit
    };
    let category_gap = -f64::from(category.metrics.paint_rect[2]) * unit;
    let value_gap = -f64::from(value.metrics.paint_rect[3]) * unit;
    if category_gap < 0.0 || value_gap < 0.0 {
        return None;
    }
    let mut plot = area;
    if category_axis.labels_visible {
        plot[0] += size(category, 0) + category_gap;
    }
    if value_axis.labels_visible {
        plot[2] -= size(value, 0) / 2.0;
        plot[3] -= size(value, 1) + value_gap;
    }
    let [left, top, right, bottom] = plot;
    if left >= right || top >= bottom {
        return None;
    }

    let mut svg = String::new();
    frame_and_title(&mut svg, p, [width, height], title_center, dpi);
    let axis = p.axes[0];
    let position = |number: f64| {
        left + (number.clamp(axis.min, axis.max) - axis.min) / (axis.max - axis.min)
            * (right - left)
    };
    let value_attrs = font_attributes(Some(&value.font), dpi, "");
    let (inside, outside) = tick_sides(value_axis.tick_style, value_axis.tick_length * unit)?;
    for i in 0..=axis.divisions {
        let number =
            axis.min + (axis.max - axis.min) * f64::from(i) / f64::from(axis.divisions);
        let x = position(number);
        line(&mut svg, [x, top, x, bottom], value_axis.major_grid, unit);
        line(
            &mut svg,
            [x, bottom - inside, x, bottom + outside],
            value_axis.pen,
            unit,
        );
        if value_axis.labels_visible {
            let text = if value_axis.percent {
                format!("{number:.1}")
            } else {
                format_axis_value(number)
            };
            let y = bottom + value_gap + size(value, 1) / 2.0;
            let _ = write!(svg, "<text x=\"{x:.4}\" y=\"{y:.4}\" {value_attrs} text-anchor=\"middle\" dominant-baseline=\"central\">{text}</text>");
        }
    }
    line(&mut svg, [left, bottom, right, bottom], value_axis.pen, unit);
    line(&mut svg, [left, top, left, bottom], category_axis.pen, unit);

    let mut stack: Vec<usize> = (0..p.series.len()).collect();
    stack.sort_by_key(|&index| p.series[index].stack_order);
    let slot = (bottom - top) / chart.categories.len() as f64;
    let bar = slot / (1.0 + p.x_gap);
    let category_attrs = font_attributes(Some(&category.font), dpi, "");
    for (index, name) in chart.categories.iter().enumerate() {
        let middle = top + (index as f64 + 0.5) * slot;
        let number = |series: usize| {
            let value = chart.series[series].values.get(index).copied();
            value.filter(|v| v.is_finite()).unwrap_or(0.0).max(0.0)
        };
        let total: f64 = stack.iter().map(|&series| number(series)).sum();
        let scale = match value_axis.percent {
            true if total > 0.0 => 1.0 / total,
            true => 0.0,
            false => 1.0,
        };
        let mut from = 0.0;
        for &series in &stack {
            let to = from + number(series) * scale;
            let [x1, x2] = [position(from), position(to)];
            if x2 > x1 {
                let _ = write!(svg, "<rect x=\"{x1:.4}\" y=\"{:.4}\" width=\"{:.4}\" height=\"{bar:.4}\" fill=\"{}\"/>", middle - bar / 2.0, x2 - x1, series_fill(Some(p), series));
            }
            from = to;
        }
        if category_axis.labels_visible {
            let x = left - category_gap - size(category, 0) / 2.0;
            let _ = write!(svg, "<text x=\"{x:.4}\" y=\"{middle:.4}\" {category_attrs} text-anchor=\"middle\" dominant-baseline=\"central\">{}</text>", escape_xml_text(name));
        }
    }
    if let Some(legend) = legend {
        legend_items(&mut svg, p, &legend, dpi)?;
    }
    Some(svg)
}
