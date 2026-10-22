import { Agent, setGlobalDispatcher } from "undici";
import { createGatewayLookup } from "./dns-fallback.mjs";

setGlobalDispatcher(new Agent({ connect: { lookup: createGatewayLookup() } }));
