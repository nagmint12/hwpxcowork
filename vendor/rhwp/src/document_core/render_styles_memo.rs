//! [hwpx-cowork] 2026-12-28 줄을 다시 나누는 편집이 쓰는 해소(`resolve_render_styles`)의 기억.
//!
//! 모양 표를 푸는 데는 문서 전체의 글을 훑는 일(공백 쓰임)이 들어 있어 1,002쪽 문서에서 한 번에 16~20ms 가 든다.
//! 칸마다·문단마다 부르는 편집('모두 바꾸기'의 바꾼 칸마다 두 번)은 모양 표가 그대로인데도 매번 새로 풀었다.
//! 푸는 데 들어가는 입력을 모두 값으로 견주어 하나도 바뀌지 않았으면 앞서 푼 것을 나눠 쓴다. 개수나 세대로 어림하지 않는다 —
//! 모양 정의는 여러 명령이 제자리에서도 고친다.

use std::cell::{Cell, RefCell};
use std::sync::Arc;

use super::host_font_environment::HostFontEnvironment;
use super::DocumentCore;
use crate::model::compatibility::DocumentCompatibility;
use crate::model::document::Document;
use crate::model::provenance::{LayoutCompatibilityProfile, SourceProvenance};
use crate::model::style::{BorderFill, Bullet, CharShape, Font, Numbering, ParaShape, Style, TabDef};
use crate::renderer::font_environment::FontEnvironment;
use crate::renderer::layout_memo::MemoStats;
use crate::renderer::native_pua_fonts::NativePuaFonts;
use crate::renderer::style_resolver::{ResolvedStyleSet, SpaceStyleUsage};

/// 해소가 읽는 문서 정의의 사본. `DocInfo` 에서 해소가 읽지 않는 것(그림 목록·원본 바이트)은 뺀다.
struct Inputs {
    char_shapes: Vec<CharShape>,
    para_shapes: Vec<ParaShape>,
    tab_defs: Vec<TabDef>,
    border_fills: Vec<BorderFill>,
    font_faces: Vec<Vec<Font>>,
    numberings: Vec<Numbering>,
    bullets: Vec<Bullet>,
    styles: Vec<Style>,
    compatibility: DocumentCompatibility,
    head_tail: Option<String>, // 금칙 글자 목록(`ForbiddenWords::of`)
    provenance: SourceProvenance,
    document_profile: LayoutCompatibilityProfile,
    profile: LayoutCompatibilityProfile,
    dpi: u64,
    hangul2024: bool,
    // `resolved_font_environment` 는 이 둘과 글자 모양·글꼴 목록으로 정해진다(부를 때마다 글자 모양을 모두 훑어 직접 견주지 않는다).
    font_environment: Option<FontEnvironment>,
    host_font_environment: Option<HostFontEnvironment>,
    native_fonts: Arc<NativePuaFonts>,
}

impl Inputs {
    fn of(core: &DocumentCore) -> Self {
        let info = &core.document.doc_info;
        Self {
            char_shapes: info.char_shapes.clone(),
            para_shapes: info.para_shapes.clone(),
            tab_defs: info.tab_defs.clone(),
            border_fills: info.border_fills.clone(),
            font_faces: info.font_faces.clone(),
            numberings: info.numberings.clone(),
            bullets: info.bullets.clone(),
            styles: info.styles.clone(),
            compatibility: info.compatibility,
            head_tail: info.hwpx_head_tail.clone(),
            provenance: core.document.provenance,
            document_profile: core.document.layout_profile(),
            profile: core.effective_layout_profile(),
            dpi: core.dpi.to_bits(),
            hangul2024: core.hangul2024_compat,
            font_environment: core.font_environment.clone(),
            host_font_environment: core.host_font_environment.clone(),
            native_fonts: Arc::clone(&core.native_pua_fonts),
        }
    }

