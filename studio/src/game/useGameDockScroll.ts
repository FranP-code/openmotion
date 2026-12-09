import { useEffect, useState, type RefObject } from "react";

export function useGameDockScroll(
  root: RefObject<HTMLDivElement | null>,
  hero: RefObject<HTMLElement | null>,
  onHeroVisible: () => void,
) {
  const [heroVisible, setHeroVisible] = useState(true);
  const [toggled, setToggled] = useState<boolean | null>(null);
  useEffect(() => {
    const scroller = root.current;
    if (!scroller) return;
    let last = scroller.scrollTop,
      settledAt = 0;
    const onScroll = () => {
      const top = scroller.scrollTop;
      if (performance.now() - settledAt < 250) {
        last = top;
        return;
      }
      if (Math.abs(top - last) <= 24) return;
      // Downward browsing still releases a manual expansion; scrolling back up never opens the dock.
      if (top > last) setToggled(null);
      settledAt = performance.now();
      last = top;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const observer = new IntersectionObserver(
      ([entry]) => {
        setHeroVisible(entry.isIntersecting);
        if (entry.isIntersecting) {
          onHeroVisible();
          setToggled(null);
        }
      },
      { root: scroller, threshold: 0.15 },
    );
    if (hero.current) observer.observe(hero.current);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, []);

  return { heroVisible, toggled, setToggled };
}
