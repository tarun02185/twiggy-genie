export default function Home() {
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-12">
      <section className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-card-foreground">
        <h1 className="text-[26px] leading-tight font-bold sm:text-[32px]">
          Twiggy <span className="text-primary">Genie</span>
        </h1>
        <p className="mt-3 text-muted-foreground">Ordering is coming soon.</p>
      </section>
    </main>
  );
}
