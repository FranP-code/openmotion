import { useEffect, useState, type RefObject } from "react";

export function useGameDockScroll(
  root: RefObject<HTMLDivElement | null>,
  hero: RefObject<HTMLElement | null>,
) {
  const [scrolledUp, setScrolledUp] = useState(false);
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
      if (top < last - 24) {
        setScrolledUp(true);
        settledAt = performance.now();
      } else if (top > last + 24) {
        setScrolledUp(false);
        settledAt = performance.now();
      } else return;
      if (Math.abs(top - last) > 6) setToggled(null);
      last = top;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const observer = new IntersectionObserver(
      ([entry]) => {
        setHeroVisible(entry.isIntersecting);
        if (entry.isIntersecting) {
          setScrolledUp(false);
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

  return { scrolledUp, heroVisible, toggled, setToggled };
}
