//! [hwpx-cowork] 2026-11-28 줄 조각 K3a(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 조각 몫
//! (저장 줄 받기·대조 보고 — `resolve_stored_line_segs_in_frame*`·`stored_rows_reproduce_frame_expectation*`.
//! 모듈 자리는 `composer::line_breaking::piece_stored`(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 몸통의 `super::`(composer)→`super::super::` 로만 적었다. 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

// [hwpx-cowork] 2026-11-28 단 K3d( — 결과 그대로): `line_breaking.rs` 머리에서 옮긴 꼴 — StoredRowResolution, StoredRowMissPolicy.
/// How the frame resolved a paragraph's stored rows.
///
/// Stored rows are a cache of a prior frame computation. Reuse is therefore
/// allowed only after the current frame reproduces their physical-row key:
/// interval count plus exact `column_start`/`segment_width` for every slot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum StoredRowResolution {
    /// The current frame admitted every stored physical row exactly.
    ///
    /// This is the right answer rather than a placeholder, and the reason is
    /// worth stating because "the frame owns both routes" makes it sound wrong.
    /// The frame is licensed to write two lanes, and on this arm neither one
    /// has anything to say:
    ///
    /// - **Geometry** (`column_start`, `segment_width`). Publishing is a no-op
    ///   by construction: exact equality is the admission test.
    /// - **Row metrics** (`line_height`, `baseline_distance`, `line_spacing`).
    ///   Deliberately not published:'s accept-arm write-back is not
    ///   implemented. [`LayoutFrame::try_admit_stored_rows`] records the
    ///   measurement that settled it — publishing them took the suite from
    ///   5983 passed / 2 failed to 5979 / 6.
    ///
    /// So the stored partition may stand only after the frame has checked it.
    Stored,
    /// The stored rows were stale or their physical-row key did not match the
    /// current frame, so strict reflow carved replacement rows. The rows live in
    /// the frame; take them with `project_line_segs()`.
    Reflowed,
}

/// What a caller may conclude from an exact stored-row geometry miss.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StoredRowMissPolicy {
    /// The caller knows its Frame inputs are current and may publish fresh rows.
    Reflow,
    /// Imported geometry is not derivable from this Frame. A dirty text/style
    /// partition still reflows; a clean geometry miss stays with its source owner.
    UnmodelledUnlessStale,
}

