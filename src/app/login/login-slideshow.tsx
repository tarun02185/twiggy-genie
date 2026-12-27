"use client";

import { Pause, Play } from "lucide-react";
import Image from "next/image";
import { useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { dishArt } from "../../lib/dish-art";

// Scale by the visible area of each transparent WebP inside the original dosa box.
const slides = ([
  ["Mysore Masala Dosa", 1, "#f9dc8f", "#fcebbd"],
  ["Kadai Paneer", 1.05, "#fac39b", "#fde1cb"],
  ["Pani Puri", 1.06, "#c9dfaa", "#e6efcf"],
  ["Gulab Jamun", 1.09, "#efbed0", "#f9dfe5"],
  ["Hyderabadi Chicken Biryani", 1.12, "#f5cf88", "#fce6b9"],
  ["Idli Sambar", 1.03, "#badde0", "#deeff0"],
  ["Veg Hakka Noodles", 1.06, "#f7bd9f", "#fcdfce"],
  ["Rasmalai", 1.05, "#e6c4dc", "#f4e1ef"],
  ["Vada Pav", 1.12, "#d4e2a5", "#edf1cd"],
  ["Veg Thali", 1.05, "#fac1a1", "#fde1cc"],
] as const).map(([name, scale, center, edge]) => ({
  src: `/art/${dishArt(name)!.slug}.webp`,
  scale,
  background: `radial-gradient(ellipse at center, ${center} 0%, ${edge} 45%, transparent 72%)`,
}));

const motionQuery = "(prefers-reduced-motion: no-preference)";
const transition = { duration: 650, easing: "ease-in-out", fill: "forwards" } as const;
const centered = { transform: "translateY(0)", opacity: 1 };

function subscribe(listener: () => void) {
  const media = matchMedia(motionQuery);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

export function LoginSlideshow() {
  const motion = useSyncExternalStore(subscribe, () => matchMedia(motionQuery).matches, () => false);
  const [paused, setPaused] = useState(false);
  const [index, setIndex] = useState(0);
  const [offset, setOffset] = useState(1);
  const stage = useRef<HTMLDivElement>(null);
  const next = (index + offset) % slides.length;
  const rotating = motion && next !== index;
  const visible = rotating ? [slides[index], slides[next]] : [slides[index]];

  const syncPlayback = useEffectEvent(() => {
    for (const animation of stage.current!.getAnimations({ subtree: true })) {
      if (animation.playState === "finished") continue;
      if (paused || document.hidden) animation.pause();
      else animation.play();
    }
  });

  useLayoutEffect(() => {
    syncPlayback();
    document.addEventListener("visibilitychange", syncPlayback);
    return () => document.removeEventListener("visibilitychange", syncPlayback);
  }, [paused]);

  useLayoutEffect(() => {
    if (!rotating) return;
    const root = stage.current!;
    const [current, upcoming] = root.querySelectorAll("[data-slide]");
    const [glow, nextGlow] = root.querySelectorAll("span");
    // A pausable clock lets the next image decode during the stationary interval.
    const hold = root.animate([], 3000);
    const animations = [hold];
    syncPlayback();
    let cancelled = false;

    const ready = upcoming.querySelector("img")!.decode().then(() => true, () => false);
    hold.onfinish = async () => {
      const decoded = await ready;
      if (cancelled) return;
      if (!decoded) {
        setOffset(value => value + 1);
        return;
      }

      const incoming = upcoming.animate([{ transform: "translateY(100%)", opacity: 0.65 }, centered], transition);
      animations.push(incoming,
        current.animate([centered, { transform: "translateY(-100%)", opacity: 0.65 }], transition),
        glow.animate({ opacity: [1, 0] }, transition),
        nextGlow.animate({ opacity: [0, 1] }, transition),
      );
      syncPlayback();
      incoming.onfinish = () => {
        if (cancelled) return;
        setIndex(next);
        setOffset(1);
      };
    };

    return () => {
      cancelled = true;
      for (const animation of animations) animation.cancel();
    };
  }, [rotating, next]);

  const label = paused ? "Resume slideshow" : "Pause slideshow";
  return (
    <>
      <div ref={stage} aria-hidden="true" className="relative w-full">
        {visible.map(({ src, background }, i) => (
          <span key={src} className="absolute -inset-[8%] rounded-[46%_54%_42%_58%/52%_44%_56%_48%]"
            style={{ background, opacity: i ? 0 : 1 }} />
        ))}
        <div className="relative mx-auto aspect-[383/292] w-[78%]">
          {/* The extra 10% on either side keeps the soft crop outside the resting art. */}
          <div className="absolute -inset-[10%] overflow-hidden mask-[linear-gradient(transparent,black_5%,black_95%,transparent)]">
            {visible.map(({ src, scale }, i) => (
              <div key={src} data-slide="" className="absolute inset-0" style={{ opacity: i ? 0 : 1 }}>
                <Image src={src} alt="" unoptimized fill loading="eager" className="object-contain"
                  style={{ scale: scale / 1.2 }} />
              </div>
            ))}
          </div>
        </div>
      </div>
      {rotating && (
        <button type="button" aria-label={label} title={label} onClick={() => setPaused(value => !value)}
          className="absolute -right-3 -bottom-2 grid size-11 cursor-pointer place-items-center rounded-full text-muted-foreground hover:text-primary">
          <span className="grid size-7 place-items-center rounded-full border border-border bg-ivory/90">
            {paused ? <Play aria-hidden="true" size={14} /> : <Pause aria-hidden="true" size={14} />}
          </span>
        </button>
      )}
    </>
  );
}
