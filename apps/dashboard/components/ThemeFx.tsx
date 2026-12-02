"use client";
import { useEffect } from "react";

/** Spring Haze touch: number tiles that open into focus tilt gently toward the pointer (every page). */
export function ThemeFx() {
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !matchMedia("(hover: hover)").matches) return;
    const move = (ev: PointerEvent) => {
      const host = (ev.target as HTMLElement | null)?.closest?.(".k-focusable");
      const tile = host?.firstElementChild as HTMLElement | null;
      if (!tile) return;
      const r = tile.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width, y = (ev.clientY - r.top) / r.height;
      tile.style.transform = `perspective(700px) rotateX(${(0.5 - y) * 8}deg) rotateY(${(x - 0.5) * 8}deg) translateY(-4px) scale(1.02)`;
    };
    const out = (ev: PointerEvent) => {
      const host = (ev.target as HTMLElement | null)?.closest?.(".k-focusable");
      if (host && !host.contains(ev.relatedTarget as Node | null)) (host.firstElementChild as HTMLElement | null)?.style.removeProperty("transform");
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerout", out);
    return () => { document.removeEventListener("pointermove", move); document.removeEventListener("pointerout", out); };
  }, []);
  return null;
}
