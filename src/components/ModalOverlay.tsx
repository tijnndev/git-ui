import { useLayoutEffect, useRef } from "react";

/** Same duration as the modal-out animations in global.css. */
const EXIT_MS = 140;

/** Backdrop of every modal. Opening is animated in CSS. For closing, a lifeless copy
 *  fades out after React removed the modal, so callers can simply stop rendering it and
 *  the action behind a button never waits for an animation. */
export default function ModalOverlay({ className = "modal-overlay", ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => { if (el) fadeOutCopy(el); };
  }, []);
  return <div ref={ref} className={className} {...props} />;
}

function fadeOutCopy(el: HTMLElement) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const copy = el.cloneNode(true) as HTMLElement;
  copy.classList.add("modal-closing");
  copy.setAttribute("aria-hidden", "true");
  copy.setAttribute("inert", "");
  copy.style.zIndex = getComputedStyle(el).zIndex;

  // A copy starts with its original field values and scrolled to the top.
  const originals = el.querySelectorAll("*");
  const scrolled: [Element, number, number][] = [];
  copy.querySelectorAll("*").forEach((node, i) => {
    const from = originals[i];
    if (from.scrollTop || from.scrollLeft) scrolled.push([node, from.scrollTop, from.scrollLeft]);
    if (from instanceof HTMLInputElement) {
      (node as HTMLInputElement).value = from.value;
      (node as HTMLInputElement).checked = from.checked;
    } else if (from instanceof HTMLTextAreaElement || from instanceof HTMLSelectElement) {
      (node as HTMLTextAreaElement | HTMLSelectElement).value = from.value;
    }
  });

  queueMicrotask(() => {
    if (el.isConnected) return; // StrictMode only pretends to unmount
    document.body.append(copy);
    for (const [node, top, left] of scrolled) node.scrollTo({ top, left, behavior: "instant" });
    setTimeout(() => copy.remove(), EXIT_MS);
  });
}
