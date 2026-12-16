// `node --import ./scripts/support/hooks.mjs …` swaps expo-sqlite for the Node shim.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "expo-sqlite") return { url: new URL("./expo-sqlite-node.mjs", import.meta.url).href, shortCircuit: true };
    return next(specifier, context);
  },
});
