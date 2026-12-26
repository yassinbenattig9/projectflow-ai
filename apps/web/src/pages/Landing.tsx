import { useContext, type ReactNode } from "react";
import { PLANS, TRIAL_DAYS, TRIAL_PEOPLE } from "../features/billing/plans";
import { SiteCtx, useSite, type Bi } from "../features/site/ctx";
import { LeaveApp } from "../features/site";
import { Brand, Footer, MobileMenu, NavLinks, SignIn, Skip, Start, ThemeAndLang } from "../features/site/Shell";
import { Shot } from "../features/site/Shot";
import { Arrow } from "../components/icons";

const TILT = ["", "-rotate-[1.4deg] ml-5", "rotate-1 mr-4", "-rotate-[.6deg] ml-2"];
const H1 = "text-[clamp(36px,4.6vw,64px)] font-medium leading-[1.02] tracking-[-0.045em]";
const H2 = "max-w-2xl text-balance text-[clamp(28px,3.4vw,44px)] font-medium leading-[1.08] !tracking-[-0.035em]";
const LINK = "font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg";

// The same four requests, before and after: the split is the message.
const MESS: { via: Bi; text: Bi }[] = [
  { via: { en: "Email", fr: "E-mail" }, text: { en: "RE: RE: FW: payroll stuck again??", fr: "RE : RE : TR : la paie bloque encore ??" } },
  { via: { en: "Chat", fr: "Chat" }, text: { en: "@channel anyone know who owns VPN?", fr: "@channel quelqu'un sait qui s'occupe du VPN ?" } },
  { via: { en: "Email", fr: "E-mail" }, text: { en: "Still waiting on the Outlook password thing from Monday", fr: "J'attends toujours pour le mot de passe Outlook depuis lundi" } },
  { via: { en: "Call", fr: "Appel" }, text: { en: "3 missed calls from Finance", fr: "3 appels manqués de la compta" } },
];
const CALM: { title: Bi; who: Bi; hot?: boolean }[] = [
  { title: { en: "Sage payroll stops at 63%", fr: "La paie Sage s'arrête à 63 %" }, who: { en: "Sarah · due in 4h", fr: "Sarah · dans 4 h" }, hot: true },
  { title: { en: "VPN drops every 20 minutes", fr: "Le VPN décroche toutes les 20 minutes" }, who: { en: "Omar · today", fr: "Omar · aujourd'hui" } },
  { title: { en: "Outlook asks for the password in a loop", fr: "Outlook redemande le mot de passe en boucle" }, who: { en: "Karim · tomorrow", fr: "Karim · demain" } },
  { title: { en: "Supplier self-service portal", fr: "Portail fournisseurs en libre-service" }, who: { en: "Plan ready · 64 days", fr: "Plan prêt · 64 jours" } },
];

const team = PLANS.find((p) => p.key === "team")!;

