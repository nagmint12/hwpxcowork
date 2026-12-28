//! [hwpx-cowork] 2026-12-28 원문이 그대로인 문단의 구성을 다시 짓지 않는다.
//!
//! 되돌리기·개체 속성·필드 넣기는 바뀐 문단이 하나여도 문서(구역)의 문단을 모두 다시 구성했다(9,497문단에 0.36초).
//! 구성을 지을 때 읽은 것(문단 지문·스타일 세대·측정 환경·구역 탭 폭)의 표지를 구성에 적어 두고, 다시 지을 문단의 표지가 같으면 그 구성을 쓴다.
//! 표지는 지은 때의 원문에서 나오므로, 구성을 고치지 않고 원문만 바꾼 편집이 있었어도 낡은 구성을 고르지 않는다.
//! 개체·필드가 있는 문단(문단 밖 상태를 읽는다)과 실제 글꼴 측정 문맥이 있는 문서는 표지가 없어 늘 다시 짓는다.
use super::DocumentCore;
use crate::renderer::composer::cell_compose_memo::{paragraph_fingerprint, FingerprintScope};
use crate::renderer::composer::{compose_paragraph_with_horizontal_shaping, ComposedParagraph, ComposedSource};

impl DocumentCore {
    /// 이 구역의 구성이 문단 밖에서 읽는 것의 표지. `None` 이면 구성을 다시 쓰지 않는다.
    fn compose_environment(&self, section: usize) -> Option<u64> {
        use std::hash::{Hash, Hasher};
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let resume = &self.typeset_resume;
        if resume.disabled.get()
            || resume.verify.get()
            || self.styles.kerning_measurement_context.is_some()
            || self.styles.horizontal_shaping_context.is_some()
        {
            return None;
        }
        if resume.compose_generation.get() == 0 {
            resume.compose_generation.set(NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        }
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        resume.compose_generation.get().hash(&mut hasher);
        self.layout_environment_stamp().hash(&mut hasher);
        self.document.sections[section].section_def.default_tab_spacing.hash(&mut hasher);
        Some(hasher.finish())
    }

    /// 문단 하나를 구성하고 표지를 적는다. 구역 탭 폭은 부르는 쪽이 걸어 둔다.
    pub(crate) fn compose_noted(&self, section: usize, para: usize) -> ComposedParagraph {
        let paragraph = &self.document.sections[section].paragraphs[para];
        let mut composed = compose_paragraph_with_horizontal_shaping(paragraph, &self.styles);
        composed.source = compose_source(self.compose_environment(section), paragraph);
        composed
    }

    /// 저장 줄의 세로 자리만 옮긴 문단들(쪽·단 나누기 뒤의 문단)을 다시 구성한다. 구성의 표지(`FingerprintScope::Composition`)는 그 세로 자리를
    /// 넣지 않으므로, 지은 때의 표지가 지금 원문의 표지와 같으면 구성도 같다 — 다시 짓지 않고 `recompose_paragraph` 와 같은 표시만 남긴다.
    /// 쪽 나누기 하나에 뒤 문단 9,490개를 다시 지어 0.45초가 들었다.
    pub(crate) fn recompose_shifted(&mut self, section: usize, paragraphs: impl IntoIterator<Item = usize>) {
        let environment = self.compose_environment(section);
        for para in paragraphs {
            let source = compose_source(environment, &self.document.sections[section].paragraphs[para]);
            if source.0.is_some() && self.composed[section][para].source == source {
                self.invalidate_page_tree_cache();
                self.note_paragraph_recomposed(section, para);
            } else {
                self.recompose_paragraph(section, para);
            }
        }
    }

    /// 구역의 `from` 번 문단부터 끝까지의 구성. `before` 는 고치기 전 같은 자리부터의 구성이다 — 문단이 늘거나 줄었으면 뒤에서 센 자리도 본다.
    pub(crate) fn compose_reusing(&self, section: usize, from: usize, before: Vec<ComposedParagraph>) -> Vec<ComposedParagraph> {
        let owner = &self.document.sections[section];
        let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
        let environment = self.compose_environment(section);
        let paragraphs = &owner.paragraphs[from..];
        let (count, was) = (paragraphs.len(), before.len());
        let mut before: Vec<Option<ComposedParagraph>> = before.into_iter().map(Some).collect();
        let mut out = Vec::with_capacity(count);
        for (index, paragraph) in paragraphs.iter().enumerate() {
            let source = compose_source(environment, paragraph);
            let kept = source.0.and_then(|_| {
                [Some(index), (index + was).checked_sub(count)]
                    .into_iter()
                    .flatten()
                    .find(|&at| before.get(at).and_then(Option::as_ref).is_some_and(|old| old.source == source))
            });
            out.push(match kept.and_then(|at| before[at].take()) {
                Some(composed) => composed,
                None => ComposedParagraph { source, ..compose_paragraph_with_horizontal_shaping(paragraph, &self.styles) },
            });
        }
        out
    }
}

fn compose_source(environment: Option<u64>, paragraph: &crate::model::paragraph::Paragraph) -> ComposedSource {
    ComposedSource(environment.and_then(|environment| {
        paragraph_fingerprint(paragraph, FingerprintScope::Composition).map(|(a, b)| (a, b, environment))
    }))
}
