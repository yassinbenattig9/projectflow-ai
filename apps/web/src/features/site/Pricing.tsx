import clsx from "clsx";
import { Fragment, useState } from "react";
import { Check } from "../../components/icons";
import { PLANS, TRIAL_DAYS, TRIAL_PEOPLE, quote, type FeatureKey, type Period, type Plan, type PlanKey } from "../billing/plans";
import { useSite, type Bi } from "./ctx";
import { SitePage, START, Title } from "./Shell";

/** Same list as billing/labels.ts (site.test.ts compares), which can't be imported here: it brings every string of the app along. */
export const FEATURES: [FeatureKey, Bi][] = [
  ["portal", { en: "Customer portal and website widget", fr: "Portail client et widget pour votre site" }],
  ["sla", { en: "Your own response and resolution times", fr: "Vos propres délais de réponse et de résolution" }],
  ["import", { en: "Import from Jira, Trello and CSV", fr: "Import depuis Jira, Trello et CSV" }],
  ["autopilot", { en: "Autopilot: AI drafts or sends the first reply", fr: "Pilote automatique : l'IA rédige ou envoie la première réponse" }],
  ["audit_log", { en: "Audit log", fr: "Journal d'audit" }],
  ["api", { en: "Public API", fr: "API publique" }],
  ["webhooks", { en: "Webhooks, Slack and Teams", fr: "Webhooks, Slack et Teams" }],
];
const EVERYWHERE: Bi[] = [
  { en: "Unlimited free requesters", fr: "Demandeurs gratuits et illimités" },
  { en: "Automatic assignment by skill and workload", fr: "Attribution automatique selon la compétence et la charge" },
  { en: "Projects, tasks, time sheets and leave", fr: "Projets, tâches, feuilles de temps et congés" },
  { en: "Knowledge base in English and French", fr: "Base de connaissances en français et en anglais" },
  { en: "Approvals, request fields and reports", fr: "Approbations, champs de demande et rapports" },
  { en: "Requests by email, notifications with daily summary", fr: "Demandes par e-mail, notifications avec résumé quotidien" },
  { en: "Full export of the workspace", fr: "Export complet de l'espace" },
];
const FOR: Record<PlanKey, Bi> = {
  free: { en: "For a team of three to work with, for as long as it likes.", fr: "Pour une équipe de trois, sans limite de durée." },
  team: { en: "For a team that answers to deadlines.", fr: "Pour une équipe qui a des délais à tenir." },
  business: { en: "For several teams, connected to other tools.", fr: "Pour plusieurs équipes, reliées à d'autres outils." },
  enterprise: { en: "The same features as Business, with higher limits.", fr: "Les mêmes fonctions que Business, avec des limites plus hautes." },
};
const FAQ: { q: Bi; a: Bi }[] = [
  { q: { en: "Do I need a card for the trial?", fr: "Faut-il une carte bancaire pour l'essai ?" }, a: { en: `No. You get ${TRIAL_DAYS} days of the Business plan for up to ${TRIAL_PEOPLE} people, you included. If you do not choose a plan, the workspace moves to Free. Nothing is charged and nothing is deleted.`, fr: `Non. Vous avez ${TRIAL_DAYS} jours d'offre Business, pour ${TRIAL_PEOPLE} personnes au plus, vous compris. Si vous ne choisissez pas d'offre, l'espace passe à l'offre gratuite. Rien n'est facturé et rien n'est supprimé.` } },
  { q: { en: "Who counts as an agent?", fr: "Qui compte comme technicien ?" }, a: { en: "Anyone with the agent, manager or admin role. People who only send requests, inside or outside your company, are free.", fr: "Toute personne ayant le rôle de technicien, de responsable ou d'administrateur. Celles qui envoient seulement des demandes, dans l'entreprise ou à l'extérieur, ne paient rien." } },
  { q: { en: "How do I cancel?", fr: "Comment résilier ?" }, a: { en: "In Settings, Plan & usage: Cancel the plan, then confirm. You keep the plan until the end of the period you paid for, then the workspace moves to Free.", fr: "Dans Paramètres, Offre et consommation : Résilier l'offre, puis confirmez. Vous gardez l'offre jusqu'à la fin de la période payée, puis l'espace passe à l'offre gratuite." } },
  { q: { en: "Can I reduce the number of seats?", fr: "Peut-on réduire le nombre de sièges ?" }, a: { en: "Yes, at any time, down to the number of people who hold a seat. You see the exact amount before you confirm. What you no longer use is credited to your next invoices.", fr: "Oui, à tout moment, jusqu'au nombre de personnes qui occupent un siège. Vous voyez le montant exact avant de confirmer. Ce que vous n'utilisez plus est déduit des prochaines factures." } },
  { q: { en: "What happens when the AI limit is reached?", fr: "Que se passe-t-il quand la limite d'IA est atteinte ?" }, a: { en: "AI pauses until the next month and everything else keeps working. There is no extra charge. Admins are told at 80%.", fr: "L'IA s'arrête jusqu'au mois suivant et tout le reste continue de fonctionner. Il n'y a pas de supplément. Les administrateurs sont prévenus à 80 %." } },
  { q: { en: "Can I take my data with me?", fr: "Puis-je récupérer mes données ?" }, a: { en: "Yes, on every plan, Free included. An admin downloads a ZIP file with every record as JSON and CSV, and links to the files that work for 7 days.", fr: "Oui, avec toutes les offres, y compris l'offre gratuite. Un administrateur télécharge un fichier ZIP avec tous les enregistrements en JSON et en CSV, et des liens vers les fichiers valables 7 jours." } },
];

