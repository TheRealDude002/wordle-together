"use client";
import { useEffect } from "react";
import type { ReactNode } from "react";
import { IconX } from "./Icons";

export default function Modal({ children, onClose, title }: { children: ReactNode; onClose: () => void; title?: string }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <button className="icon-btn close" onClick={onClose} aria-label="Close">
          <IconX />
        </button>
        {title && <h2>{title}</h2>}
        {children}
      </div>
    </div>
  );
}