const TERMS: { title: Bi; text: Bi; to?: string }[] = [
  { title: { en: "One price per agent", fr: "Un prix par technicien" }, to: "pricing", text: { en: `From €${team.monthly_cents! / 100} a month excluding VAT, shown on the pricing page. The people who send requests are free, however many they are.`, fr: `À partir de ${team.monthly_cents! / 100} € HT par mois, affiché sur la page des tarifs. Les personnes qui envoient des demandes ne paient rien, quel que soit leur nombre.` } },
  { title: { en: "AI that stops at its limit", fr: "Une IA qui s'arrête à sa limite" }, to: "help/ai", text: { en: "Each plan includes a number of AI actions. When they run out, AI pauses until next month. No extra charge, and you can set a lower limit or switch it off.", fr: "Chaque offre comprend un nombre d'actions d'IA. Une fois épuisées, l'IA s'arrête jusqu'au mois suivant. Pas de supplément, et vous pouvez baisser la limite ou couper l'IA." } },
  { title: { en: "Fewer emails", fr: "Moins d'e-mails" }, to: "help/notifications", text: { en: "Updates close together make one email. Everyone can choose a daily summary, quiet hours, or no email at all.", fr: "Plusieurs nouveautés rapprochées donnent un seul e-mail. Chacun peut choisir un résumé quotidien, des heures calmes, ou aucun e-mail." } },
  { title: { en: "Your history comes with you", fr: "Votre historique vous suit" }, to: "help/import", text: { en: "Import from Jira, Trello or CSV with the original dates. A report covers every item, and you can undo the import.", fr: "Importez depuis Jira, Trello ou CSV avec les dates d'origine. Un rapport détaille chaque élément, et l'import peut être annulé." } },
  { title: { en: "Leaving is easy too", fr: "Partir est simple aussi" }, to: "help/billing", text: { en: "Cancel in two clicks and keep what you paid for until the end of the period. Export the whole workspace whenever you like, on any plan.", fr: "Résiliez en deux clics et gardez ce que vous avez payé jusqu'à la fin de la période. Exportez tout l'espace quand vous voulez, avec n'importe quelle offre." } },
  { title: { en: "Written in French and English", fr: "Écrit en français et en anglais" }, text: { en: "Each person picks their language: screens, notifications and customer portal. Colleagues can use the same workspace in different languages.", fr: "Chacun choisit sa langue pour les écrans, les notifications et le portail client. Deux collègues peuvent utiliser le même espace dans des langues différentes." } },
];

const SAFE: Bi[] = [
  { en: "Database and files are stored in Frankfurt, encrypted at rest and in transit.", fr: "La base et les fichiers sont stockés à Francfort, chiffrés au repos et en transit." },
  { en: "The rules that separate workspaces are in the database itself. Automated tests try to cross them on every change.", fr: "Les règles qui séparent les espaces sont dans la base de données elle-même. Des tests automatiques essaient de les franchir à chaque modification." },
  { en: "The AI reads only what the person using it can read, and your content is not used to train models.", fr: "L'IA ne lit que ce que peut lire la personne qui l'utilise, et vos contenus ne servent pas à entraîner des modèles." },
];

const Row = ({ title, children, shot, alt, flip }: { title: string; children: ReactNode; shot: string; alt: string; flip?: boolean }) => (
  <div className={`grid items-center gap-8 md:gap-14 ${flip ? "md:grid-cols-[minmax(0,8fr)_minmax(0,5fr)]" : "md:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]"}`}>
    <div className={flip ? "md:order-2" : undefined}>
      <h3 className="text-[24px] font-medium leading-snug !tracking-[-0.03em]">{title}</h3>
      <div className="mt-3 space-y-3 text-[16px] leading-relaxed text-mute">{children}</div>
    </div>
    <Shot name={shot} alt={alt} />
  </div>
);

