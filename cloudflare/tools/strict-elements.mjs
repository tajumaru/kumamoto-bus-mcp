export function strictElements(elements) {
  const byId = new Map(Object.entries(elements));
  return id => {
    if (!byId.has(id)) throw new Error("未知のID: " + id);
    return byId.get(id);
  };
}
