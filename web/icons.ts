// Line icons (24×24, stroke = currentColor), drawn for ThreadFlow.

const svg = (body: string) =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  sparkles: svg(`<path d="M12 3l1.8 4.6L18.5 9.5l-4.7 1.9L12 16l-1.8-4.6L5.5 9.5l4.7-1.9z"/><path d="M19 15l.7 1.8L21.5 17.5l-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z"/>`),
  burst: svg(`<circle cx="12" cy="12" r="2.2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8"/>`),
  implode: svg(`<circle cx="12" cy="12" r="2.2"/><path d="M12 2v4l-1.5-1.5M12 6l1.5-1.5M12 22v-4l-1.5 1.5M12 18l1.5 1.5M2 12h4l-1.5-1.5M6 12l-1.5 1.5M22 12h-4l1.5-1.5M18 12l1.5 1.5"/>`),
  plus: svg(`<path d="M12 5v14M5 12h14"/>`),
  search: svg(`<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>`),
  radar: svg(`<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l6.4-6.4"/><circle cx="12" cy="12" r="1" fill="currentColor"/>`),
  close: svg(`<path d="M6 6l12 12M18 6L6 18"/>`),
  list: svg(`<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>`),
  router: svg(`<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.5h.01M11 16.5h.01M8 9.5a6 6 0 0 1 8 0M5.5 7a9.5 9.5 0 0 1 13 0"/>`),
  device: svg(`<rect x="6" y="3" width="12" height="18" rx="3"/><path d="M10 17h4"/>`),
  link: svg(`<path d="M9 15l6-6"/><path d="M11 6.5l1.2-1.2a4 4 0 0 1 5.6 5.6L16.5 12M13 17.5l-1.2 1.2a4 4 0 0 1-5.6-5.6L7.5 12"/>`),
  alert: svg(`<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17h.01"/>`),
  refresh: svg(`<path d="M20 11a8 8 0 0 0-14.6-4.4L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.4L20 16M20 20v-4h-4"/>`),
  flag: svg(`<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>`),
  pin: svg(`<path d="M12 21v-6M8 4h8l-1 6 3 3H6l3-3z"/>`),
};

/** Signal strength as four bars: from RSSI where known, otherwise from link quality 0–3 */
export function bars(rssi: number | undefined, lq: number | undefined): string {
  const level = rssi != null ? (rssi >= -65 ? 4 : rssi >= -75 ? 3 : rssi >= -85 ? 2 : 1) : lq != null ? Math.max(1, Math.min(4, lq + 1)) : 0;
  const cls = level >= 3 ? "q3" : level === 2 ? "q2" : "q1";
  return `<span class="bars ${cls}" aria-hidden="true">${[1, 2, 3, 4].map((i) => `<i class="${i <= level ? "on" : ""}"></i>`).join("")}</span>`;
}
