// magpie-sidrune: Sidrune AI provider with native Magpie welfare check-in.
import { createSidrunePlugin } from "./src/sidrune.mjs";

export const SidrunePlugin = async () => createSidrunePlugin();
export const _internal = { createSidrunePlugin };
