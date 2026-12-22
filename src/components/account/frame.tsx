import type { ReactNode } from "react";

export function AccountFrame({ title, children, wide = false }: {
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-8">
      <section className={`w-full rounded-2xl border border-border bg-card p-6 sm:p-8 ${wide ? "max-w-[640px]" : "max-w-[420px]"}`}>
        <p className="font-bold">
          Twiggy <span className="text-primary">Genie</span>
        </p>
        <h1 className="mt-4 text-2xl leading-8 font-bold">{title}</h1>
        {children}
      </section>
    </main>
  );
}
