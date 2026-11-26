import { loadConfig } from "./config.js";
import { envProviderFactory } from "./providers.js";
import { startWorker } from "./runtime.js";

const config = loadConfig();
const runtime = startWorker(config, envProviderFactory());
console.log(JSON.stringify({ msg: "worker ready", worker: config.workerId, leaseMs: config.leaseMs }));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void runtime.stop().then(() => process.exit(0));
  });
}
