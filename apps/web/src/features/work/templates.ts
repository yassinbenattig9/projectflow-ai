/** Six ready-made projects, in both languages. Days count from the start of the project; project_create() keeps starts and ends off weekends. */
import type { Lang } from "../../lib/prefs";

export interface TemplateTask {
  key?: string; parent?: string; title: string; description?: string; priority?: string; hours?: number; points?: number;
  start?: number; due?: number; roles?: string[]; labels?: string[]; after?: string[];
}
export interface TemplateBody { tasks: TemplateTask[]; milestones: { name: string; day: number }[] }
export interface BuiltIn { id: string; name: string; about: string; body: TemplateBody }

type Two = [en: string, fr: string];
/** key, title, role (index), start, due, then: parent key, blockers. */
type Line = [key: string, title: Two, role: number, start: number, due: number, parent?: string, after?: string[]];
const make = (id: string, name: Two, about: Two, roles: Two[], lines: Line[], milestones: [Two, number][]) => (lang: Lang): BuiltIn => {
  const i = lang === "fr" ? 1 : 0;
  return {
    id, name: name[i], about: about[i],
    body: {
      tasks: lines.map(([key, title, role, start, due, parent, after]) => ({ key, title: title[i], roles: [roles[role]![i]], start, due, ...(parent && { parent }), ...(after && { after }) })),
      milestones: milestones.map(([n, day]) => ({ name: n[i], day })),
    },
  };
};