function Page() {
  const { l, to } = useSite();
  return (
    <div className="min-h-[100svh] bg-paper">
      <Skip />
      <main id="main">
        <h1 className="sr-only">{l({ en: "ProjectFlow: the service desk that assigns, tracks and plans your team's requests", fr: "ProjectFlow : le centre de services qui attribue, suit et planifie les demandes de votre équipe" })}</h1>

        <section className="grid md:grid-cols-2" aria-label={l({ en: "Before and after", fr: "Avant et après" })}>
          <div className="px-5 pb-12 pt-5 md:px-12 md:pb-16">
            <div className="mb-12 flex h-10 items-center gap-3 md:mb-20 md:gap-8">
              <Brand />
              <nav className="hidden gap-6 lg:flex" aria-label={l({ en: "Site", fr: "Site" })}><NavLinks /></nav>
              <div className="ml-auto flex items-center gap-2 md:hidden"><Start small /><MobileMenu /></div>
            </div>
            <p className="eyebrow mb-2">{l({ en: "Without it", fr: "Sans lui" })}</p>
            <h2 className={`mb-7 ${H1}`}>{l({ en: "Who's on the payroll thing?", fr: "Qui s'occupe du souci de paie ?" })}</h2>
            <ul className="max-w-[520px] space-y-2.5" aria-label={l({ en: "Requests arriving everywhere", fr: "Des demandes qui arrivent de partout" })}>
              {MESS.map((m, i) => (
                <li key={m.text.en} className={`flex animate-rise items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-[14.5px] text-mute ${TILT[i]}`} style={{ animationDelay: `${i * 0.08}s` }}>
                  <span className="w-12 shrink-0 text-[12px] font-semibold text-rose-ink">{l(m.via)}</span>{l(m.text)}
                </li>
              ))}
            </ul>
          </div>

          <div className="navy px-5 pb-12 pt-10 md:px-12 md:pb-16 md:pt-5">
            <div className="mb-20 hidden h-10 items-center justify-end gap-3 md:flex"><ThemeAndLang /><SignIn /></div>
            <p className="eyebrow mb-2">{l({ en: "With ProjectFlow", fr: "Avec ProjectFlow" })}</p>
            <h2 className={`mb-7 ${H1}`}>{l({ en: "Already", fr: "Déjà" })} <em className="serif-em text-rose">{l({ en: "handled.", fr: "pris en charge." })}</em></h2>
            <ul className="max-w-[520px]" aria-label={l({ en: "The same requests, assigned", fr: "Les mêmes demandes, attribuées" })}>
              {CALM.map((c, i) => (
                <li key={c.title.en} className="grid animate-fade grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-line py-3.5 text-[15px]" style={{ animationDelay: `${0.3 + i * 0.1}s` }}>
                  <span>{l(c.title)}</span><span className={c.hot ? "font-semibold text-rose-ink" : "text-mute"}>{l(c.who)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-7 max-w-[520px] text-[16px] leading-relaxed text-mute">{l({
              en: "ProjectFlow gives each request to the right person, with a deadline, and keeps the projects and hours behind it in the same place.",
              fr: "ProjectFlow confie chaque demande à la bonne personne, avec une échéance, et garde au même endroit les projets et les heures qui vont avec.",
            })}</p>
            <div className="mt-6 flex flex-wrap items-center gap-2.5">
              <Start> <Arrow size={15} /></Start>
              <SignIn className="!h-11 !px-5 !text-[15px]" />
            </div>
            <p className="mt-3 text-[14px] text-mute">{l({ en: `${TRIAL_DAYS} days of the Business plan for up to ${TRIAL_PEOPLE} people, no card needed.`, fr: `${TRIAL_DAYS} jours d'offre Business pour ${TRIAL_PEOPLE} personnes au plus, sans carte bancaire.` })}</p>
          </div>
        </section>

        <section className="mx-auto max-w-[1240px] px-5 py-20 md:px-12 md:py-28" aria-labelledby="how">
          <h2 id="how" className={H2}>{l({ en: "From the first message to the hours spent.", fr: "Du premier message aux heures passées." })}</h2>
          <div className="mt-14 space-y-20 md:mt-20 md:space-y-28">
            <Row shot="ticket" title={l({ en: "You can see why it's yours", fr: "Vous savez pourquoi c'est pour vous" })}
              alt={l({ en: "A ticket in ProjectFlow: the conversation, its deadline and the score of each person who could take it", fr: "Un ticket dans ProjectFlow : la conversation, son échéance et le score de chaque personne qui pouvait le prendre" })}>
              <p>{l({ en: "The requester describes the problem in their own words. AI suggests the type and the urgency.", fr: "Le demandeur décrit le problème avec ses mots. L'IA propose le type et l'urgence." })}</p>
              <p>{l({ en: "The ticket then goes to the person with the right skill and room to take it. The scores are on the ticket, so nobody has to guess, and a manager can always change the choice.", fr: "Le ticket va ensuite à la personne compétente qui a de la place. Les scores figurent sur le ticket : personne n'a à deviner, et un responsable peut toujours changer." })}</p>
              <p><a className={LINK} href={to("help/routing")}>{l({ en: "How assignment works", fr: "Comment marche l'attribution" })}</a></p>
            </Row>
            <Row flip shot="portal" title={l({ en: "Customers write without an account", fr: "Vos clients écrivent sans créer de compte" })}
              alt={l({ en: "A public customer portal with a search field and a request form", fr: "Un portail client public avec une recherche et un formulaire de demande" })}>
              <p>{l({ en: "Open a public page in your colours, or put a help button on your site. Customers search your articles, send a request and follow it from a link sent by email.", fr: "Ouvrez une page publique à vos couleurs, ou placez un bouton d'aide sur votre site. Vos clients consultent vos articles, envoient une demande et la suivent grâce à un lien reçu par e-mail." })}</p>
              <p><a className={LINK} href={to("help/portal")}>{l({ en: "Set up the portal and the widget", fr: "Installer le portail et le widget" })}</a></p>
            </Row>
            <Row shot="board" title={l({ en: "Projects sit next to the requests", fr: "Les projets à côté des demandes" })}
              alt={l({ en: "A project board in ProjectFlow with tasks in columns", fr: "Un tableau de projet dans ProjectFlow, avec les tâches en colonnes" })}>
              <p>{l({ en: "The same people often fix things in the morning and build things in the afternoon. Tasks, time sheets, leave and workload are in the same tool, and approved leave takes someone out of the assignment of tickets.", fr: "Ce sont souvent les mêmes personnes qui dépannent le matin et mènent des projets l'après-midi. Tâches, feuilles de temps, congés et charge sont dans le même outil, et un congé approuvé retire la personne de l'attribution des tickets." })}</p>
            </Row>
          </div>
        </section>

        <section className="border-t border-line bg-surface" aria-labelledby="terms">
          <div className="mx-auto max-w-[1240px] px-5 py-20 md:px-12 md:py-24">
            <h2 id="terms" className={H2}>{l({ en: "The conditions, before you ask.", fr: "Les conditions, avant que vous les demandiez." })}</h2>
            <dl className="mt-12 grid gap-x-14 md:grid-cols-2 lg:grid-cols-3">
              {TERMS.map((x) => (
                <div key={x.title.en} className="border-t border-line py-6">
                  <dt className="text-[17px] font-medium">{x.to ? <a className="underline decoration-line-strong underline-offset-4 hover:decoration-fg" href={to(x.to)}>{l(x.title)}</a> : l(x.title)}</dt>
                  <dd className="mt-2 text-[15px] leading-relaxed text-mute">{l(x.text)}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="mx-auto grid max-w-[1240px] gap-10 px-5 py-20 md:grid-cols-2 md:px-12 md:py-24" aria-labelledby="safe">
          <div>
            <h2 id="safe" className={H2}>{l({ en: "Where your data is, and who can read it.", fr: "Où sont vos données, et qui peut les lire." })}</h2>
            <p className="mt-6 text-[16px]"><a className={LINK} href={to("security")}>{l({ en: "Security, including what we don't have yet", fr: "La sécurité, y compris ce que nous n'avons pas encore" })}</a></p>
          </div>
          <ul className="border-t border-line">{SAFE.map((x) => <li key={x.en} className="border-b border-line py-5 text-[16px] leading-relaxed text-mute">{l(x)}</li>)}</ul>
        </section>

        <section className="navy">
          <div className="mx-auto flex max-w-[1240px] flex-wrap items-center justify-between gap-6 px-5 py-14 md:px-12">
            <div>
              <h2 className="text-[clamp(24px,2.6vw,34px)] font-medium !tracking-[-0.03em]">{l({ en: "Try it with your next request.", fr: "Essayez avec votre prochaine demande." })}</h2>
              <p className="mt-2 text-[16px] text-mute">{l({ en: "Pick a template, invite one colleague, and see who gets the ticket.", fr: "Choisissez un modèle, invitez un collègue et voyez qui reçoit le ticket." })}</p>
            </div>
            <Start> <Arrow size={15} /></Start>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}

/** Inside the app, "/" is another document: load it. */
export default function Landing() {
  return useContext(SiteCtx) ? <Page /> : <LeaveApp />;
}
