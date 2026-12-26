"use client";

import Image from "next/image";
import { useState } from "react";
import { cn } from "cn";
import { dishArt, dishTone, type ArtTone } from "../../lib/dish-art";
import { BrandMark, LeafSprig } from "./brand";

const field: Record<ArtTone, string> = {
  butter: "bg-butter text-[#c9a043]",
  apricot: "bg-apricot text-[#d0875f]",
  mint: "bg-mint text-[#7aa86c]",
  lilac: "bg-lilac text-[#a585b2]",
  sky: "bg-sky text-[#7fa3ba]",
};

/**
 * Decorative dish illustration on a pastel field. The art says nothing about ingredients,
 * diet or allergens, so it is hidden from assistive technology next to the visible name.
 * Unmapped dishes get the same field with the brand bowl and a botanical detail.
 */
export function DishArt({ name, size = "hero", className, eager = false }: {
  name: string; size?: "hero" | "thumb"; className?: string; eager?: boolean;
}) {
  const art = dishArt(name);
  const tone = art?.tone ?? dishTone(name);
  const hero = size === "hero";
  const src = art && `/art/${art.slug}${hero ? "" : "-sm"}.webp`;
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <div aria-hidden="true" className={cn("relative isolate overflow-hidden", field[tone], className)}>
      <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_60%,rgba(255,255,255,0.55),transparent_70%)]" />
      {src && failed !== src ? (
        <Image key={src} src={src} alt="" fill unoptimized loading={eager ? "eager" : "lazy"} onError={() => setFailed(src)}
          className={cn("object-contain drop-shadow-[0_6px_10px_rgba(67,14,50,0.12)]", hero ? "p-1.5" : "p-1")} />
      ) : (
        <>
          <BrandMark className={cn("absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 opacity-80", hero ? "size-20" : "size-8")} />
          <LeafSprig className={cn("absolute", hero ? "bottom-3 right-4 size-14" : "bottom-1 right-1 size-5")} />
          {hero && <LeafSprig className="absolute left-4 top-3 size-10 -scale-x-100 rotate-180 opacity-60" />}
        </>
      )}
    </div>
  );
}

/** Larger decorative illustrations for account, preparation and connection surfaces. */
export function Illustration({ name, className, eager = false }: { name: "tiffin" | "pot" | "connection" | "mysore-masala-dosa"; className?: string; eager?: boolean }) {
  const size = { tiffin: [338, 336], pot: [361, 324], connection: [351, 301], "mysore-masala-dosa": [383, 292] }[name];
  return <Image src={`/art/${name}.webp`} alt="" aria-hidden="true" width={size[0]} height={size[1]} unoptimized loading={eager ? "eager" : undefined}
    className={cn("h-auto object-contain", className)} />;
}
