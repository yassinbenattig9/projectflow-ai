import 'package:flutter_test/flutter_test.dart';
import 'package:projectflow_mobile/i18n.dart';
import 'package:projectflow_mobile/voice.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  tearDown(() => lang.value = 'en');

  test('spoken confirmations as recognisers write them', () {
    expect(classify('D’accord.', pending: true), VoiceIntent.confirm); // curly apostrophe
    expect(classify('vas y', pending: true), VoiceIntent.confirm);
    expect(classify("c'est bon", pending: true), VoiceIntent.confirm);
    expect(classify('yes please', pending: true), VoiceIntent.confirm);
    expect(classify('no thanks', pending: true), VoiceIntent.cancel);
    expect(classify('pas maintenant', pending: true), VoiceIntent.cancel);
    expect(classify('', pending: true), VoiceIntent.message);
    expect(classify('add check the VPN logs to my ticket', pending: true), VoiceIntent.message);
  });

  test('picks the recogniser locale for the app language', () {
    expect(speechLocale('fr', ['en_US', 'fr_CA', 'fr_FR']), 'fr_FR');
    expect(speechLocale('fr', ['en-US', 'fr-CA']), 'fr-CA');
    expect(speechLocale('en', ['en_GB', 'fr_FR']), 'en_GB');
    expect(speechLocale('fr', ['en_US']), isNull); // system default rather than a wrong language
  });

  final today = DateTime(2026, 12, 22);
  final task = {'kind': 'create_task', 'title': 'Check the VPN logs', 'priority': 'high', 'due_date': '2026-12-23',
    'ticket': {'type': 'ticket', 'id': 'x', 'label': 'TCK-0042 · VPN drops'}, 'assignee': {'id': 'u', 'name': 'Karim'}, 'why': 'High: TCK-0042 is high priority.'};

  test('a task card is read aloud with its ticket, due date and why', () {
    expect(proposalSpeech(task, today), 'Task: Check the VPN logs. For ticket 42. due tomorrow. High: ticket 42 is high priority');
  });

  test('in French too', () {
    lang.value = 'fr';
    expect(proposalSpeech({...task, 'why': null, 'due_date': '2026-12-24'}, today), 'Tâche: Check the VPN logs. Pour ticket 42. échéance 24 décembre. Priorité : haute');
    expect(proposalSpeech({'kind': 'comment', 'internal': true, 'body': 'Client rappelé', 'target': {'label': 'TCK-0243 · Imprimante'}}, today),
        'Note interne sur ticket 243: Client rappelé');
    expect(tv('today'), "aujourd'hui");
  });

  test('other cards add nothing (the answer already says it)', () {
    expect(proposalSpeech({'kind': 'log_time'}, today), '');
  });
}
