/** Organizations people can pick on the counter page. */
export const AFFILIATIONS = ["SFU", "UBC", "KPU", "CapU", "Douglas", "UVic"];

const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The listed spelling of an organization, ignoring case, spaces and
 * punctuation, so older spellings ("Cap U", "U Vic", "CAP U") match today's
 * list. Names not on the list come back trimmed but otherwise unchanged.
 */
export function canonicalAffiliation(name: string): string {
  const trimmed = name.trim();
  const key = squash(trimmed);
  return AFFILIATIONS.find((a) => squash(a) === key) ?? trimmed;
}

/**
 * School colours, the same as the Google Sheet's (scripts/daily-email/Code.gs,
 * ORG_COLORS): keep the two in step. Other organizations get a neutral grey.
 */
const SCHOOL_COLORS: Record<string, string> = {
  SFU: "#962B2D",
  UBC: "#0F1D41",
  KPU: "#8C2133",
  CapU: "#0380A3",
  Douglas: "#C0D42E",
  UVic: "#1A5292",
};
const OTHER_COLOR = "#57534E";

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Tag colours for an organization: its school colour (or grey), with white or
 * near-black text, whichever reads better on it (e.g. dark text on Douglas lime).
 */
export function affiliationColors(name: string): { backgroundColor: string; color: string } {
  const backgroundColor = SCHOOL_COLORS[canonicalAffiliation(name)] ?? OTHER_COLOR;
  const l = luminance(backgroundColor);
  const whiteContrast = 1.05 / (l + 0.05);
  const darkContrast = (l + 0.05) / 0.05;
  return { backgroundColor, color: whiteContrast >= darkContrast ? "#ffffff" : "#292524" };
}
