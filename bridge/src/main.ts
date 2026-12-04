import { createInterface } from "node:readline";
import { makeAdapter } from "./adapters/index.ts";
import { BridgeServer } from "./server.ts";

function adapterName(argv: string[]): string {
  const i = argv.indexOf("--adapter");
  return (i >= 0 ? argv[i + 1] : undefined) ?? process.env.LEARNT_ADAPTER ?? "demo";
}

let adapter;
try {
  adapter = makeAdapter(adapterName(process.argv.slice(2)));
} catch (err) {
  process.stderr.write(`[bridge] ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}

const server = new BridgeServer(adapter, (msg) => {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
});

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  void server.handleLine(line);
});
// The host owns our lifetime: exit when stdin closes.
rl.on("close", () => process.exit(0));
process.stderr.write(`[bridge] adapter=${adapter.name}\n`);
server.start();
