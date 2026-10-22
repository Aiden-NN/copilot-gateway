import { lookup } from "node:dns";
import { Resolver } from "node:dns/promises";

const resolver = new Resolver({ timeout: 1500, tries: 1 });
resolver.setServers(["1.1.1.1", "8.8.8.8"]);

export function createGatewayLookup(systemLookup = lookup, publicResolver = resolver) {
  return (hostname, options, callback) => {
    const name = hostname.toLowerCase().replace(/\.$/, "");
    const allowed = name === "github.com" || name === "api.github.com"
      || name === "githubcopilot.com" || name.endsWith(".githubcopilot.com");
    let settled = false;
    let timer;
    const onLookup = (error, address, family) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!error) return callback(null, address, family);
      if (!allowed || !["ENOTFOUND", "EAI_AGAIN", "ETIMEOUT"].includes(error.code)) {
        return callback(error);
      }
      const requestedFamily = typeof options === "number" ? options : options?.family;
      const families = requestedFamily === 4 || requestedFamily === 6 ? [requestedFamily] : [4, 6];
      Promise.allSettled(families.map(async (value) => {
        const addresses = await publicResolver[`resolve${value}`](hostname);
        return addresses.map((entry) => ({ address: entry, family: value }));
      })).then((results) => {
        const addresses = results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
        if (addresses.length === 0) return callback(error);
        if (options?.all) return callback(null, addresses);
        callback(null, addresses[0].address, addresses[0].family);
      });
    };
    if (allowed) {
      timer = setTimeout(() => onLookup(Object.assign(new Error(`DNS lookup timed out for ${hostname}`), {
        code: "ETIMEOUT",
      })), 2000);
    }
    systemLookup(hostname, options, onLookup);
  };
}