const name = (k: PlanKey) => k[0]!.toUpperCase() + k.slice(1);
const GB = 1024 ** 3;

export default function Pricing() {
  const { l, lang, to } = useSite();
  const [period, setPeriod] = useState<Period>("month");
  const [seats, setSeats] = useState(8);
  const nf = lang === "fr" ? "fr-FR" : "en-GB";
  const num = (n: number) => n.toLocaleString(nf);
  const euro = (cents: number) => new Intl.NumberFormat(nf, { style: "currency", currency: "EUR", minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
  const included = l({ en: "Included", fr: "Inclus" }), not = l({ en: "Not included", fr: "Non inclus" }), unlimited = l({ en: "Unlimited", fr: "Illimité" });

  const total = (p: Plan) => {
    if (p.key === "free") return { big: euro(0), unit: l({ en: "no time limit", fr: "sans limite de durée" }), line: seats > p.limits.seats! ? l({ en: `Up to ${p.limits.seats} agents`, fr: `Jusqu'à ${p.limits.seats} techniciens` }) : l({ en: "Nothing to pay", fr: "Rien à payer" }) };
    const by: Period = p.monthly_cents == null ? "year" : period;
    const cents = quote(p, seats, by)!;
    return {
      big: euro(by === "year" ? p.annual_cents / 12 : p.monthly_cents!),
      unit: l({ en: "excl. VAT per agent per month", fr: "HT par technicien et par mois" }),
      line: by === "year"
        ? l({ en: `${euro(cents)} excl. VAT, once a year`, fr: `${euro(cents)} HT, une fois par an` })
        : l({ en: `${euro(cents)} excl. VAT a month`, fr: `${euro(cents)} HT par mois` }),
    };
  };

  const limits: { label: Bi; cell: (p: Plan) => string }[] = [
    { label: { en: "Agents", fr: "Techniciens" }, cell: (p) => (p.limits.seats ? l({ en: `Up to ${p.limits.seats}`, fr: `Jusqu'à ${p.limits.seats}` }) : unlimited) },
    { label: { en: "Open projects", fr: "Projets ouverts" }, cell: (p) => (p.limits.projects ? num(p.limits.projects) : unlimited) },
    { label: { en: "AI actions per month", fr: "Actions d'IA par mois" }, cell: (p) => (p.limits.ai_actions_per_seat ? l({ en: `${num(p.limits.ai_actions_per_seat)} per agent, shared`, fr: `${num(p.limits.ai_actions_per_seat)} par technicien, partagées` }) : num(p.limits.ai_actions!)) },
    { label: { en: "Automation runs per month", fr: "Automatisations exécutées par mois" }, cell: (p) => num(p.limits.automation_runs) },
    { label: { en: "File storage", fr: "Stockage de fichiers" }, cell: (p) => { const gb = p.limits.storage_bytes / GB; return gb >= 1024 ? l({ en: `${gb / 1024} TB`, fr: `${gb / 1024} To` }) : l({ en: `${gb} GB`, fr: `${gb} Go` }); } },
    { label: { en: "Billing", fr: "Facturation" }, cell: (p) => (p.key === "free" ? l({ en: "None", fr: "Aucune" }) : p.monthly_cents == null ? l({ en: "Yearly", fr: "Annuelle" }) : l({ en: "Monthly or yearly", fr: "Mensuelle ou annuelle" })) },
  ];
  const set = (v: string) => { const n = Math.round(Number(v)); if (Number.isFinite(n)) setSeats(Math.min(1000, Math.max(1, n))); };

  return (
    <SitePage>
      <Title title={l({ en: "Pricing", fr: "Tarifs" })}>{l({ en: "You pay for the people who handle the work. Everyone who sends a request is free.", fr: "Vous payez pour les personnes qui traitent le travail. Celles qui envoient des demandes ne paient rien." })}</Title>

      <div className="mt-10 flex flex-wrap items-end gap-x-12 gap-y-6">
        <fieldset>
          <legend className="mb-2 text-[14px] font-medium">{l({ en: "Payment", fr: "Paiement" })}</legend>
          <div className="inline-flex rounded-lg border border-line-strong p-1">
            {(["month", "year"] as const).map((x) => (
              <label key={x} className={clsx("flex h-9 cursor-pointer items-center rounded-md px-4 text-[14px] font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus", period === x ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
                <input type="radio" name="period" className="sr-only" checked={period === x} onChange={() => setPeriod(x)} />
                {x === "month" ? l({ en: "Monthly", fr: "Mensuel" }) : l({ en: "Yearly, 17 to 20% less", fr: "Annuel, 17 à 20 % de moins" })}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="min-w-0 flex-1 basis-72">
          <label htmlFor="seats" className="mb-2 block text-[14px] font-medium">{l({ en: "Number of agents", fr: "Nombre de techniciens" })}</label>
          <div className="flex max-w-md items-center gap-4">
            <input type="range" min={1} max={100} value={Math.min(100, seats)} onChange={(e) => set(e.target.value)} className="h-11 min-w-0 flex-1 accent-ink" aria-label={l({ en: "Number of agents, slider", fr: "Nombre de techniciens, curseur" })} />
            <input id="seats" type="number" inputMode="numeric" min={1} max={1000} value={seats} onChange={(e) => set(e.target.value)} className="field h-11 !w-24" />
          </div>
        </div>
      </div>

      <ul className="mt-10 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {PLANS.map((p) => {
          const x = total(p);
          return (
            <li key={p.key} className={clsx("card flex flex-col p-6", p.key === "team" && "!border-fg/40")}>
              <h2 className="text-[19px] font-medium">{name(p.key)}</h2>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-mute xl:min-h-[4.6em]">{l(FOR[p.key])}</p>
              <p className="mt-5"><strong className="text-[34px] font-medium leading-none tracking-[-0.04em]">{x.big}</strong><span className="mt-2 block text-[13.5px] text-mute">{x.unit}</span></p>
              <p className="mb-6 mt-4 border-t border-line pt-4 text-[15px] font-medium" aria-live="polite">{x.line}{p.monthly_cents == null && period === "month" && <span className="block text-[13.5px] font-normal text-mute">{l({ en: "Yearly payment only", fr: "Paiement annuel uniquement" })}</span>}</p>
              {p.key === "enterprise"
                ? <a href={to("contact")} className="btn btn-ghost mt-auto h-11">{l({ en: "Contact us", fr: "Nous contacter" })}</a>
                : <a href="/signup" data-lang={lang} className={clsx("btn mt-auto h-11", p.key === "team" ? "btn-rose" : "btn-ghost")}>{l(START)}</a>}
            </li>
          );
        })}
      </ul>
      <p className="mt-5 max-w-[80ch] text-[14.5px] leading-relaxed text-mute">{l({
        en: "Prices are in euros, excluding VAT (HT). VAT is added on the payment page and you see the exact total before you pay. Subscriptions renew until you cancel. Every new workspace starts with the Business trial.",
        fr: "Prix en euros, hors taxes (HT). La TVA est ajoutée sur la page de paiement et vous voyez le total exact avant de payer. L'abonnement se renouvelle jusqu'à sa résiliation. Tout nouvel espace commence par l'essai Business.",
      })}</p>

      <section className="mt-20" aria-labelledby="compare">
        <h2 id="compare" className="text-[28px] font-medium !tracking-[-0.03em]">{l({ en: "Compare the plans", fr: "Comparer les offres" })}</h2>
        <div className="relative mt-6 overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="region" aria-labelledby="compare">
          <table className="w-full min-w-[760px] border-collapse text-left text-[14.5px] [&_td]:border-t [&_td]:border-line [&_td]:px-4 [&_td]:py-3 [&_th]:px-4 [&_th]:py-3 [&_tbody_th]:border-t [&_tbody_th]:border-line">
            <thead><tr><td className="w-[30%] !border-0" />{PLANS.map((p) => <th key={p.key} scope="col" className="font-medium">{name(p.key)}</th>)}</tr></thead>
            <tbody>
              {limits.map((r) => <tr key={r.label.en}><th scope="row" className="font-normal">{l(r.label)}</th>{PLANS.map((p) => <td key={p.key} className="tabular-nums">{r.cell(p)}</td>)}</tr>)}
              {FEATURES.map(([k, label]) => (
                <tr key={k}><th scope="row" className="font-normal">{l(label)}</th>{PLANS.map((p) => <td key={p.key}>{p.features.includes(k) ? <><Check size={17} aria-hidden /><span className="sr-only">{included}</span></> : <><span aria-hidden="true" className="text-mute">–</span><span className="sr-only">{not}</span></>}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3 className="mt-8 text-[17px] font-medium">{l({ en: "In every plan, Free included", fr: "Dans toutes les offres, même gratuite" })}</h3>
        <ul className="mt-4 grid gap-x-10 gap-y-2.5 text-[15px] text-mute sm:grid-cols-2">{EVERYWHERE.map((x) => <li key={x.en} className="flex gap-2.5"><Check size={17} className="mt-0.5 shrink-0" aria-hidden />{l(x)}</li>)}</ul>
      </section>

      <section className="mt-20 max-w-[820px]" aria-labelledby="faq">
        <h2 id="faq" className="text-[28px] font-medium !tracking-[-0.03em]">{l({ en: "Questions", fr: "Questions" })}</h2>
        <dl className="mt-6 border-t border-line">{FAQ.map((x) => <Fragment key={x.q.en}><dt className="pt-6 text-[17px] font-medium">{l(x.q)}</dt><dd className="mt-2 border-b border-line pb-6 text-[15.5px] leading-relaxed text-mute">{l(x.a)}</dd></Fragment>)}</dl>
        <p className="mt-8 text-[15px] text-mute">{l({ en: "Another question?", fr: "Une autre question ?" })} <a className="font-medium text-fg underline underline-offset-4" href={to("contact")}>{l({ en: "Write to us", fr: "Écrivez-nous" })}</a>.</p>
      </section>
    </SitePage>
  );
}
