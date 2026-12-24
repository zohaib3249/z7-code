/** Text of somebody else in a prompt. It can't end its own quote. */
export const quote = (what: string, text: string): string => `<${what}>\n${text.replaceAll(`</${what}`, `< /${what}`)}\n</${what}>`;
