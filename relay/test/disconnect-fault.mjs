import worker from "../dist/worker.mjs";

export { HostRelay } from "../dist/worker.mjs";

export default {
  fetch(request, env) {
    const failingHost = request.headers.get("X-Test-Failing-Host");
    if (!failingHost) return worker.fetch(request, env);

    const HOST_RELAY = {
      getByName(id) {
        if (id !== failingHost) return env.HOST_RELAY.getByName(id);
        return {
          async fetch() {
            if (request.headers.get("X-Test-Failure") === "throw") throw new Error("Disconnect failed");
            return new Response(null, { status: 500 });
          },
        };
      },
    };
    return worker.fetch(request, { ...env, HOST_RELAY });
  },
};
