import { Link } from "react-router-dom";
import { Arrow, Logo } from "../components/icons";
import { PrefsSwitch } from "../components/ui";
import { t } from "../lib/prefs";

const TILT = ["", "-rotate-[1.4deg] ml-5", "rotate-1 mr-4", "-rotate-[.6deg] ml-2"];

export default function Landing() {
  // The same four requests, before and after: the split is the message.
  const MESS = [
    { via: t("Email"), text: t("RE: RE: FW: payroll stuck again??") },
    { via: t("Chat"), text: t("@channel anyone know who owns VPN?") },
    { via: t("Email"), text: t("Still waiting on the Outlook password thing from Monday") },
    { via: t("Call"), text: t("3 missed calls from Finance") },
  ];
  const CALM = [
    { title: t("Sage payroll stops at 63%"), who: t("Sarah · due in 4h"), hot: true },
    { title: t("VPN drops every 20 minutes"), who: t("Omar · today") },
    { title: t("Outlook asks for the password in a loop"), who: t("Karim · tomorrow") },
    { title: t("Supplier self-service portal"), who: t("Plan ready · 64 days") },
  ];

  const STEPS = [
    { n: "1", title: t("Say what's wrong"), body: t("In plain words, from one form. The AI reads it and fills in the application, the type of problem and how urgent it is.") },
    { n: "2", title: t("It's routed at once"), body: t("Every free engineer is scored on skill, current load, past speed on this kind of problem and how long since their last ticket. The best fit gets it.") },
    { n: "3", title: t("Nothing slips"), body: t("Each ticket carries its deadline. When one is about to be missed, managers hear about it before the requester has to ask.") },
  ];

  return (
    <div className="min-h-[100svh] bg-paper">
      <h1 className="sr-only">{t("ProjectFlow AI: the service desk that routes, tracks and plans the work for you")}</h1>

      <section className="grid md:grid-cols-2" aria-label={t("Before and after")}>
        <div className="px-5 pb-12 pt-6 md:px-12 md:pb-16">
          <nav className="mb-14 flex items-center justify-between gap-3 md:mb-24" aria-label={t("Site")}>
            <Link to="/" className="inline-flex items-center gap-2 text-[16px] font-semibold tracking-[-0.03em]"><Logo size={22} />ProjectFlow</Link>
            <div className="flex items-center gap-3"><PrefsSwitch /><a href="#how" className="hidden text-[14.5px] text-mute hover:text-fg sm:inline">{t("How it works")}</a></div>
          </nav>
          <p className="eyebrow mb-2">{t("Without it")}</p>
          <h2 className="mb-7 text-[clamp(38px,4.6vw,64px)] font-medium leading-[1.02] tracking-[-0.045em]">{t("Who's on the payroll thing?")}</h2>
          <ul className="max-w-[520px] space-y-2.5" aria-label={t("Requests arriving everywhere")}>
            {MESS.map((m, i) => (
              <li key={m.text} className={`flex animate-rise items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-[14.5px] text-mute ${TILT[i]}`} style={{ animationDelay: `${i * 0.08}s` }}>
                <span className="w-11 shrink-0 text-[11px] font-semibold uppercase text-rose-ink">{m.via}</span>{m.text}
              </li>
            ))}
          </ul>
        </div>

        <div className="navy px-5 pb-12 pt-6 md:px-12 md:pb-16">
          <nav className="mb-14 flex items-center justify-end gap-3 md:mb-24" aria-label={t("Account")}>
            <Link to="/login" className="btn btn-ghost btn-sm">{t("Sign in")}</Link>
          </nav>
          <p className="eyebrow mb-2">{t("With ProjectFlow")}</p>
          <h2 className="mb-7 text-[clamp(38px,4.6vw,64px)] font-medium leading-[1.02] tracking-[-0.045em]">{t("Already")} <em className="serif-em text-rose">{t("handled.")}</em></h2>
          <ul className="max-w-[520px]" aria-label={t("The same requests, routed")}>
            {CALM.map((c, i) => (
              <li key={c.title} className="grid animate-fade grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-line py-3.5 text-[15px]" style={{ animationDelay: `${0.3 + i * 0.1}s` }}>
                <span>{c.title}</span><span className={c.hot ? "font-semibold text-rose-ink" : "text-mute"}>{c.who}</span>
              </li>
            ))}
          </ul>
          <div className="mt-8 flex flex-wrap gap-2.5">
            <Link to="/login" className="btn btn-rose h-11 px-5">{t("Open the demo")} <Arrow size={15} /></Link>
            <a href="#how" className="btn btn-ghost h-11 px-5">{t("How routing works")}</a>
          </div>
        </div>
      </section>

      <section className="grid border-y border-line md:grid-cols-3" aria-label={t("In numbers")}>
        {[["4", t("Signals behind every routing decision")], [t("1 min"), t("Between two deadline checks")], ["0", t("“Who's on this?” messages")]].map(([v, l]) => (
          <div key={l} className="border-b border-line px-5 py-7 last:border-0 md:border-b-0 md:border-r md:px-12">
            <strong className="block text-[clamp(36px,4vw,52px)] font-medium leading-none tracking-[-0.045em]">{v}</strong>
            <span className="mt-2 block text-mute">{l}</span>
          </div>
        ))}
      </section>

      <section id="how" className="mx-auto max-w-[1240px] px-5 py-20 md:px-12 md:py-28" aria-labelledby="how-title">
        <h2 id="how-title" className="max-w-2xl text-[clamp(30px,3.6vw,48px)] font-medium leading-[1.05] tracking-[-0.04em]">{t("Three steps.")} <em className="serif-em text-rose-ink">{t("Zero chasing.")}</em></h2>
        <ol className="mt-12 grid gap-4 md:grid-cols-3">
          {STEPS.map((s) => (
            <li key={s.n} className="card p-6">
              <span className="serif-em text-[28px] leading-none text-mute">{s.n}</span>
              <h3 className="mt-4 text-[19px] font-medium">{s.title}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-mute">{s.body}</p>
            </li>
          ))}
        </ol>
        <div className="navy mt-4 flex flex-wrap items-center justify-between gap-5 rounded-2xl px-6 py-8 md:px-10">
          <p className="text-[clamp(22px,2.4vw,30px)] font-medium tracking-[-0.03em]">{t("Sit at any desk: requester, engineer, manager or admin.")}</p>
          <Link to="/login" className="btn btn-rose h-11 px-5">{t("Open the demo")} <Arrow size={15} /></Link>
        </div>
      </section>

      <footer className="border-t border-line px-5 py-8 text-[13.5px] text-mute md:px-12">{t("ProjectFlow AI · a portfolio project built with React, Supabase and Groq")}</footer>
    </div>
  );
}
