import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:projectflow_mobile/api.dart';
import 'package:projectflow_mobile/i18n.dart';
import 'package:projectflow_mobile/screens/notifications.dart';
import 'package:projectflow_mobile/screens/ticket_detail.dart';
import 'package:projectflow_mobile/screens/widgets.dart';
import 'package:projectflow_mobile/voice.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  tearDown(() => lang.value = 'en');

  test('short yes/no settles a pending action, anything longer is a question', () {
    expect(classify('Yes.', pending: true), VoiceIntent.confirm);
    expect(classify('confirmer', pending: true), VoiceIntent.confirm);
    expect(classify('annule', pending: true), VoiceIntent.cancel);
    expect(classify('yes', pending: false), VoiceIntent.message);
    expect(classify('yes but also check my tickets', pending: true), VoiceIntent.message);
    expect(classify('nothing urgent?', pending: true), VoiceIntent.message);
  });
  test('the remembered workspace opens only while the user belongs to it', () {
    final mine = [Me('u', 'a', 'agent', 'Karim', 'Acme'), Me('u', 'b', 'admin', 'Karim', 'Beta')];
    expect(pickWorkspace(mine, 'b')!.orgId, 'b');
    expect(pickWorkspace(mine, 'gone')!.orgId, 'a');
    expect(pickWorkspace(mine, null)!.orgId, 'a');
    expect(pickWorkspace([], 'a'), isNull);
  });
  test('a second step stands in the way only when the server says so', () {
    expect(doorOf({'state': 'code', 'required': []}, hasWorkspace: false), Door.code);
    expect(doorOf({'state': 'single', 'required': [{'closed': true}]}, hasWorkspace: false), Door.setup);
    expect(doorOf({'state': 'single', 'required': [{'closed': false}]}, hasWorkspace: false), Door.open);
    expect(doorOf({'state': 'strong', 'required': []}, hasWorkspace: false), Door.open);
  });
  test('an outside contact is named by name, else email', () {
    expect(personName({'full_name': 'Alice'}, null), 'Alice');
    expect(personName(null, {'full_name': '', 'email': 'a@b.test'}), 'a@b.test');
    expect(personName(null, {'full_name': 'Zoé', 'email': 'a@b.test'}), 'Zoé');
  });
  test('answers are read without markdown or links', () {
    expect(speakable('**See** [TCK-0241](/app/tickets/x)\n\n- fix VPN'), 'See ticket 241. fix VPN');
  });
  test('every t() string has French', () {
    final keys = <String>{};
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      for (final m in RegExp(r'''\bt\((?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")''').allMatches(f.readAsStringSync())) {
        keys.add((m[1] ?? m[2]!).replaceAll(r"\'", "'"));
      }
    }
    keys.addAll(notePatterns); // translated through a variable, so the scan above can't see them
    expect(keys.length, greaterThan(50));
    expect(keys.where((k) => !fr.containsKey(k)), isEmpty);
  });
  test('stored notifications render in the reader language', () {
    lang.value = 'fr';
    expect(localizeNote('TCK-12 is now in progress'), 'TCK-0012 est maintenant en cours');
    expect(localizeNote('Assigned to you: Fix VPN'), 'Assigné à vous : Fix VPN');
    expect(localizeNote('Something new'), 'Something new');
    expect(localizeNote('Your email became TCK-12'), 'Votre courriel est devenu le ticket TCK-0012');
    expect(localizeNote('Email to review: Printer down'), 'Courriel à examiner : Printer down');
    lang.value = 'en';
    expect(localizeNote('New reply on TCK-0003'), 'New reply on TCK-0003');
  });
  test('ticket moves mirror the web state machine', () {
    List<String> to(String status, {String? assignee, String requester = 'r', String uid = 'a', bool staff = true, bool lead = false}) =>
        movesFor({'status': status, 'assignee_id': assignee, 'requester_id': requester}, uid: uid, isStaff: staff, isLead: lead).map((m) => m.to).toList();
    expect(to('assigned', assignee: 'a'), ['in_progress']);
    expect(to('assigned', assignee: 'b'), isEmpty); // someone else's ticket
    expect(to('in_progress', assignee: 'a'), ['resolved', 'pending_user']);
    expect(to('resolved', uid: 'r', staff: false), ['closed', 'in_progress']);
    expect(to('pending_user', uid: 'r', staff: false), ['in_progress']);
    expect(to('queued', uid: 'r', staff: false), ['cancelled']);
    expect(to('closed', uid: 'r', staff: false), isEmpty);
    expect(prioritiesFor({'status': 'in_progress', 'assignee_id': 'a', 'priority': 'high'}, uid: 'a', isLead: false), ['high', 'critical']);
    expect(prioritiesFor({'status': 'resolved', 'assignee_id': 'a', 'priority': 'high'}, uid: 'a', isLead: true), isEmpty);
  });
  test('durations and ages read like the web', () {
    expect(duration(45), '45m');
    expect(duration(200), '3h 20m');
    expect(duration(4320), '3d');
    expect(duration(3600), '2.5d');
    final now = DateTime.utc(2026, 1, 1, 12);
    expect(ago('2026-01-01T11:55:00Z', now), '5m ago');
    lang.value = 'fr';
    expect(duration(200), '3 h 20 min');
    expect(ago('2026-01-01T10:00:00Z', now), 'il y a 2 h');
  });
}
