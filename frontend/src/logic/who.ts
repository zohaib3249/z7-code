import { createContext, use } from "react";

/** Who answers in the chat this is a part of, by name: "OpenCode". Outside of a chat it is Claude. */
export const Who = createContext("Claude");
export const useWho = (): string => use(Who);
