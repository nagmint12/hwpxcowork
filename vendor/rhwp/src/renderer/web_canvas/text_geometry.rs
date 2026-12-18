//! Native와 같은 Print 기하 정책을 Canvas의 표준 래스터 힌트로 전달한다.
use wasm_bindgen::JsValue;
use web_sys::CanvasRenderingContext2d;

pub(super) fn configure(context: &CanvasRenderingContext2d, preserve_geometry: bool) {
    let property = JsValue::from_str("textRendering");
    if !js_sys::Reflect::has(context.as_ref(), &property).unwrap_or(false) {
        return;
    }
    let mode = if preserve_geometry {
        "geometricPrecision"
    } else {
        "auto"
    };
    let _ = js_sys::Reflect::set(context.as_ref(), &property, &JsValue::from_str(mode));
}

pub(super) fn fill_and_stroke(
    context: &CanvasRenderingContext2d,
    text: &str,
    x: f64,
    y: f64,
    align_subpixels: bool,
) {
    let draw = |x, y| {
        let _fill_result = context.fill_text(text, x, y);
        let _stroke_result = context.stroke_text(text, x, y);
    };
    if align_subpixels {
        if let Ok(m) = context.get_transform() {
            let (a, b) = (m.a(), m.b());
            if let Some((baseline_x, baseline_y)) = subpixel_baseline(a, b) {
                context.save();
                let transformed = context
                    .set_transform(
                        baseline_x,
                        baseline_y,
                        m.c(),
                        m.d(),
                        m.e() + a * x + m.c() * y,
                        m.f() + b * x + m.d() * y,
                    )
                    .is_ok();
                if transformed {
                    draw(0.0, 0.0);
                }
                context.restore();
                if transformed {
                    return;
                }
            }
        }
    }
    draw(x, y);
}

fn subpixel_baseline(x: f64, y: f64) -> Option<(f64, f64)> {
    // [hwpx-cowork] Skia quantizes the scaler matrix to 1/1024. For an axis-aligned
    // baseline it then rounds fill-mask positions perpendicular to that axis to whole
    // device pixels. The stroked outline keeps its fractional origin, which leaves a
    // second edge on thin strokes. One matrix step enables subpixel masks on both axes.
    // Apply it about each glyph's original device-space origin for both paint passes.
    const SCALER_STEP: f64 = 1.0 / 1024.0;
    let x_rounds_to_zero = x.abs() <= SCALER_STEP / 2.0;
    let y_rounds_to_zero = y.abs() <= SCALER_STEP / 2.0;
    match (x_rounds_to_zero, y_rounds_to_zero) {
        (false, true) => Some((x, SCALER_STEP.copysign(y))),
        (true, false) => Some((SCALER_STEP.copysign(x), y)),
        _ => None,
    }
}
