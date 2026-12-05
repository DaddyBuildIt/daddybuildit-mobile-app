export const FONT_LINK: string;
export const SKELETON_HEAD: string;
export const SKELETON_TAIL: string;
export function buildPage(): Promise<string>;
export function wrap(page: string): string;
export function main(): Promise<void>;
