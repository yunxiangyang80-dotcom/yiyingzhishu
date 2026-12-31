// 旧作品省略连接点时沿用件心，显式引用必须有效。
export function inspectAssembly(entities, mounts, rootId) {
  const parts = new Map(entities.map(part => [part.id, part]));
  const incoming = new Map();
  const invalid = new Set();
  const cycles = new Set();
  const root = rootId ?? entities.find(e => !mounts.some(m => m.childId === e.id))?.id;
  const validPoint = (part, id) => id == null || part?.anchors?.some(a => a.id === id
    && Number.isFinite(a.lx) && Number.isFinite(a.ly));
  for (const m of mounts) {
    const child = parts.get(m.childId), parent = parts.get(m.parentId);
    if (!child || !parent || incoming.has(m.childId)
        || !validPoint(child, m.childAnchorId) || !validPoint(parent, m.parentAnchorId)
        || (m.lo != null && !Number.isFinite(m.lo)) || (m.hi != null && !Number.isFinite(m.hi))
        || (!m.rigid && (m.lo ?? -60) > (m.hi ?? 60))
        || (m.rel && ![m.rel.lx, m.rel.ly, m.rel.lrot].every(Number.isFinite))) {
      invalid.add(m.childId);
      if (parent) invalid.add(parent.id);
    }
    incoming.set(m.childId, m.parentId);
  }
  let base = root;
  const rootPath = new Set();
  while (incoming.has(base) && !rootPath.has(base)) {
    rootPath.add(base);
    base = incoming.get(base);
  }
  const disconnected = [];
  for (const { id } of entities) {
    const visited = new Set();
    let cursor = id;
    while (incoming.has(cursor) && !visited.has(cursor)) {
      visited.add(cursor);
      cursor = incoming.get(cursor);
    }
    if (visited.has(cursor)) {
      for (let at = cursor; !cycles.has(at); at = incoming.get(at)) cycles.add(at);
    } else if (cursor !== base && parts.has(cursor)) {
      disconnected.push(id);
    }
  }
  if (entities.length && !parts.has(root)) invalid.add(root);
  return { invalid: [...invalid], cycles: [...cycles], disconnected, empty: !entities.length,
    roots: entities.filter(part => !incoming.has(part.id)).length };
}