    fn hold(&self, core: &DocumentCore) -> bool {
        let info = &core.document.doc_info;
        self.char_shapes == info.char_shapes
            && self.para_shapes == info.para_shapes
            && self.tab_defs == info.tab_defs
            && self.border_fills == info.border_fills
            && self.font_faces == info.font_faces
            && self.numberings == info.numberings
            && self.bullets == info.bullets
            && self.styles == info.styles
            && self.compatibility == info.compatibility
            && self.head_tail == info.hwpx_head_tail
            && self.provenance == core.document.provenance
            && self.dpi == core.dpi.to_bits()
            && self.hangul2024 == core.hangul2024_compat
            && Arc::ptr_eq(&self.native_fonts, &core.native_pua_fonts)
            && self.document_profile == core.document.layout_profile()
            && self.profile == core.effective_layout_profile()
            && self.font_environment == core.font_environment
            && self.host_font_environment == core.host_font_environment
    }
}

struct Entry {
    inputs: Inputs,
    /// 공백 쓰임이 값을 바꿀 수 있는 글자 모양과, 풀 때의 판정(`SpaceStyleUsage::body_only`).
    spaces: (Vec<u32>, Vec<bool>),
    styles: Arc<ResolvedStyleSet>,
}

#[derive(Default)]
pub(crate) struct RenderStylesMemo {
    entry: RefCell<Option<Entry>>,
    verify: Cell<bool>,
    stats: RefCell<MemoStats>,
}

impl RenderStylesMemo {
    pub(crate) fn set_verify(&self, enabled: bool) {
        self.verify.set(enabled);
    }

    pub(crate) fn stats(&self) -> MemoStats {
        self.stats.borrow().clone()
    }

    fn find(&self, core: &DocumentCore) -> Option<Arc<ResolvedStyleSet>> {
        let entry = self.entry.borrow();
        let entry = entry.as_ref().filter(|entry| entry.inputs.hold(core))?;
        let (ids, body_only) = &entry.spaces;
        (SpaceStyleUsage::body_only(&core.document, ids) == *body_only).then(|| Arc::clone(&entry.styles))
    }
}

/// 공백 쓰임을 읽는 글자 모양의 후보 — 해소의 조건(`try_resolve_styles_with_space_usage`)에서 글꼴 이름을 뺀 넓은 쪽.
fn space_candidates(document: &Document, styles: &ResolvedStyleSet) -> Vec<u32> {
    if !document.layout_profile().hwpx_stored_layout() {
        return Vec::new();
    }
    let large = |style: &crate::renderer::style_resolver::ResolvedCharStyle| style.font_size >= 56.0 / 3.0 - 0.01;
    (0u32..).zip(&styles.char_styles).filter(|(_, style)| large(style)).map(|(id, _)| id).collect()
}

impl DocumentCore {
    /// 지금 문서로 푼 스타일. `resolve_render_styles` 와 값이 같고, 입력이 그대로면 앞서 푼 것을 나눠 쓴다.
    /// 공백 쓰임 표(`space_usage`)만은 풀 때의 것이다 — 줄 나눔은 읽지 않는다(문서의 스타일로 삼을 때는 `rebuild_resolved_styles`).
    pub(crate) fn shared_render_styles(&self) -> Arc<ResolvedStyleSet> {
        let memo = &self.render_styles_memo;
        if let Some(styles) = memo.find(self) {
            memo.stats.borrow_mut().hits += 1;
            if !memo.verify.get() {
                return styles;
            }
            let fresh = self.resolve_render_styles();
            let same = fresh.keeps_layout_of(&styles) && styles.keeps_layout_of(&fresh);
            let mut stats = memo.stats.borrow_mut();
            stats.verify_checks += 1;
            if !same {
                stats.verify_mismatches += 1;
                stats.first_mismatch.get_or_insert_with(|| "render styles".to_string());
            }
            return Arc::new(fresh);
        }
        let styles = Arc::new(self.resolve_render_styles());
        let ids = space_candidates(&self.document, &styles);
        let body_only = SpaceStyleUsage::body_only(&self.document, &ids);
        *memo.entry.borrow_mut() =
            Some(Entry { inputs: Inputs::of(self), spaces: (ids, body_only), styles: Arc::clone(&styles) });
        let mut stats = memo.stats.borrow_mut();
        stats.misses += 1;
        stats.entries = 1;
        styles
    }
}
