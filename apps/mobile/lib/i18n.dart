import 'package:flutter/widgets.dart';

/// Same model as the web app: English text is the key, French in a map. Language follows the device unless changed.
final lang = ValueNotifier<String>(WidgetsBinding.instance.platformDispatcher.locale.languageCode == 'fr' ? 'fr' : 'en');

String t(String en, [Map<String, Object> vars = const {}]) {
  var s = lang.value == 'fr' ? (fr[en] ?? en) : en;
  vars.forEach((k, v) => s = s.replaceAll('{$k}', '$v'));
  return s;
}

const fr = <String, String>{
  'Sign in': 'Se connecter', 'Email': 'E-mail', 'Password': 'Mot de passe', 'Sign out': 'Se déconnecter',
  'The service desk that ': 'Le service desk qui ', 'thinks ahead.': 'voit venir.',
  "That email and password don't match.": "Cet e-mail et ce mot de passe ne correspondent pas.",
  'My work': 'Mon travail', 'Tickets': 'Tickets', 'Copilot': 'Copilote', 'Your ': 'Votre ', 'work.': 'travail.',
  'Overdue': 'En retard', 'Today': "Aujourd'hui", 'Later': 'Plus tard', 'No date': 'Sans date',
  'Nothing on your plate.': 'Rien à faire pour le moment.', 'Task': 'Tâche', 'Ticket': 'Ticket',
  'Open ': 'Tickets ', 'requests.': 'ouverts.', 'New request': 'Nouvelle demande', 'Title': 'Titre', 'Describe the problem': 'Décrivez le problème',
  'Send request': 'Envoyer la demande', 'Request sent.': 'Demande envoyée.', 'Reply': 'Répondre', 'Write a reply…': 'Écrire une réponse…',
  'Internal note': 'Note interne', 'Send': 'Envoyer', 'No tickets.': 'Aucun ticket.', 'Something went wrong': 'Une erreur est survenue',
  'Ask ': 'Demandez au ', 'the copilot.': 'copilote.', 'Ask anything, or tap the mic': 'Posez une question, ou touchez le micro',
  'Listening…': "J'écoute…", 'Thinking…': 'Réflexion…', 'Hands-free': 'Mains libres', 'Read answers aloud': 'Lire les réponses à voix haute',
  'Confirm': 'Confirmer', 'Dismiss': 'Ignorer', 'Done': 'Fait', 'Dismissed': 'Ignoré',
  'Say "confirm" or "cancel".': 'Dites « confirmer » ou « annuler ».', 'Microphone not available': 'Micro indisponible',
  'Create ticket': 'Créer un ticket', 'Create task': 'Créer une tâche', 'Post comment': 'Publier le commentaire',
  'Update ticket': 'Modifier le ticket', 'Log time': 'Saisir du temps', 'New conversation': 'Nouvelle conversation',
  'Plan my day': 'Planifier ma journée', "What's urgent?": "Qu'est-ce qui est urgent ?", 'Summarize my tickets': 'Résumer mes tickets',
  'Settings': 'Réglages', 'Language': 'Langue',
  'new': 'nouveau', 'queued': 'en file', 'assigned': 'assigné', 'in_progress': 'en cours', 'pending_user': 'attente demandeur',
  'resolved': 'résolu', 'closed': 'fermé', 'cancelled': 'annulé', 'low': 'basse', 'normal': 'normale', 'high': 'haute', 'critical': 'critique',
  'todo': 'à faire', 'blocked': 'bloqué', 'done': 'terminé',
  'All open': 'Tous ouverts', 'Ask anything': 'Posez votre question', 'Assigned to me': 'Assignés à moi',
  "Couldn't load tickets": 'Impossible de charger les tickets', "Couldn't load your work": 'Impossible de charger votre travail',
  "Couldn't open this ticket": "Impossible d'ouvrir ce ticket", 'Enter an email like name@company.com': 'Saisissez un e-mail comme nom@entreprise.com',
  'Give it a short title, at least 3 characters.': 'Donnez un titre court, au moins 3 caractères.', "Go ahead, I'm listening.": "Allez-y, je vous écoute.",
  'Hands-free: off': 'Mains libres : désactivé', 'Hands-free: on': 'Mains libres : activé', 'Hide password': 'Masquer le mot de passe',
  'Internal note for staff…': "Note interne pour l'équipe…", 'Internal note: off': 'Note interne : désactivée', 'Internal note: on': 'Note interne : activée',
  'Loading': 'Chargement', 'Mark done': 'Marquer comme fait', 'Marked done: {x}': 'Terminé : {x}', 'New assignments show up here.': 'Vos nouvelles affectations apparaîtront ici.',
  'No match for "{q}"': 'Aucun résultat pour « {q} »', 'Read answers aloud: off': 'Lecture à voix haute : désactivée', 'Read answers aloud: on': 'Lecture à voix haute : activée',
  'Requests you raise or work on show up here.': 'Les demandes que vous créez ou traitez apparaissent ici.', 'Search tickets': 'Rechercher des tickets',
  'Show password': 'Afficher le mot de passe', 'Stop': 'Arrêter', 'Stop listening': "Arrêter l'écoute", 'Talk to the copilot': 'Parler au copilote',
  'Tap and speak, or type below. Say "confirm" to approve an action.': 'Touchez et parlez, ou écrivez ci-dessous. Dites « confirmer » pour valider une action.',
  'Tickets, projects and an AI copilot you can talk to.': 'Tickets, projets et un copilote IA à qui parler.', 'Try again': 'Réessayer', 'Undo': 'Annuler',
  'What happened, since when, and who is affected.': "Ce qui s'est passé, depuis quand, et qui est concerné.", 'Work email': 'E-mail professionnel',
  "You can't change this ticket.": 'Vous ne pouvez pas modifier ce ticket.',
  'admin': 'administrateur', 'manager': 'responsable', 'agent': 'technicien', 'requester': 'demandeur',
  // ticket detail
  'Start working': 'Commencer', 'Mark resolved': 'Marquer résolu', 'Ask requester': 'Demander au demandeur', 'Resume': 'Reprendre',
  "Confirm it's fixed": 'Confirmer la résolution', 'Still broken': 'Toujours en panne', "I've answered": "J'ai répondu",
  'Cancel request': 'Annuler la demande', 'Moved to {x}': 'Passé en « {x} »', 'Status': 'Statut', 'Priority': 'Priorité', 'Saved': 'Enregistré',
  'Reopened ×{n}': 'Rouvert ×{n}', 'Thanks for the feedback.': 'Merci pour votre retour.', 'Conversation': 'Conversation',
  'No description.': 'Pas de description.', 'Resolved in': 'Résolu en', 'Deadline missed': 'Échéance manquée', '{x} late': '{x} de retard',
  'At risk': 'À risque', '{x} left · {due}': '{x} restant · {due}', 'Due': 'Échéance', 'Requester': 'Demandeur',
  'Assignee': 'Assigné à', 'Unassigned': 'Non attribué', 'Application': 'Application', 'Opened': 'Ouvert le',
  'Is it fixed?': 'Est-ce réglé ?', 'The team is waiting on your answer.': "L'équipe attend votre réponse.",
  'How did we do?': "Comment s'est passée la résolution ?", 'Rate the resolution': 'Noter la résolution', '{n} stars': '{n} étoiles', '{n} star': '{n} étoile',
  'just now': "à l'instant", 'in {x}': 'dans {x}', '{x} ago': 'il y a {x}',
  // notifications and settings
  'Notifications, {n} unread': 'Notifications, {n} non lues', 'Latest ': 'Dernières ', 'updates.': 'nouvelles.',
  'Mark all as read': 'Tout marquer comme lu', "Couldn't load notifications": 'Impossible de charger les notifications',
  "You're all caught up.": 'Vous êtes à jour.', 'Updates on your tickets and tasks show up here.': 'Les nouvelles de vos tickets et tâches apparaissent ici.',
  'Unread': 'Non lu', 'Appearance': 'Apparence', 'System': 'Système', 'Light': 'Clair', 'Dark': 'Sombre',
  // stored notification titles (same as apps/web/src/lib/fr.ts)
  'Ticket {ref} received': 'Ticket {ref} reçu', 'New ticket {ref}': 'Nouveau ticket {ref}', '{ref} is now {status}': '{ref} est maintenant {status}',
  'New reply on {ref}': 'Nouvelle réponse sur {ref}', 'Requester replied on {ref}': 'Le demandeur a répondu sur {ref}', 'Escalation: {ref}': 'Escalade : {ref}',
  '{ref} was handed back': '{ref} a été rendu', 'Project approved: {x}': 'Projet approuvé : {x}', 'Project to review: {x}': 'Projet à examiner : {x}',
  'Project {status}: {x}': 'Projet {status} : {x}', 'Assigned to you: {x}': 'Assigné à vous : {x}', '{x} mentioned you on {y}': '{x} vous a mentionné sur {y}',
  'Timesheet approved': 'Feuille de temps approuvée', 'Timesheet returned': 'Feuille de temps renvoyée', 'Timesheet to review: {x}': 'Feuille de temps à examiner : {x}',
  'Automation: {x}': 'Automatisation : {x}', 'Leave approved': 'Congé approuvé', 'Leave declined': 'Congé refusé',
  'Timer stopped after 10 hours': 'Minuteur arrêté après 10 heures',
  'Check the entry of {x} and correct its duration if needed': 'Vérifiez la saisie du {x} et corrigez sa durée si besoin',
  'Leave request: {x}': 'Demande de congé : {x}', '{x} joined as {role}': "{x} a rejoint l'équipe en tant que {role}", '{x} tasks created': '{x} tâches créées',
  'Week of {x}': 'Semaine du {x}', 'Week of {x}: {y}': 'Semaine du {x} : {y}',
  'No other qualified engineer is free: assign it by hand': "Aucun autre technicien qualifié n'est libre : assignez-le à la main",
  'Urgent ticket still unassigned': 'Ticket urgent toujours non assigné', 'Resolution SLA breached': 'SLA de résolution dépassé',
  'Your email became {ref}': 'Votre courriel est devenu le ticket {ref}', 'Ticket from email: {ref}': 'Ticket créé depuis un courriel : {ref}',
  'Email to review: {x}': 'Courriel à examiner : {x}',
  'Linked tasks': 'Tâches liées', 'Cancel this request?': 'Annuler cette demande ?',
  'The team stops working on it. You can open a new request later.': "L'équipe arrête de la traiter. Vous pourrez en ouvrir une nouvelle plus tard.",
  'Keep it': 'La garder',
  'rejected': 'rejeté', 'changes_requested': 'modifications demandées', 'on_hold': 'en pause', 'approved': 'approuvé',
};
