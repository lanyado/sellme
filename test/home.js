// A test that forgets to set its own data folder would write in the real ~/.sellme of whoever runs it. Imported by every
// test file, this gives each one a throwaway folder first.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (!process.env.SELLME_HOME) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sellme-test-"));
  process.env.SELLME_HOME = dir;
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
}
