const S = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export const IcBook = (p: { size?: number }) => (
  <svg {...S} width={p.size ?? 18} height={p.size ?? 18}>
    <path d="M3 5.5A2.5 2.5 0 0 1 5.5 3H10a2 2 0 0 1 2 2v15a1.6 1.6 0 0 0-1.6-1.6H5.5A2.5 2.5 0 0 1 3 15.9z" />
    <path d="M21 5.5A2.5 2.5 0 0 0 18.5 3H14a2 2 0 0 0-2 2v15a1.6 1.6 0 0 1 1.6-1.6h4.9A2.5 2.5 0 0 0 21 15.9z" />
  </svg>
);
export const IcPlay = (p: { size?: number }) => (
  <svg {...S} width={p.size ?? 20} height={p.size ?? 20} fill="currentColor" stroke="none">
    <path d="M7 4.6c0-.8.9-1.3 1.6-.9l10.3 6.5c.6.4.6 1.3 0 1.7L8.6 18.4c-.7.4-1.6-.1-1.6-.9z" />
  </svg>
);
export const IcPause = (p: { size?: number }) => (
  <svg {...S} width={p.size ?? 20} height={p.size ?? 20} fill="currentColor" stroke="none">
    <rect x="6" y="4" width="4" height="16" rx="1.3" /><rect x="14" y="4" width="4" height="16" rx="1.3" />
  </svg>
);
export const IcBack = () => (<svg {...S}><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></svg>);
export const IcList = () => (<svg {...S}><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>);
export const IcPrev = () => (<svg {...S}><path d="m11 17-5-5 5-5M18 17l-5-5 5-5" /></svg>);
export const IcNext = () => (<svg {...S}><path d="m13 17 5-5-5-5M6 17l5-5-5-5" /></svg>);
export const IcBack15 = () => (
  <svg {...S}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" />
    <text x="12" y="15.5" fontSize="7.4" fill="currentColor" stroke="none" textAnchor="middle" fontFamily="system-ui">15</text></svg>
);
export const IcFwd30 = () => (
  <svg {...S}><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" />
    <text x="12" y="15.5" fontSize="7.4" fill="currentColor" stroke="none" textAnchor="middle" fontFamily="system-ui">30</text></svg>
);
export const IcDownload = () => (<svg {...S}><path d="M12 3v12" /><path d="m7 11 5 5 5-5" /><path d="M4 20h16" /></svg>);
export const IcTrash = () => (<svg {...S}><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="m6 7 1 13h10l1-13" /></svg>);
export const IcCheck = () => (<svg {...S}><path d="m4 12.5 5 5L20 6" /></svg>);
export const IcMic = () => (<svg {...S}><rect x="9" y="2" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v4M8 22h8" /></svg>);
export const IcGear = () => (
  <svg {...S}><circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1 2 2 0 1 1-4 0 1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3 15a2 2 0 1 1 0-4 1.6 1.6 0 0 0 1.1-2.7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 9.6 4.4a2 2 0 1 1 4 0 1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.6 1.6 0 0 0 21 11a2 2 0 1 1 0 4 1.6 1.6 0 0 0-1.6 1z" /></svg>
);
export const IcSpinner = () => (
  <svg {...S} className="spin"><path d="M12 3a9 9 0 1 0 9 9" /></svg>
);
export const IcPlus = () => (<svg {...S}><path d="M12 5v14M5 12h14" /></svg>);
export const IcWifiOff = () => (
  <svg {...S}><path d="m2 2 20 20" /><path d="M8.5 16.4a5 5 0 0 1 7 0" /><path d="M5 12.9a10 10 0 0 1 3-2" /><path d="M16 11a10 10 0 0 1 3 2" /><path d="M12 20h.01" /></svg>
);
