import { useEffect, type RefObject } from "react";

/**
 * Publishes the element's measured height as a CSS custom property on the root
 * element, so fixed layers (the issue drawer) can start below it. The property is
 * removed when the element unmounts.
 */
export function useHeightVar(ref: RefObject<HTMLElement | null>, property: string): void {
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      root.style.setProperty(property, `${element.offsetHeight}px`);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty(property);
    };
  }, [ref, property]);
}
