import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'i18n.dart';

/// Configure at build time: flutter run --dart-define=SUPABASE_URL=... --dart-define=SUPABASE_ANON_KEY=... --dart-define=API_URL=...
const supabaseUrl = String.fromEnvironment('SUPABASE_URL', defaultValue: 'http://127.0.0.1:54321');
const supabaseAnonKey = String.fromEnvironment('SUPABASE_ANON_KEY');
const apiUrl = String.fromEnvironment('API_URL', defaultValue: 'http://localhost:8788');

SupabaseClient get db => Supabase.instance.client;

class Me {
  Me(this.id, this.orgId, this.role, this.name, this.orgName);
  final String id, orgId, role, name, orgName;
  bool get isStaff => role != 'requester';
}

Me? me;

/// Every workspace the user belongs to, by name.
List<Me> workspaces = [];

/// Bumped to reload the shell in the remembered workspace.
final workspaceSwitched = ValueNotifier(0);

String _prefKey(String uid) => 'workspace:$uid';

/// The remembered workspace if the user still belongs to it, else the first one.
Me? pickWorkspace(List<Me> mine, String? wanted) => mine.where((w) => w.orgId == wanted).firstOrNull ?? mine.firstOrNull;

/// A member's name, else the outside contact's.
String personName(Map? member, Map? contact) => member?['full_name'] ?? ((contact?['full_name'] ?? '') != '' ? contact!['full_name'] : contact?['email'] ?? '—');

enum Door { open, code, setup }

/// What stands between this sign-in and the data (Postgres refuses it by itself): a code from the authenticator app,
/// or a workspace that asks for one from someone who has none yet.
Door doorOf(Map<String, dynamic> security, {required bool hasWorkspace}) => security['state'] == 'code' ? Door.code
    : !hasWorkspace && ((security['required'] ?? []) as List).any((r) => r['closed'] == true) ? Door.setup : Door.open;

/// Same query as the web session: the user's memberships, orgs and profile. Null when they belong to no workspace.
Future<Me?> loadMe() async {
  final uid = db.auth.currentUser!.id;
  final rows = await db.from('memberships').select('org_id, role, organizations(name), profiles!memberships_user_id_fkey(full_name)').eq('user_id', uid);
  workspaces = [for (final m in rows) Me(uid, m['org_id'], m['role'], m['profiles']?['full_name'] ?? '', m['organizations']?['name'] ?? '')]
    ..sort((a, b) => a.orgName.toLowerCase().compareTo(b.orgName.toLowerCase()));
  return me = pickWorkspace(workspaces, (await SharedPreferences.getInstance()).getString(_prefKey(uid)));
}

Future<void> switchWorkspace(Me to) async {
  await (await SharedPreferences.getInstance()).setString(_prefKey(to.id), to.orgId);
  workspaceSwitched.value++;
}

/// Back in the app: reload the shell if the user was removed from the workspace on screen.
Future<void> checkMembership() async {
  final now = me;
  if (now == null) return;
  final still = await db.from('memberships').select('org_id').eq('user_id', now.id).eq('org_id', now.orgId);
  if (still.isEmpty && me == now) workspaceSwitched.value++;
}

/// Postgres trigger errors carry human text: strip the prefix and translate, as errorText() does on the web.
String errorText(Object e) {
  final m = e is PostgrestException ? e.message : e is AuthException ? e.message : e.toString().replaceFirst('Exception: ', '');
  return t(m.replaceFirst(RegExp(r'^.*?exception:\s*', caseSensitive: false), ''));
}

/// Calls the Node API with the session token; refreshes a stale session once, like the web api().
Future<Map<String, dynamic>> callApi(String path, Map<String, dynamic> body) async {
  Future<http.Response> go() => http.post(Uri.parse('$apiUrl$path'),
      headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer ${db.auth.currentSession?.accessToken ?? ''}'},
      body: jsonEncode(body));
  var res = await go();
  if (res.statusCode == 401 && db.auth.currentSession != null) {
    await db.auth.refreshSession();
    res = await go();
  }
  final json = res.body.isEmpty ? <String, dynamic>{} : jsonDecode(res.body) as Map<String, dynamic>;
  if (res.statusCode >= 400) throw Exception(json['error'] ?? 'Request failed (${res.statusCode})');
  return json;
}

