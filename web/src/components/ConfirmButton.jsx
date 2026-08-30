import { useState, useEffect, useRef } from 'react';

/**
 * A destructive action that asks first, in place.
 *
 * The browser's own confirm() dims the whole page and steals focus for what is
 * usually a one-word decision. This swaps the button for a small yes/no strip
 * where the button already was: same spot, same size, no overlay. Escape or a
 * click anywhere else backs out, and "no" is what you get by walking away.
 */
export default function ConfirmButton({
  children,
  question = 'sure?',
  confirmLabel = 'delete',
  cancelLabel = 'no',
  onConfirm,
  className = 'btn-danger btn-sm',
  ...rest
}) {
  const [armed, setArmed] = useState(false);
  const wrap = useRef(null);
  const yes = useRef(null);

  useEffect(() => {
    if (!armed) return;
    yes.current?.focus();

    const onKey = (e) => {
      if (e.key === 'Escape') setArmed(false);
    };
    // pointerdown, not click: bind after the arming click has already fired.
    const onOutside = (e) => {
      if (!wrap.current?.contains(e.target)) setArmed(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onOutside);
    };
  }, [armed]);

  if (!armed) {
    return (
      <button type="button" className={className} onClick={() => setArmed(true)} {...rest}>
        {children}
      </button>
    );
  }

  return (
    <span className="confirm-inline" ref={wrap} role="group" aria-label={question}>
      <span className="confirm-q">{question}</span>
      <button
        type="button"
        ref={yes}
        className="confirm-yes"
        onClick={() => {
          setArmed(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="confirm-no" onClick={() => setArmed(false)}>
        {cancelLabel}
      </button>
    </span>
  );
}
