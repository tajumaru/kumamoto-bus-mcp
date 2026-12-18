import { readdir } from "node:fs/promises";

export async function publicScripts(root) {
  const files = await readdir(new URL("public/js/", root), { recursive: true, withFileTypes: false });
  return files.filter(file => file.endsWith(".js")).map(file => "public/js/" + file.replaceAll("\\", "/")).sort();
}
