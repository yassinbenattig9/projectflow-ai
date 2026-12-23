export default {
  // page
  "Email intake": "Courriels entrants",
  "Check email now": "Relever les courriels maintenant",
  "Check now": "Relever maintenant",
  "Requests by email,": "Les demandes par courriel,",
  "filed for you.": "classées pour vous.",
  "The assistant reads the support mailbox, turns requests from members into tickets, adds replies to their ticket, and keeps the rest for you to decide.":
    "L’assistant lit la boîte du support, transforme les demandes des membres en tickets, ajoute les réponses à leur ticket et vous laisse décider du reste.",
  "Connection": "Connexion",
  "The mailbox is reached through an MCP server set up on the API. Credentials never leave it.":
    "La boîte est lue via un serveur MCP configuré sur l’API. Les identifiants n’en sortent jamais.",
  "Mail server": "Serveur de messagerie",
  "Connected": "Connecté",
  "Connected over HTTP": "Connecté en HTTP",
  "Connected through a local process": "Connecté par un processus local",
  "Not configured": "Non configuré",
  "Last check": "Dernier relevé",
  "Never": "Jamais",
  "Set EMAIL_MCP_URL or EMAIL_MCP_COMMAND on the API (see docs/EMAIL_INTAKE.md).": "Définissez EMAIL_MCP_URL ou EMAIL_MCP_COMMAND sur l’API (voir docs/EMAIL_INTAKE.md).",
  "Last check failed: {error}": "Le dernier relevé a échoué : {error}",
  "Settings": "Paramètres",
  "Saved": "Enregistré",
  "Read the mailbox": "Lire la boîte",
  "Checked every few minutes.": "Relevée toutes les quelques minutes.",
  "Create tickets on their own": "Créer les tickets automatiquement",
  "For confident requests from members. Otherwise emails wait for you here.": "Pour les demandes claires des membres. Sinon, les courriels vous attendent ici.",
  "Mailbox label": "Libellé de la boîte",
  "Save label": "Enregistrer le libellé",
  "Only emails under this label or folder are read.": "Seuls les courriels de ce libellé ou dossier sont lus.",
  "Letters, digits and - _ . / only, no spaces.": "Lettres, chiffres et - _ . / uniquement, sans espaces.",
  "Turn email intake on first": "Activez d’abord la lecture des courriels",
  "No new email": "Aucun nouveau courriel",
  "{n} new, {filed} filed, {review} to review": "{n} nouveaux, {filed} classés, {review} à examiner",
  "{n} could not be read": "{n} illisibles",
  "This check: {x}": "Ce relevé : {x}",
  "Trust unverified senders?": "Faire confiance aux expéditeurs non vérifiés ?",
  "On: emails are filed as the member whose address they show, even when the mail server could not confirm the sender.":
    "Activé : les courriels sont classés au nom du membre dont ils portent l’adresse, même si le serveur de messagerie n’a pas pu confirmer l’expéditeur.",

  // inbox
  "Processed emails": "Courriels traités",
  "To review": "À examiner",
  "All emails": "Tous les courriels",
  "Ticket created": "Ticket créé",
  "Added to ticket": "Ajouté au ticket",
  "Ignored": "Ignoré",
  "Email ignored": "Courriel ignoré",
  "Nothing to review": "Rien à examiner",
  "Emails the assistant is unsure about, or from people outside the workspace, wait here.":
    "Les courriels dont l’assistant n’est pas sûr, ou venant de personnes extérieures à l’espace, attendent ici.",
  "No email processed yet": "Aucun courriel traité pour l’instant",
  "Emails show up here once the mailbox has been checked.": "Les courriels apparaissent ici une fois la boîte relevée.",
  "(no subject)": "(sans objet)",
  "Request": "Demande",
  "Not a request": "Pas une demande",
  "{n}% sure": "sûr à {n} %",
  "Ticket removed": "Ticket supprimé",
  "Create ticket": "Créer le ticket",
  "Contains instructions aimed at the AI": "Contient des instructions adressées à l’IA",
  "Ignore": "Ignorer",
  "Unverified sender": "Expéditeur non vérifié",
  "The mail server did not confirm this sender (SPF, DKIM or DMARC). Check the address before filing it as theirs.":
    "Le serveur de messagerie n’a pas confirmé cet expéditeur (SPF, DKIM ou DMARC). Vérifiez l’adresse avant de classer le courriel à son nom.",
  "Trust unverified senders": "Faire confiance aux expéditeurs non vérifiés",
  "Off: an email is filed as a member, or added to a ticket as staff, only when the mail server confirms the sender (SPF, DKIM or DMARC).":
    "Désactivé : un courriel n’est classé au nom d’un membre, ou ajouté à un ticket au nom de l’équipe, que si le serveur de messagerie confirme l’expéditeur (SPF, DKIM ou DMARC).",
  "Anyone can forge a member's address: their email would be filed as that member, and a forged staff reply would be added to the ticket. Keep this off unless your mail server cannot report sender checks.":
    "N’importe qui peut usurper l’adresse d’un membre : son courriel serait classé au nom de ce membre, et une fausse réponse de l’équipe serait ajoutée au ticket. Laissez ceci désactivé sauf si votre serveur de messagerie ne peut pas signaler la vérification des expéditeurs.",

  // outbox
  "Sent replies": "Réponses envoyées",
  "A public reply from staff on a ticket that came by email is emailed to the sender, in the same thread. Internal notes never are.":
    "Une réponse publique de l’équipe sur un ticket arrivé par courriel est envoyée à l’expéditeur, dans le même fil. Les notes internes ne le sont jamais.",
  "No reply sent yet": "Aucune réponse envoyée pour l’instant",
  "Replies show up here once staff answer a ticket that came by email.": "Les réponses apparaissent ici dès que l’équipe répond à un ticket arrivé par courriel.",
  "Queued": "En attente",
  "Sent": "Envoyé",
  "Failed": "Échec",
  "Not sent": "Non envoyé",
  "Queued again": "Remis en file d’attente",
  "Send again": "Renvoyer",
  "Send again to {x}": "Renvoyer à {x}",
  "Attempt {n} failed, retrying: {error}": "La tentative {n} a échoué, nouvel essai prévu : {error}",

  // reasons stored by the heuristic classifier (lib/email.ts FALLBACK_REASONS)
  "Looks like an automated message or a newsletter.": "Semble être un message automatique ou une lettre d’information.",
  "Asks for help with a problem (keyword match).": "Demande de l’aide pour un problème (mots-clés).",
  "May be a request (weak keyword match).": "Peut-être une demande (peu de mots-clés).",
  "No request found (keyword match).": "Aucune demande trouvée (mots-clés).",
  // reasons stored by email_intake_record
  "Sender could not be verified": "L’expéditeur n’a pas pu être vérifié",
  "Automatic reply, not processed.": "Réponse automatique, non traitée.",
  "Could not add the reply to the ticket: {error}": "Impossible d’ajouter la réponse au ticket : {error}",
  // reasons stored with the demo seed
  "A member reports a problem with Outlook.": "Un membre signale un problème avec Outlook.",
  "Access request from a sender who is not a member.": "Demande d’accès d’un expéditeur qui n’est pas membre.",
  "Newsletter, no request.": "Lettre d’information, aucune demande.",

  // notifications (lib/notes.ts patterns, admin/notifyTypes.ts)
  "Your email became {ref}": "Votre courriel est devenu le ticket {ref}",
  "Ticket from email: {ref}": "Ticket créé depuis un courriel : {ref}",
  "Email to review: {x}": "Courriel à examiner : {x}",
  "Requests by email": "Demandes par courriel",
  "When your email becomes a ticket, and for leads, emails to review.": "Quand votre courriel devient un ticket et, pour les responsables, les courriels à examiner.",

  // errors from the database and the API
  "Email not found": "Courriel introuvable",
  "This email was already handled": "Ce courriel a déjà été traité",
  "Only a failed email can be sent again": "Seul un courriel en échec peut être renvoyé",
  "Managers and admins only": "Réservé aux managers et administrateurs",
  "No mail server is configured": "Aucun serveur de messagerie n’est configuré",
  "Checked less than 30 seconds ago, try again shortly": "Relevé il y a moins de 30 secondes, réessayez dans un instant",
  "Turn email intake on first, or wait for the check in progress": "Activez d’abord la lecture des courriels, ou attendez la fin du relevé en cours",
};