/// Resolve a paragraph's stored rows through the caller's frame.
///
/// The stored records are a cache, not frame inputs. The frame always computes
/// the physical-row key `(count, column_start, segment_width)` first and admits
/// the cache only on exact equality. Staleness is an additional invalidator: a
/// geometrically matching record that describes obsolete text is still rebuilt.
pub(crate) fn resolve_stored_line_segs_in_frame(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    legacy_hwp3_stored_geometry: bool,
    miss_policy: StoredRowMissPolicy,
    stale: bool,
    // [#6175] 같은 세로 band의 용지/쪽 기준 어울림 개체 증거(HWPUNIT).
    // 저장 행의 결손 폭과 세로 위치가 함께 맞으면 좁음의 출처가 외부 기하다.
    float_carve_evidence: &[crate::renderer::float_placement::FloatCarveEvidence],
    known_square_band: bool,
) -> Option<StoredRowResolution> {
    match resolve_stored_line_segs_in_frame_with_storage(
        para,
        frame,
        styles,
        dpi,
        legacy_hwp3_stored_geometry,
        miss_policy,
        stale,
        float_carve_evidence,
        known_square_band,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn resolve_stored_line_segs_in_frame_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    legacy_hwp3_stored_geometry: bool,
    miss_policy: StoredRowMissPolicy,
    stale: bool,
    // [#6175] 같은 세로 band의 용지/쪽 기준 어울림 개체 증거(HWPUNIT).
    // 저장 행의 결손 폭과 세로 위치가 함께 맞으면 좁음의 출처가 외부 기하다.
    float_carve_evidence: &[crate::renderer::float_placement::FloatCarveEvidence],
    known_square_band: bool,
    storage: &S,
) -> Result<Option<StoredRowResolution>, S::Error> {
    let rollback = if S::UNBOUNDED {
        None
    } else {
        Some(frame.try_append_checkpoint(storage)?)
    };
    let resolved = (|| -> Result<Option<StoredRowResolution>, S::Error> {
        Ok({
            // [#6102] 폭-중립 float 표 host 는 본문 프레임 게이트가 이미 통과시킨
            // 문단이다 — picture-band 게이트만으로 사양하면 저장 textpos 의
            // admission 검증이 통째로 빠져 결재문서본문 계열의 첫 줄이 우단 밖으로
            // 넘친다(36360328 +75px, 한글 2020 은 재래핑). 단, 이 계보는 **stale
            // (물리 위반) 증거가 있을 때만** 개입한다 — 증거 없이 admission 불일치
            // 만으로 재래핑하면 종전 무소유였던 float-host 문단의 확정 핀이 흔들린다.
            // 저장 줄이 아예 없으면 보호할 저장 기하가 없다. 폭-중립 표 호스트도
            // 아래 NO_LS fill로 보내 현재 frame의 줄 경계를 계산한다 .
            // [#7160] 글자처럼 취급 표 host 도 같은 축이다 — 저장 줄이 없으면 아래 NO_LS fill 이
            // 유일한 소유자이고, `inline_control_size_hwp` 가 그 표의 폭을 인라인 토큰으로 계상한다.
            // 거절하면 45자 합성 줄이 그대로 남아 표가 자기 줄을 못 얻는다(distribution_doc 3쪽).
            let tac_table_host_fill = para.line_segs.is_empty()
                && (supports_tac_table_band_frame_controls(para)
                    || supports_overlay_table_frame_controls(para)
                    || supports_overlay_shape_frame_controls(para));
            if !supports_picture_band_frame_controls(para)
                && !tac_table_host_fill
                && !no_ls_inline_picture_host_fill(para)
                && !(para.line_segs.is_empty() && supports_inline_form_frame_controls(para))
            {
                if !supports_cached_body_frame_controls(para)
                    || (!stale && !para.line_segs.is_empty())
                {
                    return Ok(None);
                }
            }

            // NO_LS: there is no stored record to compare, so this is the rebuild case
            // outright and belongs to the frame's fill. The fill tokenizes through
            // `para.char_shapes`, which is the char-shape re-splitting #2632 needed —
            // a mixed-char-shape paragraph must measure the way it renders.
            if para.line_segs.is_empty() {
                return Ok(layout_paragraph_in_frame_with_storage(
                    para, frame, styles, dpi, storage,
                )?
                .map(|_| StoredRowResolution::Reflowed));
            }

            // HWP3-lineage stored rows use a legacy horizontal-origin lane that the
            // common ParaShape does not carry. The first sample16 mismatch is a
            // non-stale row stored at 2500..50024 while the common style resolves a
            // 5000..50024 Frame (margin 5000, hanging indent -2500). HWP3→HWP5 keeps
            // that stored origin too (#1892 round-trip: stored 0..42520 versus Frame
            // 1200..42520), so provenance — not the current container — owns the gate.
            // This is not a cache-key mismatch the common Frame can repair; it lacks
            // jurisdiction. Edited/stale text still takes the fresh fill below, and
            // NO_LS already took the Frame-owned branch above.
            if legacy_hwp3_stored_geometry && !stale {
                return Ok(None);
            }

            // 한 프레임은 다른 단·쪽의 시작을 소유하지 않는다. 저장 분할이 유효한
            // 문단의 전체 사다리를 이 프레임의 캐시와 비교해 거절한 뒤 다시 채우면,
            // 원래 단 경계와 후속 문단의 원점까지 사라진다. 편집·명시적 stale 경로는
            // 현재 프레임의 재조판 계약을 유지한다.
            if !stale
                && !para.stored_text_partition_is_dirty()
                && super::super::stored_row_fragments::crosses_physical_frame(para)
            {
                return Ok(None);
            }

            // #4755 recomputes a FIRST..LAST split row as one physical row, and the
            // picture-band frame does exactly that because it holds the exclusion that
            // split it. A frame with no exclusions cannot: it carves one full-width
            // interval, so reflowing a split row there flattens it and destroys the
            // stored fragment geometry (#4690 `30098` p3 pi=48 stores `0..3402` and
            // `45305..48188` around a float; a full-width recompute loses the right
            // fragment entirely).
            //
            // An exclusion need not split one physical row into multiple slots. It can
            // leave one narrowed slot for several rows and then end, returning later
            // rows to the full frame width. #4090 pi=45 is exactly that shape: six
            // `0+26319` rows beside a Square table, followed by one `0+48188` row below
            // it. Different single-slot row extents therefore prove the same missing
            // per-band geometry as FIRST..LAST splitting. That is a limit of
            // jurisdiction, not a comparison tolerance — the frame declines rather
            // than claiming rows whose geometry it cannot compute, and the paragraph
            // stays with its established owner.
            //
            // This guard is live and load-bearing: it keeps cache admission and strict
            // reflow from flattening a split row when this frame lacks the exclusion
            // geometry that originally produced it. The multi-slot comparison becomes
            // live when a caller supplies those exclusions.
            if !frame.models_exclusions()
                && stored_rows_require_external_geometry(
                    para,
                    frame,
                    float_carve_evidence,
                    known_square_band,
                )
            {
                return Ok(None);
            }

            // 수식 대체 폭이 달라진 곳부터만 채운다. 앞행은 같은 프레임의 수용 검사와
            // 저장 줄 출처를 통과해야 하며, 실패하면 이 부분 경로는 결과를 남기지 않는다.
            if let Some(start_row) = remeasured_equation_start_row(para) {
                let checkpoint = frame.try_append_checkpoint(storage)?;
                if !para.stored_text_partition_is_dirty()
                    && !stored_rows_require_external_geometry(
                        para,
                        frame,
                        float_carve_evidence,
                        known_square_band,
                    )
                    && (start_row == 0
                        || frame.try_admit_stored_rows_with_storage(
                            &para.line_segs[..start_row],
                            |row| stored_row_metrics(para, styles, dpi, row),
                            storage,
                        )?)
                {
                    let (start_char, _) = super::super::utf16_range_to_text_range(
                        &para.char_offsets,
                        para.line_seg_text_start(start_row),
                        u32::MAX,
                        para.text.chars().count(),
                    );
                    if try_layout_paragraph_in_frame_impl(
                        para,
                        frame,
                        styles,
                        dpi,
                        true,
                        start_char,
                        FramePurpose::Body,
                        storage,
                    )?
                    .is_some()
                    {
                        return Ok(Some(StoredRowResolution::Reflowed));
                    }
                }
                frame.restore_owned_append_checkpoint(checkpoint);
                return Ok(None);
            }

            let entry_checkpoint = frame.try_append_checkpoint(storage)?;
            let cache_geometry_matches = stored_rows_reproduce_frame_expectation_with_storage(
                para, frame, styles, dpi, storage,
            )?;
            if cache_geometry_matches && !stale {
                return Ok(Some(StoredRowResolution::Stored));
            }

            // Admission commits recomputed rows into the frame. A stale cache must not
            // leave those rows behind before the fresh fill starts. Rejection already
            // restores internally, so this is deliberately idempotent on that arm.
            frame.restore_owned_append_checkpoint(entry_checkpoint);
            if !cache_geometry_matches
                && !stale
                && miss_policy == StoredRowMissPolicy::UnmodelledUnlessStale
            {
                return Ok(None);
            }
            if !cache_geometry_matches {
                report_stored_row_key_mismatch_with_storage(para, frame, styles, dpi, storage)?;
            }

            let mut reflow_input = storage.clone_paragraph(para)?;
            // A rejected row cannot remain the provenance template for fresh rows:
            // placement/empty flags describe the stored physical rows, not this
            // frame's newly carved projection.
            reflow_input.line_segs.clear();
            layout_paragraph_in_frame_with_storage(&reflow_input, frame, styles, dpi, storage)?
                .map(|_| StoredRowResolution::Reflowed)
        })
    })();
    if resolved.is_err() {
        if let Some(checkpoint) = rollback {
            frame.restore_owned_append_checkpoint(checkpoint);
        }
    }
    resolved
}

/// [#6175] 저장 행의 결손 폭이 어울림 개체의 흐름 폭과 같다고 볼 허용 오차(HWPUNIT).
///
/// 개체와 본문 사이의 간격(한컴이 넣는 여백)이 이 안에 든다 — 156655489 실측 284,
/// 156647303 실측 도 같은 자릿수다. 1200HU ≈ 16px 로, 글자 한 칸(약 1000HU)보다
/// 크지 않게 잡아 서로 다른 폭의 개체를 우연히 맞추지 않는다.
pub(super) const FLOAT_CARVE_MATCH_TOLERANCE_HU: i32 = 1200;

/// A one-unit layout quantum is enough to distinguish a real narrowed lane
/// from a full-width row after integer projection. Keep this local to stored
/// row provenance rather than exposing layout-frame internals.
pub(super) const UNIFORM_INSET_MIN_DELTA_HU: i32 = 4;

/// Whether the frame's own carve reproduces every stored row —'s
/// `(count, horzpos, horzsize)` cache key, computed before reuse.
///
/// Takes the frame by `&mut` and leaves an admitted paragraph's rows committed
/// in it, because that is what makes the answer checkable — a caller that wants
/// the frame's version of an admitted paragraph can `project_line_segs()` it.
/// A rejection restores the entry checkpoint, so the frame is exactly as it was
/// handed in.
///
/// **One reachability limit, stated rather than implied.** The multi-slot
/// FIRST..LAST comparison inside `try_admit_stored_rows` has no production
/// caller and cannot acquire one until float exclusions are wired through:
/// `ParagraphBox::frame` builds every body frame with an empty exclusion list,
/// so `models_exclusions()` is false at the only production call site and the
/// guard above turns split rows away before the comparison sees them. The
/// picture-band frame does hold exclusions, but it clears `line_segs` and
/// reflows rather than comparing. Until a float set reaches a body frame, the
/// multi-slot path is exercised by unit tests only.
pub(crate) fn stored_rows_reproduce_frame_expectation(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> bool {
    match stored_rows_reproduce_frame_expectation_with_storage(
        para,
        frame,
        styles,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn stored_rows_reproduce_frame_expectation_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<bool, S::Error> {
    Ok({
        frame.try_admit_stored_rows_with_storage(
            &para.line_segs,
            |row| stored_row_metrics(para, styles, dpi, row),
            storage,
        )?
    })
}

/// Report a cache-key mismatch already found by the production admission gate.
///
/// Off unless `RHWP_DIAG_STORED_ROW_KEY` is set, so the production path pays
/// one `var_os` and no allocation. Probes a clone: a report must not be able to
/// move the frame it is reporting on.
pub(super) fn report_stored_row_key_mismatch(
    para: &Paragraph,
    frame: &LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
) {
    match report_stored_row_key_mismatch_with_storage(
        para,
        frame,
        styles,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn report_stored_row_key_mismatch_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    frame: &LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    let _: () = {
        if std::env::var_os("RHWP_DIAG_STORED_ROW_KEY").is_none() {
            return Ok(());
        }
        let mut probe = crate::storage::try_clone(frame, storage)?;
        if !stored_rows_reproduce_frame_expectation_with_storage(
            para, &mut probe, styles, dpi, storage,
        )? {
            eprintln!(
                "DIAG_STORED_ROW_KEY mismatch rows={} stored=[{}]",
                para.line_segs.len(),
                {
                    let mut entries = storage.vec(para.line_segs.len())?;
                    for segment in &para.line_segs {
                        entries.push(storage.display(&format_args!(
                            "{}+{}",
                            segment.column_start, segment.segment_width
                        ))?);
                    }
                    storage.join(&entries, " ")?
                },
            );
        }
    };
    Ok(())
}

/// [hwpx-cowork] 2026-11-28 줄 조각 K5k(구조 정리 1단계 — 결과 그대로 K5: 저장 줄 승인 들머리 —
/// 단 채우기 쪽이 부를 이름(저장 줄이 새로 깎은 조각과 맞는지). = [`crate::renderer::line_pieces::approve_stored_rows`].
/// 감싸기만, 부르는 자리(`typeset/controls/object_place.rs`) 바꾸기는 K5p(단).
/// [hwpx-cowork] 2026-11-29 K9d(n40 위): `carved` = 계획이 줄마다 배제로 깎였는가. 깎이지 않았으면 줄의 후보가 y 와 무관하므로
/// 저장 줄 n 을 그 후보와 견준다(`approve_stored_rows_uncarved` — 우리 글 나눔의 줄 수와 관계없이).
#[allow(dead_code)]
pub(crate) fn recut_stored_line(stored: &[LineSeg], planned: &[LineSeg], carved: bool) -> Option<Vec<LineSeg>> {
    if carved {
        crate::renderer::line_pieces::approve_stored_rows(stored, planned)
    } else {
        crate::renderer::line_pieces::approve_stored_rows_uncarved(stored, planned)
    }
}
