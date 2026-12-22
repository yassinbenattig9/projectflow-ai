import 'i18n.dart';

/// What a spoken phrase means while a copilot proposal waits for an answer.
enum VoiceIntent { confirm, cancel, message }

final _confirm = RegExp(r"^(yes|yeah|yep|yes please|confirm|confirmed|do it|go ahead|ok(ay)?|sure|oui|ouais|confirmer?|confirme|vas[- ]y|allez[- ]y|d'accord|c'est bon|valide[rz]?)\b", caseSensitive: false);
final _cancel = RegExp(r"^(no|nope|no thanks|cancel|stop|dismiss|never ?mind|non|annuler?|annule|laisse tomber|pas maintenant)\b", caseSensitive: false);

/// Only short replies count as a decision, so "yes, but also check my tickets" stays a question for the copilot.
VoiceIntent classify(String said, {required bool pending}) {
  // recognisers write d’accord with a curly apostrophe and may drop the hyphen of vas-y
  final s = said.trim().replaceAll('’', "'").replaceAll(RegExp(r'[.!?,]+$'), '');
  if (!pending || s.isEmpty || s.split(RegExp(r'\s+')).length > 3) return VoiceIntent.message;
  if (_confirm.hasMatch(s)) return VoiceIntent.confirm;
  if (_cancel.hasMatch(s)) return VoiceIntent.cancel;
  return VoiceIntent.message;
}

/// Markdown and app links read badly aloud: keep the words only.
String speakable(String md) => md
    .replaceAllMapped(RegExp(r'\[([^\]]+)\]\([^)]+\)'), (m) => m[1]!)
    .replaceAll(RegExp(r'[*_`#>|]'), '')
    .replaceAll(RegExp(r'^\s*[-•]\s+', multiLine: true), '')
    .replaceAll(RegExp(r'TCK-0*'), 'ticket ')
    .replaceAll(RegExp(r'\n+'), '. ')
    .trim();

/// The recogniser locale for the app language among those the device has (ids like fr_FR or fr-FR); null = system default.
String? speechLocale(String lang, List<String> available) {
  final norm = available.map((x) => x.replaceAll('-', '_')).toList();
  final want = lang == 'fr' ? 'fr_FR' : 'en_US';
  for (final pref in [want, '${lang}_']) {
    for (var i = 0; i < norm.length; i++) {
      if (pref.endsWith('_') ? norm[i].toLowerCase().startsWith(pref) : norm[i] == pref) return available[i];
    }
  }
  return null;
}

/// French for the voice strings (kept here so the mobile i18n map stays with the screens' owner; English is the key).
const voiceFr = <String, String>{
  "One moment, I'm still working on your last request.": 'Un instant, je traite encore votre dernière demande.',
  "I didn't catch that. Tap the mic to try again.": "Je n'ai pas compris. Touchez le micro pour réessayer.",
  'Microphone or speech recognition access is off. Turn it on in Settings to talk to the copilot.':
      "L'accès au micro ou à la reconnaissance vocale est désactivé. Activez-le dans Réglages pour parler au copilote.",
  'Task': 'Tâche', 'Comment on {x}': 'Commentaire sur {x}', 'Internal note on {x}': 'Note interne sur {x}',
  'For {x}': 'Pour {x}', 'Assigned to you': 'Assignée à vous', 'Priority: {x}': 'Priorité : {x}', 'Due {x}': 'Échéance {x}',
  'due {x}': 'échéance {x}', 'today': "aujourd'hui", 'tomorrow': 'demain',
};
String tv(String en, [Map<String, Object> vars = const {}]) {
  var s = lang.value == 'fr' ? (voiceFr[en] ?? fr[en] ?? en) : en;
  vars.forEach((k, v) => s = s.replaceAll('{$k}', '$v'));
  return s;
}

const _months = {
  'en': ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  'fr': ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
};
/// "today", "tomorrow", else "24 December" / "24 décembre".
String spokenDate(String iso, DateTime today) {
  final d = DateTime.parse(iso), day = DateTime(today.year, today.month, today.day);
  final diff = DateTime(d.year, d.month, d.day).difference(day).inDays;
  if (diff == 0) return tv('today');
  if (diff == 1) return tv('tomorrow');
  return '${d.day} ${_months[lang.value == 'fr' ? 'fr' : 'en']![d.month - 1]}';
}

/// What is read aloud for a waiting card, so a hands-free user hears exactly what "confirm" will do, and why.
String proposalSpeech(Map<String, dynamic> p, DateTime today) {
  switch (p['kind']) {
    case 'create_task':
      final ticket = p['ticket']?['label'] as String?, priority = '${p['priority']}';
      return [
        '${tv('Task')}: ${p['title']}',
        if (ticket != null) tv('For {x}', {'x': ticket.split(' · ').first}),
        if (p['due_date'] != null) tv('due {x}', {'x': spokenDate(p['due_date'], today)}),
        if (p['why'] != null) '${p['why']}'.replaceFirst(RegExp(r'\.$'), '') else tv('Priority: {x}', {'x': t(priority)}),
      ].map(speakable).join('. ');
    case 'comment':
      final on = '${p['target']?['label'] ?? ''}'.split(' · ').first;
      final body = '${p['body'] ?? ''}';
      return speakable('${tv(p['internal'] == true ? 'Internal note on {x}' : 'Comment on {x}', {'x': on})}: ${body.length > 160 ? '${body.substring(0, 160)}…' : body}');
    default:
      return '';
  }
}