/// One copilot turn. Returns {threadId, message: {id, content, tool_results: {proposals, citations}}}.
Future<Map<String, dynamic>> askCopilot(String text, String? threadId) => callApi('/ai/copilot/chat', {
      'orgId': me!.orgId, 'message': text, 'lang': lang.value, 'threadId': ?threadId,
    });

/// Performs a confirmed copilot proposal with the user's own session, exactly as apps/web/src/features/copilot/actions.ts
/// does, so every RLS rule and trigger applies. The server never writes.
Future<void> perform(Map p) async {
  final u = me!;
  switch (p['kind']) {
    case 'create_ticket':
      final row = await db.from('tickets').insert({'org_id': u.orgId, 'requester_id': u.id, 'title': p['title'],
        'description': p['description'], 'priority': p['priority']}).select('id').single();
      callApi('/ai/tickets/${row['id']}/estimate', {}).ignore();
    case 'create_task':
      final row = {'org_id': u.orgId, 'project_id': p['project']?['id'], 'title': p['title'],
        'description': p['description'], 'priority': p['priority'], 'due_date': p['due_date'], 'created_by': u.id};
      final ticketId = p['ticket']?['id'];
      Future<Map<String, dynamic>> insert(Map<String, dynamic> r) => db.from('tasks').insert(r).select('id').single();
      final task = await insert({...row, 'ticket_id': ?ticketId});
      // assigned to the speaker as a second insert, as on the web: the creator may always assign
      if (p['assignee'] != null) await db.from('task_assignees').insert({'task_id': task['id'], 'user_id': p['assignee']['id']});
    case 'comment':
      final target = p['target'];
      if (target['type'] == 'ticket') {
        await db.from('ticket_comments').insert({'ticket_id': target['id'], 'author_id': u.id, 'body': p['body'], 'is_internal': p['internal'] == true});
      } else {
        await db.from('task_comments').insert({'org_id': u.orgId, 'task_id': target['id'], 'author_id': u.id, 'body': p['body'], 'mentions': []});
      }
    case 'update_ticket':
      final c = p['changes'] as Map<String, dynamic>, id = p['ticket']['id'];
      // one field at a time, assignee and priority before status, as the ticket page does
      Future<void> update(Map<String, dynamic> patch) async {
        // a row hidden by RLS is updated silently with no error: report it instead of claiming success (web: changed())
        if ((await db.from('tickets').update(patch).eq('id', id).select('id')).isEmpty) throw Exception(t("You can't change this ticket."));
      }
      if (c['assignee'] != null) await update({'assignee_id': c['assignee']['to']['id']});
      if (c['priority'] != null) await update({'priority': c['priority']['to']});
      if (c['status'] != null) await update({'status': c['status']['to']});
    case 'log_time':
      final target = p['target'];
      await db.from('time_entries').insert({'org_id': u.orgId, 'user_id': u.id, target['type'] == 'ticket' ? 'ticket_id' : 'task_id': target['id'],
        'work_date': p['date'], 'started_at': DateTime.parse('${p['date']}T09:00').toUtc().toIso8601String(), 'minutes': p['minutes'],
        'note': p['note'], 'billable': true});
    default:
      throw Exception('Unknown action');
  }
}

/// Records the outcome on the message so the card stays settled when the conversation is reopened (web: settle()).
Future<void> settle(Map<String, dynamic> message, String proposalId, String state) async {
  final results = Map<String, dynamic>.from(message['tool_results'] ?? {});
  results['proposals'] = [for (final x in (results['proposals'] as List? ?? [])) x['id'] == proposalId ? <String, dynamic>{...x, 'state': state} : x];
  message['tool_results'] = results;
  await db.from('copilot_messages').update({'tool_results': results}).eq('id', message['id']);
}

String ticketRef(int n) => 'TCK-${n.toString().padLeft(4, '0')}';
