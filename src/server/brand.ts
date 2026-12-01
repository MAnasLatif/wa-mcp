import { readFileSync } from "node:fs";

/**
 * The owner's logo, `assets/logo.png`, and copies of it in the sizes that pages, browsers and
 * phones need. The image copies them next to the compiled code; they are read once at startup.
 */
function asset(name: string): Buffer {
  return readFileSync(new URL(`../../assets/${name}`, import.meta.url));
}

export interface BrandFile {
  readonly type: string;
  readonly body: Buffer;
}

/** Icons that pages, browsers and phones ask for, by their path. */
export const BRAND_FILES: ReadonlyMap<string, BrandFile> = new Map([
  ["/favicon.ico", { type: "image/x-icon", body: asset("favicon.ico") }],
  ["/apple-touch-icon.png", { type: "image/png", body: asset("apple-touch-icon.png") }],
  ["/logo-96.png", { type: "image/png", body: asset("logo-96.png") }],
  ["/logo-512.png", { type: "image/png", body: asset("logo-512.png") }],
]);

/** The links in the head of every page, for the browser tab and the home screen. */
export const ICON_LINKS =
  '<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48"><link rel="apple-touch-icon" href="/apple-touch-icon.png">';

/** The logo in the bar of every page. Browsers keep it, so it loads once. */
export const BAR_LOGO = '<img class="logo" src="/logo-96.png" alt="" width="34" height="34">';
