export default {
  // signup (features/admin/AuthPages.tsx)
  "Get started": "Démarrer",
  "Your team's service desk": "Le centre de services de votre équipe",
  "in two minutes.": "en deux minutes.",
  "Create an account, name your workspace and pick a starter template. Joining a colleague's workspace? Open the invite link they sent you instead.":
    "Créez un compte, nommez votre espace et choisissez un modèle de départ. Vous rejoignez l'espace d'un collègue ? Ouvrez plutôt le lien d'invitation qu'il vous a envoyé.",
  "We sent a confirmation link to {email}. Open it to finish creating your workspace.":
    "Nous avons envoyé un lien de confirmation à {email}. Ouvrez-le pour terminer la création de votre espace.",
  "Free to start. You'll set up your workspace next.": "Gratuit pour commencer. Vous configurerez votre espace juste après.",
  "Create account": "Créer le compte",

  // onboarding
  "Setup steps": "Étapes de configuration",
  "Teammates": "Collègues",
  "Set up your workspace": "Configurez votre espace",
  "Joining a colleague's workspace? Open the invite link they sent you instead.": "Vous rejoignez l'espace d'un collègue ? Ouvrez plutôt le lien d'invitation qu'il vous a envoyé.",
  "Workspace name": "Nom de l'espace",
  "e.g. Acme IT": "ex. DSI Acme",
  "Start from a template": "Partir d'un modèle",
  "HR": "RH",
  "Facilities": "Services généraux",
  "Blank start": "Partir de zéro",
  "One general category to shape as you go.": "Une catégorie générale à faire évoluer au fil de l'eau.",
  "Create workspace": "Créer l'espace",
  "Internal IT": "Informatique interne",
  "Accounts and access, laptops, email, VPN, software licences and printers. Critical issues answered within 15 minutes.": "Comptes et accès, ordinateurs, messagerie, VPN, licences logicielles et imprimantes. Incidents critiques pris en charge en 15 minutes.",
  "Payroll, leave, arrivals and departures, benefits, employee records and training.": "Paie, congés, arrivées et départs, avantages, dossiers salariés et formation.",
  "Building maintenance, cleaning, moves, badges and keys, meeting rooms and deliveries.": "Maintenance du bâtiment, nettoyage, déménagements, badges et clés, salles de réunion et livraisons.",
  "Creative & professional services": "Services créatifs et professionnels",
  "For design, consulting and architecture firms: client projects, CAD/BIM and Adobe licences, shared drives, plotters and site equipment.": "Pour les agences de design, cabinets de conseil et d'architecture : projets clients, licences CAO/BIM et Adobe, partages de fichiers, traceurs et matériel de chantier.",
  "Workspace language": "Langue de l'espace",
  "Catalogue, knowledge base and automation names are created in this language. You can rename them later, and each person still picks their own interface language.": "Les noms du catalogue, de la base de connaissances et des automatisations sont créés dans cette langue. Vous pourrez les renommer, et chacun garde le choix de sa langue d'interface.",
  "Email addresses": "Adresses e-mail",
  "Paste one or many, separated by commas or new lines.": "Collez-en une ou plusieurs, séparées par des virgules ou des retours à la ligne.",
  "{n} address(es) ready.": "{n} adresse(s) prête(s).",
  "These don't look like email addresses: {list}": "Ces éléments ne ressemblent pas à des adresses e-mail : {list}",
  "Add at least one email address.": "Ajoutez au moins une adresse e-mail.",
  "already has a pending invitation": "a déjà une invitation en attente",
  "Create invite links": "Créer les liens d'invitation",
  "Not invited: {list}": "Non invités : {list}",
  "Copy all": "Tout copier",
  "All invite links copied": "Tous les liens d'invitation ont été copiés",

  // signup: address already registered
  "You already have an account": "Vous avez déjà un compte",
  "{email} is already registered. Sign in to continue, or reset your password if you've forgotten it.": "{email} est déjà inscrit. Connectez-vous pour continuer, ou réinitialisez votre mot de passe si vous l'avez oublié.",
  "Use another email": "Utiliser une autre adresse",

  // "First 10 minutes" (Home)
  "Your first 10 minutes": "Vos 10 premières minutes",
  "{n} of {total} done": "{n} sur {total}",
  "Hide the setup checklist": "Masquer la liste de démarrage",
  "Couldn't hide the checklist. Try again.": "Impossible de masquer la liste. Réessayez.",
  "Invite your team": "Invitez votre équipe",
  "They receive a link by email, or you copy it for them.": "Chacun reçoit un lien par e-mail, ou vous le copiez pour lui.",
  "Connect your support email": "Connectez votre adresse de support",
  "Forward it to your workspace address: each message becomes a ticket.": "Transférez-la vers l'adresse de votre espace : chaque message devient un ticket.",
  "Turn on the customer portal": "Activez le portail client",
  "A page where customers ask and follow their requests.": "Une page où vos clients envoient et suivent leurs demandes.",
  "Bring your data": "Importez vos données",
  "From a CSV file, Trello or Jira. You can undo it.": "Depuis un fichier CSV, Trello ou Jira. Vous pouvez annuler.",
  "Create a first ticket": "Créez un premier ticket",
  "See how it is estimated and sent to the right person.": "Voyez comment il est estimé et confié à la bonne personne.",

  // ticket page (pages/app/TicketDetail.tsx)
  "Automatic routing only picks agents with a matching skill.": "L'attribution automatique ne choisit que des techniciens ayant la compétence.",
  "Set up skills": "Définir les compétences",

  "Invite your teammates": "Invitez vos collègues",
  "Each person gets a personal link that works once, for 7 days. You can also copy it and send it yourself.": "Chaque personne reçoit un lien personnel, utilisable une seule fois pendant 7 jours. Vous pouvez aussi le copier et l'envoyer vous-même.",
  "Invite links": "Liens d'invitation",
  "Invite link for {email}": "Lien d'invitation pour {email}",
  "Skip for now": "Passer pour l'instant",
  "Your workspace is ready": "Votre espace est prêt",
  "Your catalogue, SLA policies, knowledge base sections and two example automations are in place. Adjust them any time in Settings.":
    "Votre catalogue, vos politiques SLA, les rubriques de la base de connaissances et deux automatisations d'exemple sont en place. Modifiez-les à tout moment dans les Paramètres.",
  "Go to Home": "Aller à l'accueil",

  // create_workspace errors (supabase/migrations/20261224000100_onboarding.sql)
  "sign in to create a workspace": "Connectez-vous pour créer un espace",
  "workspace name must be 2 to 80 characters": "Le nom de l'espace doit compter entre 2 et 80 caractères",
  "unknown workspace template": "Modèle d'espace inconnu",
  "you created a workspace less than a day ago: try again tomorrow": "Vous avez créé un espace il y a moins d'un jour : réessayez demain",
  "workspace name needs at least 2 letters or digits": "Le nom de l'espace doit contenir au moins 2 lettres ou chiffres",
  "you have reached the limit of 3 workspaces": "Vous avez atteint la limite de 3 espaces",
  "Already have an account with this email?": "Vous avez déjà un compte avec cette adresse ?",
};
