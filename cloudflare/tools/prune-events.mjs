import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export function pruneEvents(definitions, now = Date.now()) {
  // JST (+9時間) の午前3時にサービス日が切り替わる。
  const serviceDate = new Date(now + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return definitions.events.filter(event => !event.expiresOn || event.expiresOn >= serviceDate);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = new URL("../public/events.json", import.meta.url);
  const definitions = JSON.parse(await readFile(path, "utf8"));
  const events = pruneEvents(definitions);
  if (events.length !== definitions.events.length) {
    await writeFile(path, JSON.stringify({ ...definitions, events }) + "\n");
  }
}
