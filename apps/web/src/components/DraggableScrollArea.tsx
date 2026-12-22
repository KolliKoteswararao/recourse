"use client";

import React, { useCallback, useRef, useState } from "react";

interface DraggableScrollAreaProps {
  children: React.ReactNode;
  className?: string;
  /** Optional ARIA label for the scrollable diagram region. */
  ariaLabel?: string;
}

/**
 * Reusable drag-to-pan horizontal scroll wrapper for visual diagrams and non-text canvases.
 * Prevents accidental text selection while dragging and maps Shift+Wheel to horizontal scroll.
 */
export function DraggableScrollArea({
  children,
  className = "",
  ariaLabel,
}: DraggableScrollAreaProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startScrollLeft: number;
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startScrollLeft: 0,
  });
  const [dragging, setDragging] = useState(false);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = containerRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;

    dragStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
    };
    setDragging(true);
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events.
    }
    e.preventDefault();
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const state = dragStateRef.current;
    if (!state.active || e.pointerId !== state.pointerId) return;
    const el = containerRef.current;
    if (!el) return;
    const dx = e.clientX - state.startX;
    el.scrollLeft = state.startScrollLeft - dx;
  }, []);

  const endDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const state = dragStateRef.current;
    if (!state.active || e.pointerId !== state.pointerId) return;
    state.active = false;
    setDragging(false);
    const el = containerRef.current;
    if (el) {
      try {
        if (el.hasPointerCapture(e.pointerId)) {
          el.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors.
      }
    }
  }, []);

  const onWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.shiftKey) return;
    const el = containerRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (delta !== 0) {
      el.scrollLeft += delta;
      e.preventDefault();
    }
  }, []);

  return (
    <div
      ref={containerRef}
      aria-label={ariaLabel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerLeave={endDrag}
      onWheel={onWheel}
      className={`select-none ${
        dragging ? "cursor-grabbing" : "cursor-grab"
      } active:cursor-grabbing ${className}`}
    >
      {children}
    </div>
  );
}
