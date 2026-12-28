/** "Monday 1 June, 14:05" */
export const atWords = (at: string): string => {
  const d = new Date(at);
  return `${d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }).replace(",", "")}, ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};
export const sizeWords = (bytes: number): string => (bytes < 1e6 ? "Less than 1 MB" : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);
