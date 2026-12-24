import type { MethodRegistry } from "../ws/methods.ts";
import type { Computer } from "./computer.ts";

/** Anybody may look. Only the user decides what agents wait for. */
export function registerComputerMethods(registry: MethodRegistry, computer: Computer): void {
  registry.register("computer.get", () => computer.view());
  registry.register(
    "computer.startAnyway",
    () => {
      computer.goOnWithShortMemory();
      return {};
    },
    { pageOnly: true },
  );
}
