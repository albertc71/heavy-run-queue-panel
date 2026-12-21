// Runs the panel's server.ts in a process of its own, as Infinitary does, answering its parent over IPC. The store is the
// parent's, as it is the app's, so a saved queue outlives this process. INFINITARY_DATA names the data folder it reads.
import { background, actions } from "../../server.ts";

let asked = 0;
const answers = new Map();
const store = (op, key, value) => new Promise((resolve) => {
  answers.set(++asked, resolve);
  process.send({ type: "store", ask: asked, op, key, value });
});
const context = {
  db: { get: (key) => store("get", key), set: (key, value) => store("set", key, value), delete: (key) => store("delete", key) },
  log: () => {},
};

process.on("message", (message) => {
  if (message.type === "stored") {
    answers.get(message.ask)(message.value);
    answers.delete(message.ask);
    return;
  }
  Promise.resolve(actions[message.action](message.input, context)).then(
    (result) => process.send({ type: "answer", call: message.call, result }),
    (error) => process.send({ type: "answer", call: message.call, error: String(error) }),
  );
});
await background.line.run(context);
process.send({ type: "ready" });
