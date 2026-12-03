const META_SUFFIX = /（(?:提及|推断|主持|主持人|嘉宾)）$/;
const GENERIC = new Set(["节目旁白", "旁白", "片头", "片尾", "广告", "其他嘉宾", "引语"]);

export function extractAtomicSpeakers(speaker: string): string[] {
  const raw = speaker.trim();
  if (!raw) return [];
  const pieces = raw.split(/\s·\s|[；;、]/);
  const names: string[] = [];
  for (const piece of pieces) {
    let name = piece.trim();
    if (!name || name.includes("（提及）")) continue;
    name = name.replace(META_SUFFIX, "").trim();
    if (!name) continue;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

export function speakerChips(speakers: Array<string | undefined>): string[] {
  const counts = new Map<string, number>();
  for (const speaker of speakers) {
    for (const name of extractAtomicSpeakers(speaker ?? "")) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const people: string[] = [];
  const tags: string[] = [];
  for (const name of counts.keys()) {
    (GENERIC.has(name) ? tags : people).push(name);
  }
  const byCount = (a: string, b: string) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b, "zh");
  people.sort(byCount);
  tags.sort(byCount);
  return [...people, ...tags];
}
