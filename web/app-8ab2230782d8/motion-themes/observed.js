// 열린 문서에서 새로 확정된 반영만 찾는다. 최초 목록·재접속·같은 알림의 반복은 재생하지 않는다.
export function createAppliedObserver() {
  let previous = null;
  const local = new Set();
  return {
    reset() { previous = null; },
    deciding(pids) {
      const decision = new Set(pids);
      local.add(decision);
      return () => local.delete(decision);
    },
    read(proposals) {
      const next = new Map();
      const applied = [];
      const deciding = new Set();
      for (const group of local) for (const pid of group) deciding.add(pid);
      for (const p of proposals) {
        if (p.status !== 'applied') continue;
        const stamp = p.appliedVersion || p.appliedAt || 'applied';
        next.set(p.pid, stamp);
        if (previous && previous.get(p.pid) !== stamp && !deciding.has(p.pid)) applied.push(p);
      }
      previous = next;
      return applied;
    },
  };
}
