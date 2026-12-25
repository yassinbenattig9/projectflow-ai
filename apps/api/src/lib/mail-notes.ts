/**
 * Notification lines are stored in English by the database triggers ("New reply on TCK-12"). Emails need them in the reader's language.
 * Same patterns as apps/web/src/lib/notes.ts (mail-templates.test.ts fails when one is missing here); the two apps deploy separately.
 */
export const NOTES_FR: Record<string, string> = {
  "Ticket {ref} received": "Ticket {ref} reçu",
  "New ticket {ref}": "Nouveau ticket {ref}",
  "{ref} is now {status}": "{ref} est maintenant {status}",
  "New reply on {ref}": "Nouvelle réponse sur {ref}",
  "New note on {ref}": "Nouvelle note sur {ref}",
  "Requester replied on {ref}": "Le demandeur a répondu sur {ref}",
  "Escalation: {ref}": "Escalade : {ref}",
  "{ref} was handed back": "{ref} a été rendu",
  "Project approved: {x}": "Projet approuvé : {x}",
  "Project to review: {x}": "Projet à examiner : {x}",
  "Project {status}: {x}": "Projet {status} : {x}",
  "Assigned to you: {x}": "Assigné à vous : {x}",
  "{x} mentioned you on {y}": "{x} vous a mentionné sur {y}",
  "Timesheet approved": "Feuille de temps approuvée",
  "Timesheet returned": "Feuille de temps renvoyée",
  "Timesheet to review: {x}": "Feuille de temps à examiner : {x}",
  "Automation: {x}": "Automatisation : {x}",
  "Leave approved": "Congé approuvé",
  "Leave declined": "Congé refusé",
  "Timer stopped after 10 hours": "Minuteur arrêté après 10 heures",
  "Check the entry of {x} and correct its duration if needed": "Vérifiez la saisie du {x} et corrigez sa durée si besoin",
  "Leave request: {x}": "Demande de congé : {x}",
  "{x} joined as {role}": "{x} a rejoint l'équipe en tant que {role}",
  "{x} tasks created": "{x} tâches créées",
  "Week of {x}": "Semaine du {x}",
  "Week of {x}: {y}": "Semaine du {x} : {y}",
  "No other qualified engineer is free: assign it by hand": "Aucun autre technicien qualifié n'est libre : assignez-le à la main",
  "Urgent ticket still unassigned": "Ticket urgent toujours non assigné",
  "Resolution SLA breached": "SLA de résolution dépassé",
  "Your email became {ref}": "Votre courriel est devenu le ticket {ref}",
  "Ticket from email: {ref}": "Ticket créé depuis un courriel : {ref}",
  "Unusually many emails received": "Nombre inhabituel de courriels reçus",
  "Some wait in Settings, Email. None is lost.": "Certains attendent dans Paramètres, Email. Aucun n'est perdu.",
  "Email to review: {x}": "Courriel à examiner : {x}",
  "Approval needed: {ref}": "Approbation requise : {ref}",
  "Approval granted on {ref}": "Approbation accordée sur {ref}",
  "All approvals granted on {ref}": "Toutes les approbations accordées sur {ref}",
  "Approval rejected on {ref}": "Approbation refusée sur {ref}",
  "Webhook switched off: {x}": "Webhook désactivé : {x}",
  "Nothing got through for a day. Check the address, then switch it on again.": "Rien n'est passé depuis un jour. Vérifiez l'adresse, puis réactivez-le.",
  "AI actions used up for this month": "Actions IA épuisées pour ce mois",
  "AI actions: 80% used this month": "Actions IA : 80 % utilisées ce mois-ci",
  "Automation runs used up for this month": "Exécutions d’automatisations épuisées pour ce mois",
  "Automation runs: 80% used this month": "Exécutions d’automatisations : 80 % utilisées ce mois-ci",
  "AI is paused until next month. Everything still works by hand.": "L’IA est en pause jusqu’au mois prochain. Tout fonctionne encore à la main.",
  "{x} of {y} used. AI pauses at the limit; there is never an extra charge.": "{x} sur {y} utilisées. L’IA se met en pause à la limite ; il n’y a jamais de supplément.",
  "Rules are paused until next month, except SLA rules. Core notifications are not affected.": "Les règles sont en pause jusqu’au mois prochain, sauf les règles de SLA. Les notifications de base ne changent pas.",
  "{x} of {y} used. At the limit rules pause, except SLA rules.": "{x} sur {y} utilisées. À la limite, les règles se mettent en pause, sauf celles de SLA.",
  "Payment failed: update your card": "Paiement refusé : mettez votre carte à jour",
  "Your plan keeps working for 14 days while you fix it.": "Votre offre reste active 14 jours, le temps de régler le problème.",
  "Your workspace is on the {x} plan": "Votre espace de travail est sur l’offre {x}",
  "Nothing was deleted. Limits apply to what you add from now on.": "Rien n’a été supprimé. Les limites s’appliquent à ce que vous ajouterez désormais.",
  "Workspace scheduled for deletion: {x}": "Suppression programmée de l’espace de travail : {x}",
  "Any admin can restore it for 14 days": "Tout administrateur peut le restaurer pendant 14 jours",
  "Workspace restored: {x}": "Espace de travail restauré : {x}",
  "Approval withdrawn on {ref}": "Approbation retirée sur {ref}",
  "Approver changed on {ref}": "Changement d’approbateur sur {ref}",
  "You now own the project: {x}": "Vous êtes maintenant responsable du projet : {x}",
  "Seats: {x}": "Sièges : {x}",
};
const WORDS_FR: Record<string, string> = {
  new: "nouveau", queued: "en file d'attente", assigned: "assigné", "in progress": "en cours", "pending user": "en attente de votre réponse", resolved: "résolu",
  closed: "clos", cancelled: "annulé", rejected: "rejeté", "changes requested": "modifications demandées", "on hold": "en pause", done: "terminé", approved: "approuvé",
  admin: "admin", manager: "responsable", agent: "technicien", requester: "demandeur",
};
const WORDS_EN: Record<string, string> = { "pending user": "waiting on you" };

export const ticketRef = (n: number | string) => `TCK-${String(n).padStart(4, "0")}`;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const compiled = Object.entries(NOTES_FR).map(([en, fr]) => {
  const names: string[] = [];
  const re = escape(en).replace(/\\\{(\w+)\\\}/g, (_, n: string) => { names.push(n); return n === "ref" ? "TCK-(\\d+)" : "(.+?)"; });
  return { en, fr, names, re: new RegExp(`^${re}$`, "s") };
});

export function localizeNote(text: string, lang: "en" | "fr"): string {
  for (const { en, fr, names, re } of compiled) {
    const m = re.exec(text);
    if (!m) continue;
    const word = (w: string) => (lang === "fr" ? WORDS_FR[w] : WORDS_EN[w]) ?? w;
    return (lang === "fr" ? fr : en).replace(/\{(\w+)\}/g, (_, n: string) => {
      const v = m[names.indexOf(n) + 1]!;
      return n === "ref" ? ticketRef(v) : n === "status" || n === "role" ? word(v) : v;
    });
  }
  return text;
}
