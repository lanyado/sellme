#!/usr/bin/env node
// Loaded in here, so a broken install is caught too. The send gate has to end in 2 when it fails: Claude Code goes
// ahead with the call on any other error.
const failed = (err) => {
  if (err.quit) return void (process.exitCode = 130); // Ctrl-C at a question.
  console.error(err.userFacing ? `✗ ${err.message}` : err.stack);
  process.exitCode = process.argv[2] === "agent-gate" ? 2 : 1;
};

import("../lib/cli.js")
  .then(({ main }) => main(process.argv.slice(2)))
  .then((code) => {
    process.exitCode = code ?? 0;
  }, failed);
