#!/usr/bin/env node
// Makes this Mac, Linux or Windows computer send its heavy-run queue to the home computer. The queue panel gives the
// whole command, with the home's address in it. It needs no administrator.
//   install-sender.mjs --to <user>@<address> --port <port> --host-key '<key>' [--computer <id>] [--data <folder>]
//   install-sender.mjs              update, with the settings from before
//   install-sender.mjs --placeholder-runs on|off
//                                   on Linux, measure a run that only holds a place for work done outside it, or not (off
//                                   until asked for)
//   install-sender.mjs check        say what is missing
//   install-sender.mjs uninstall    remove everything
// An older Node cannot load the rest of the helper, so this file checks first and stays in words every Node knows.
if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error(`This needs Node 24 or later. Yours is ${process.version}.`);
  process.exitCode = 1;
} else {
  import("./sender-setup.mjs");
}
