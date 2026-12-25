import { useSite, type Bi } from "./ctx";
import { date } from "./md";
import { SitePage, Title } from "./Shell";

/** Newest first. Only what is live, with the date it went live (git log). */
const RELEASES: { date: string; title: Bi; items: Bi[] }[] = [
  { date: "2026-12-25", title: { en: "Plans, customer portal and integrations", fr: "Offres, portail client et intégrations" }, items: [
    { en: "Plans, with a 14-day trial that needs no card.", fr: "Des offres, avec 14 jours d'essai sans carte bancaire." },
    { en: "Two-step sign-in, your list of devices, and an alert when a new one signs in.", fr: "La connexion en deux étapes, la liste de vos appareils et une alerte quand un nouveau se connecte." },
    { en: "Sprints, repeating tasks, sub-tasks, and a timeline that moves what waits on a task.", fr: "Des sprints, des tâches récurrentes, des sous-tâches et une chronologie qui décale ce qui dépend d'une tâche." },
    { en: "A customer portal and a widget for your site: customers write to you and follow their requests without an account.", fr: "Un portail client et un widget pour votre site : vos clients vous écrivent et suivent leurs demandes sans compte." },
    { en: "Shared views, canned replies, merged tickets, and one answer for many tickets about the same problem.", fr: "Des vues partagées, des réponses types, la fusion de tickets et une seule réponse pour plusieurs tickets sur le même problème." },
    { en: "Import from Jira, Trello and CSV, with a report for each item and an undo.", fr: "L'import depuis Jira, Trello et CSV, avec un rapport par élément et une annulation possible." },
    { en: "A public API, signed webhooks, and messages to Slack and Teams.", fr: "Une API publique, des webhooks signés et des messages vers Slack et Teams." },
    { en: "Several workspaces per person, full export, and workspace or account deletion.", fr: "Plusieurs espaces par personne, l'export complet, et la suppression d'un espace ou d'un compte." },
  ] },
  { date: "2026-12-23", title: { en: "Set up on your own", fr: "Une mise en route autonome" }, items: [
    { en: "Create a workspace from a template for IT, HR, facilities or services.", fr: "La création d'un espace à partir d'un modèle : informatique, RH, services généraux ou prestations." },
    { en: "Approvals in steps before work starts on a request.", fr: "Des approbations par étapes avant de traiter une demande." },
    { en: "Custom request fields, and response times counted in business hours.", fr: "Des champs de demande personnalisés et des délais comptés en heures ouvrées." },
    { en: "Autopilot: replies drafted from your articles and past tickets.", fr: "Le pilote automatique : des réponses rédigées à partir de vos articles et de vos anciens tickets." },
  ] },
  { date: "2026-12-22", title: { en: "First version", fr: "Première version" }, items: [
    { en: "Requests with automatic assignment, projects and tasks, knowledge base, time and leave, automations, reports and the copilot, in English and French.", fr: "Demandes attribuées automatiquement, projets et tâches, base de connaissances, temps et congés, automatisations, rapports et copilote, en français et en anglais." },
  ] },
];

export default function Changelog() {
  const { l, lang } = useSite();
  return (
    <SitePage narrow>
      <Title title={l({ en: "Changelog", fr: "Nouveautés" })}>{l({ en: "What changed in ProjectFlow, and when.", fr: "Ce qui a changé dans ProjectFlow, et quand." })}</Title>
      <ol className="mt-10">
        {RELEASES.map((r) => (
          <li key={r.date} className="grid gap-3 border-t border-line py-8 sm:grid-cols-[160px_1fr] sm:gap-8">
            <time dateTime={r.date} className="text-[14px] text-mute">{date(r.date, lang)}</time>
            <div>
              <h2 className="text-[20px] font-medium">{l(r.title)}</h2>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-mute">{r.items.map((x) => <li key={x.en}>{l(x)}</li>)}</ul>
            </div>
          </li>
        ))}
      </ol>
    </SitePage>
  );
}