const ALL = [
  make("it-rollout", ["IT rollout", "Déploiement informatique"], ["New tool or equipment, from pilot to everyone", "Nouvel outil ou matériel, du pilote à toute l'entreprise"],
    [["Project lead", "Chef de projet"], ["IT", "Informatique"], ["Support", "Support"]], [
      ["scope", ["Agree on scope and success criteria", "Valider le périmètre et les critères de succès"], 0, 0, 3],
      ["inv", ["List devices, users and dependencies", "Recenser les postes, les utilisateurs et les dépendances"], 1, 2, 7],
      ["sec", ["Security and data protection review", "Revue de sécurité et de protection des données"], 1, 4, 9, undefined, ["scope"]],
      ["env", ["Prepare the environment", "Préparer l'environnement"], 1, 8, 14, undefined, ["inv"]],
      ["env1", ["Configure single sign-on", "Configurer l'authentification unique"], 1, 8, 11, "env"],
      ["env2", ["Test backup and rollback", "Tester la sauvegarde et le retour arrière"], 1, 11, 14, "env"],
      ["pilot", ["Pilot with one team", "Pilote avec une équipe"], 0, 15, 25, undefined, ["env", "sec"]],
      ["guide", ["Write the user guide", "Rédiger le guide utilisateur"], 2, 17, 25],
      ["fix", ["Fix what the pilot found", "Corriger les points relevés par le pilote"], 1, 28, 32, undefined, ["pilot"]],
      ["train", ["Train the teams", "Former les équipes"], 2, 32, 38, undefined, ["guide"]],
      ["roll", ["Roll out to everyone", "Déployer pour tous"], 1, 35, 46, undefined, ["fix"]],
      ["close", ["Review with the sponsor and close", "Bilan avec le commanditaire et clôture"], 0, 49, 52, undefined, ["roll", "train"]],
    ], [[["Pilot validated", "Pilote validé"], 32], [["Everyone on board", "Tout le monde équipé"], 46]]),
  make("campaign", ["Marketing campaign", "Campagne marketing"], ["Message, content, launch and results", "Message, contenus, lancement et résultats"],
    [["Campaign manager", "Responsable de campagne"], ["Content", "Contenu"], ["Design", "Création"]], [
      ["goal", ["Set the goal, audience and budget", "Fixer l'objectif, la cible et le budget"], 0, 0, 2],
      ["msg", ["Write the key message", "Rédiger le message clé"], 1, 3, 6, undefined, ["goal"]],
      ["plan", ["Choose channels and dates", "Choisir les canaux et les dates"], 0, 3, 7, undefined, ["goal"]],
      ["vis", ["Create the visuals", "Créer les visuels"], 2, 7, 15, undefined, ["msg"]],
      ["cont", ["Produce the content", "Produire les contenus"], 1, 7, 16, undefined, ["msg"]],
      ["cont1", ["Landing page", "Page de destination"], 1, 7, 12, "cont"],
      ["cont2", ["Emails", "E-mails"], 1, 9, 14, "cont"],
      ["cont3", ["Social posts", "Publications sur les réseaux"], 1, 11, 16, "cont"],
      ["track", ["Set up measurement", "Mettre en place la mesure"], 0, 14, 17, undefined, ["plan"]],
      ["ok", ["Final approval", "Validation finale"], 0, 17, 18, undefined, ["vis", "cont"]],
      ["go", ["Launch", "Lancer la campagne"], 0, 21, 21, undefined, ["ok", "track"]],
      ["adj", ["Follow results and adjust every week", "Suivre les résultats et ajuster chaque semaine"], 0, 22, 42, undefined, ["go"]],
      ["rep", ["Report: results, cost and lessons", "Bilan : résultats, coût et enseignements"], 0, 43, 46, undefined, ["adj"]],
    ], [[["Launch", "Lancement"], 21]]),
  make("launch", ["Product launch", "Lancement de produit"], ["From positioning to the first customers", "Du positionnement aux premiers clients"],
    [["Product", "Produit"], ["Marketing", "Marketing"], ["Sales", "Commercial"]], [
      ["pos", ["Define positioning and price", "Définir le positionnement et le prix"], 0, 0, 7],
      ["beta", ["Beta with chosen customers", "Bêta avec des clients choisis"], 0, 7, 28, undefined, ["pos"]],
      ["beta1", ["Recruit the testers", "Recruter les testeurs"], 0, 7, 11, "beta"],
      ["beta2", ["Collect and sort the feedback", "Recueillir et trier les retours"], 0, 14, 28, "beta"],
      ["fix", ["Fix what blocks the launch", "Corriger ce qui bloque le lancement"], 0, 28, 37, undefined, ["beta"]],
      ["site", ["Product page and demo", "Page produit et démonstration"], 1, 21, 35, undefined, ["pos"]],
      ["kit", ["Sales kit: pitch, prices, objections", "Kit commercial : argumentaire, tarifs, objections"], 2, 24, 35, undefined, ["pos"]],
      ["sup", ["Prepare support: help articles and answers", "Préparer le support : articles d'aide et réponses"], 0, 28, 38],
      ["train", ["Train the sales team", "Former l'équipe commerciale"], 2, 36, 39, undefined, ["kit"]],
      ["dec", ["Go or no-go", "Décision de lancement"], 0, 40, 40, undefined, ["fix", "site", "train", "sup"]],
      ["go", ["Announce the product", "Annoncer le produit"], 1, 42, 42, undefined, ["dec"]],
      ["rev", ["Review the first 30 days", "Bilan des 30 premiers jours"], 0, 70, 74, undefined, ["go"]],
    ], [[["Beta finished", "Bêta terminée"], 28], [["Launch day", "Jour du lancement"], 42]]),
  make("onboarding", ["New hire onboarding", "Accueil d'un nouveau collaborateur"], ["From the signed contract to the end of the first month", "Du contrat signé à la fin du premier mois"],
    [["HR", "RH"], ["Manager", "Manager"], ["IT", "Informatique"]], [
      ["admin", ["Contract and staff file", "Contrat et dossier du personnel"], 0, 0, 3],
      ["it", ["Prepare computer and accounts", "Préparer le poste et les comptes"], 2, 2, 8],
      ["it1", ["Order the computer and phone", "Commander l'ordinateur et le téléphone"], 2, 2, 4, "it"],
      ["it2", ["Create accounts and access rights", "Créer les comptes et les droits d'accès"], 2, 7, 8, "it"],
      ["prog", ["Write the first week's programme", "Préparer le programme de la première semaine"], 1, 3, 8],
      ["buddy", ["Choose a buddy", "Désigner un parrain"], 1, 3, 7],
      ["day1", ["Welcome on the first day", "Accueil le premier jour"], 1, 10, 10, undefined, ["it", "prog", "admin"]],
      ["safety", ["Safety and security briefing", "Consignes de sécurité et règles informatiques"], 0, 10, 11],
      ["goals", ["Agree on goals for the first months", "Fixer les objectifs des premiers mois"], 1, 14, 17, undefined, ["day1"]],
      ["w2", ["Check-in after two weeks", "Point après deux semaines"], 1, 24, 24, undefined, ["goals"]],
      ["m1", ["Review after one month", "Bilan après un mois"], 0, 40, 41, undefined, ["w2"]],
    ], [[["First day", "Premier jour"], 10]]),
  make("event", ["Event", "Événement"], ["Conference, seminar or open day", "Conférence, séminaire ou portes ouvertes"],
    [["Organiser", "Organisateur"], ["Communication", "Communication"], ["Logistics", "Logistique"]], [
      ["brief", ["Set the goal, date and budget", "Fixer l'objectif, la date et le budget"], 0, 0, 3],
      ["venue", ["Book the venue", "Réserver le lieu"], 2, 3, 10, undefined, ["brief"]],
      ["prog", ["Build the programme", "Construire le programme"], 0, 7, 21, undefined, ["brief"]],
      ["prog1", ["Confirm the speakers", "Confirmer les intervenants"], 0, 7, 17, "prog"],
      ["prog2", ["Write the running order", "Écrire le déroulé"], 0, 17, 21, "prog"],
      ["cat", ["Order catering and equipment", "Commander le traiteur et le matériel"], 2, 14, 24, undefined, ["venue"]],
      ["inv", ["Send the invitations", "Envoyer les invitations"], 1, 21, 23, undefined, ["venue", "prog"]],
      ["rem", ["Follow up the answers", "Relancer et suivre les réponses"], 1, 31, 42, undefined, ["inv"]],
      ["reh", ["Rehearsal and technical check", "Répétition et vérification technique"], 2, 48, 48, undefined, ["cat"]],
      ["day", ["Event day", "Jour de l'événement"], 0, 49, 49, undefined, ["reh", "rem"]],
      ["thx", ["Thank the guests and share the material", "Remercier les invités et partager les supports"], 1, 50, 53, undefined, ["day"]],
      ["rev", ["Accounts and lessons", "Comptes et enseignements"], 0, 52, 57, undefined, ["day"]],
    ], [[["Invitations sent", "Invitations envoyées"], 23], [["Event day", "Jour de l'événement"], 49]]),
  make("client", ["Client project", "Projet client"], ["From kick-off to acceptance and invoice", "Du lancement à la recette et à la facture"],
    [["Project lead", "Chef de projet"], ["Delivery team", "Équipe de réalisation"], ["Account manager", "Responsable client"]], [
      ["kick", ["Kick-off meeting with the client", "Réunion de lancement avec le client"], 0, 0, 1],
      ["need", ["Write down the needs and get them signed", "Formaliser les besoins et les faire signer"], 0, 1, 8, undefined, ["kick"]],
      ["des", ["Design the solution", "Concevoir la solution"], 1, 8, 15, undefined, ["need"]],
      ["val", ["Client approves the design", "Validation de la conception par le client"], 2, 15, 18, undefined, ["des"]],
      ["build", ["Build", "Réaliser"], 1, 21, 42, undefined, ["val"]],
      ["build1", ["First version to show", "Première version à montrer"], 1, 21, 31, "build"],
      ["build2", ["Complete version", "Version complète"], 1, 32, 42, "build"],
      ["mid", ["Progress meeting with the client", "Point d'avancement avec le client"], 0, 32, 32, undefined, ["build1"]],
      ["test", ["Client tests and corrections", "Recette et corrections"], 1, 43, 50, undefined, ["build"]],
      ["del", ["Deliver and train the client", "Livrer et former le client"], 0, 51, 53, undefined, ["test"]],
      ["acc", ["Get the acceptance signed", "Faire signer le procès-verbal de recette"], 2, 53, 56, undefined, ["del"]],
      ["bill", ["Send the final invoice", "Envoyer la facture finale"], 2, 57, 58, undefined, ["acc"]],
    ], [[["Design approved", "Conception validée"], 18], [["Delivery", "Livraison"], 53]]),
];
export const builtIns = (lang: Lang) => ALL.map((f) => f(lang));
/** Who a template expects, in the order they appear. */
export const rolesOf = (b: TemplateBody) => [...new Set(b.tasks.flatMap((x) => x.roles ?? []))];
