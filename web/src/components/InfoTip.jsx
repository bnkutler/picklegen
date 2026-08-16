// A circled "i" that reveals an explanation on demand.
//
// Explanatory paragraphs are worth having but not worth reading twice, so they
// live behind this rather than sitting permanently under every heading. Closes
// on Escape or on a click elsewhere, the way any small popover should.

import { useState, useRef, useEffect } from 'react';

export default function InfoTip({ label, children }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    const onDown = (e) => {
      if (!wrap.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  return (
    <span className="info-wrap" ref={wrap}>
      <button
        type="button"
        className="info-btn"
        aria-expanded={open}
        aria-label={open ? `hide ${label}` : `about ${label}`}
        onClick={() => setOpen((v) => !v)}
      >
        i
      </button>
      {open && (
        <span className="info-pop" role="note">
          {children}
        </span>
      )}
    </span>
  );
}
