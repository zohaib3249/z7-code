/** So Settings can tell the open page of the databases without loading it. */
export const deskNow: { removed: (connectionId: string) => void } = { removed: () => {} };
