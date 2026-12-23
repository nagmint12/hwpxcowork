// [hwpx-cowork] 2026-12-22 서버가 스스로 고르는 표·그림 제목·주석·단위 줄의 꼴 — 이 문서가 쓰는 기관 서식 예시와, AI 가 이미 정한 스타일을 모은다(입히는 곳·지키는 것은 engine/agency/object-look.js).
import { exampleObjectLook, openObjectStyles, OWN_OBJECT_STYLES } from '../engine/agency/object-look.js';
import { standardStyleSource } from '../engine/page-layout.js';
import { agencySkillOn } from './agency-flag.js';
import { EXAMPLE_RESOURCE } from './agency-example.js';

const live = (p) => p.status === 'pending' || p.status === 'applied';
const opsOf = (p) => (Array.isArray(p?.pageLayout?.ops) ? p.pageLayout.ops : []);

/**
 * AI(또는 사람)가 정한 스타일 — styles 의 define·update 로 이름을 적은 것, import 의 only 로 콕 집어 들인 것, 표준서식 들이기(import:'standard' — 네 스타일을 모두 표준서식으로 고른 것이다).
 * 아직 반영 전인 제안도 센다(값이 새 문서 틀과 같아도 정한 것이다)
 */
export function decidedObjectStyles(meta) {
  const out = new Set();
  for (const p of meta?.proposals || []) if (live(p)) for (const o of opsOf(p)) if (o?.op === 'styles') {
    if (o.import === 'standard') return new Set(OWN_OBJECT_STYLES);
    const only = Array.isArray(o.import?.only) ? o.import.only : [];
    for (const n of [...(o.define || []), ...(o.update || [])].map((d) => d?.name).concat(only)) { const name = String(n ?? '').trim(); if (OWN_OBJECT_STYLES.includes(name)) out.add(name); }
  }
  return out;
}

/** 이 문서가 쓰는 기관 서식 예시 후보 [{ aid, resource } | { archive }] — 같은 요청이 들인 것(표만 먼저 반영하는 때가 있어 아직 대기여도) → 문서에 지정한 것(묶음이 아직 첨부되지 않았으면 skill 의 묶음 — archive) → 앞선 요청이 들인 것 */
function exampleSources(service, ctx, p) {
  const brought = (list) => {
    for (const q of [...list].reverse()) for (const o of [...opsOf(q)].reverse()) {
      if (o?.op === 'styles' && o.import && typeof o.import === 'object' && o.import.attachment_id) return { aid: String(o.import.attachment_id), resource: o.import.resource ? String(o.import.resource) : EXAMPLE_RESOURCE };
      if (o?.op === 'skeleton' && o.attachment_id) return { aid: String(o.attachment_id), resource: EXAMPLE_RESOURCE };
    }
    return null;
  };
  const all = (ctx.meta.proposals || []).filter((q) => q !== p && live(q)); const done = all.filter((q) => q.status === 'applied');
  let aid = null; try { aid = service.chat?.assignedSkillAid?.(ctx.id) ?? null; } catch { aid = null; }
  return [p?.rid != null ? brought(all.filter((q) => q.rid === p.rid)) : null, aid ? { aid: String(aid), resource: EXAMPLE_RESOURCE } : { archive: () => service.chat?.assignedAgencyArchive?.(ctx.id)?.bytes }, brought(done)].filter(Boolean);
}

/** 반영하는 동안 doc.ownLook 에 두는 함수 — 처음 쓸 때 한 번만 셈한다. 기관 서식이 없거나 예시를 읽지 못하면 null(예전 그대로) */
export function ownObjectLook(service, ctx, p) {
  let memo;
  return () => {
    if (memo !== undefined) return memo;
    memo = null;
    if (!agencySkillOn()) return memo;
    const open = openObjectStyles(ctx.doc, standardStyleSource(ctx.doc), decidedObjectStyles(ctx.meta));
    if (!open.size) return memo;
    for (const s of exampleSources(service, ctx, p)) {
      let example = null;
      try {
        const bytes = s.archive?.(); if (s.archive && !bytes) continue;
        example = bytes ? service._skillDoc(bytes, EXAMPLE_RESOURCE, null, { readOnly: true }) : service._layoutDocument(ctx, s.aid, { op: 'styles', resource: s.resource }, { readOnly: true });
      } catch { continue; }
      if (!example?.agencyRoleStyles) continue;   // 일반 첨부는 예시가 아니다
      memo = { look: exampleObjectLook(example), open }; break;
    }
    return memo;
  };
}
