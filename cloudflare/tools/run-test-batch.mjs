import { pathToFileURL } from "node:url";

// 同じプロセスで順に読み込む。途中の失敗で後続の検査を飛ばさない。
for (const file of process.argv.slice(2)) {
  try {
    await import(pathToFileURL(file));
    process.send({ file });
  } catch (error) {
    process.send({ file, error: error?.stack || String(error) });
  }
}
