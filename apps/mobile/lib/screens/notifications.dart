import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../api.dart';
import '../i18n.dart';
import '../theme.dart';
import 'ticket_detail.dart';
import 'widgets.dart';

/// The signed-in user's latest notifications, kept live by realtime while the shell is up (web: Layout Notifications).
final notes = ValueNotifier<List<Map<String, dynamic>>?>(null);
final notesError = ValueNotifier<Object?>(null);

/// Unread count per workspace: the list shows one workspace, the settings sheet hints at the others.
Map<String, int> unreadByOrg = {};
RealtimeChannel? _channel;

Future<void> loadNotes() async {
  try {
    notes.value = await db.from('notifications').select().eq('user_id', me!.id).eq('org_id', me!.orgId).order('created_at', ascending: false).limit(30);
    notesError.value = null;
    if (workspaces.length > 1) unreadByOrg = {for (final r in await db.rpc('unread_by_org') as List) r['org_id']: r['unread']};
  } catch (e) {
    notesError.value = e;
  }
}

void startNotes() {
  loadNotes();
  _channel = db.channel('notes-${me!.id}')
      .onPostgresChanges(event: PostgresChangeEvent.all, schema: 'public', table: 'notifications',
          filter: PostgresChangeFilter(type: PostgresChangeFilterType.eq, column: 'user_id', value: me!.id),
          callback: (_) => loadNotes())
      .subscribe();
}

void stopNotes() {
  if (_channel != null) db.removeChannel(_channel!);
  _channel = null;
  notes.value = null;
}

int get unreadCount => notes.value?.where((n) => n['read_at'] == null).length ?? 0;

/// Notifications are stored in English by the database triggers; these patterns render them in the reader's language.
/// Same list as apps/web/src/lib/notes.ts. {ref} = TCK number, {status} = ticket/project status.
/// shortcut: pattern-matching stored text, as on the web; move to type + params columns when notifications get richer.
const notePatterns = [
  'Ticket {ref} received', 'New ticket {ref}', '{ref} is now {status}', 'New reply on {ref}', 'Requester replied on {ref}',
  'Escalation: {ref}', '{ref} was handed back', 'Project approved: {x}', 'Project to review: {x}', 'Project {status}: {x}',
  'Assigned to you: {x}', '{x} mentioned you on {y}', 'Timesheet approved', 'Timesheet returned', 'Timesheet to review: {x}',
  'Automation: {x}', 'Leave approved', 'Leave declined', 'Timer stopped after 10 hours', 'Check the entry of {x} and correct its duration if needed',
  'Leave request: {x}', '{x} joined as {role}', '{x} tasks created', 'Week of {x}', 'Week of {x}: {y}',
  'No other qualified engineer is free: assign it by hand', 'Urgent ticket still unassigned', 'Resolution SLA breached',
  'Your email became {ref}', 'Ticket from email: {ref}', 'Email to review: {x}',
];

final _compiled = [
  for (final p in notePatterns)
    (p, RegExp(r'\{(\w+)\}').allMatches(p).map((m) => m[1]!).toList(),
        RegExp('^${RegExp.escape(p).replaceAllMapped(RegExp(r'\\\{(\w+)\\\}'), (m) => m[1] == 'ref' ? r'TCK-(\d+)' : '(.+?)')}\$', dotAll: true)),
];

String localizeNote(String? text) {
  if (text == null || text.isEmpty) return '';
  for (final (p, names, re) in _compiled) {
    final m = re.firstMatch(text);
    if (m == null) continue;
    final vars = <String, Object>{};
    for (var i = 0; i < names.length; i++) {
      final v = m[i + 1]!;
      vars[names[i]] = switch (names[i]) {
        // 'in progress' and 'in_progress' share one key; shown with spaces
        'status' => t(v.replaceAll(' ', '_')).replaceAll('_', ' ').toLowerCase(),
        'role' => t(v),
        'ref' => ticketRef(int.parse(v)), // triggers store TCK-244; show TCK-0244 like everywhere else
        _ => v,
      };
    }
    return t(p, vars);
  }
  return text;
}

IconData _icon(Map<String, dynamic> n) => n['type'] == 'email_intake' ? Icons.mail_outline : switch (n['entity_type']) {
      'ticket' => Icons.confirmation_number_outlined,
      'task' => Icons.check_circle_outline,
      'project' => Icons.folder_outlined,
      'timesheet' || 'leave' => Icons.schedule,
      _ => Icons.notifications_none,
    };

/// Bell for the large-title bar, with the unread count in the one rose badge.
class NotesBell extends StatelessWidget {
  const NotesBell({super.key});
  @override
  Widget build(BuildContext context) => ValueListenableBuilder(
        valueListenable: notes,
        builder: (context, _, _) {
          final n = unreadCount;
          return IconButton(
            tooltip: t('Notifications, {n} unread', {'n': n}),
            onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const NotificationsScreen())),
            icon: Badge(isLabelVisible: n > 0, label: Text(n > 9 ? '9+' : '$n'), backgroundColor: Pf.rose, textColor: Colors.white,
                child: const Icon(Icons.notifications_none)),
          );
        },
      );
}

class NotificationsScreen extends StatelessWidget {
  const NotificationsScreen({super.key});

  Future<void> markAll(BuildContext context) async {
    HapticFeedback.lightImpact();
    try {
      await db.from('notifications').update({'read_at': DateTime.now().toUtc().toIso8601String()}).eq('user_id', me!.id).eq('org_id', me!.orgId).isFilter('read_at', null);
      await loadNotes();
    } catch (e) {
      if (context.mounted) toast(context, errorText(e));
    }
  }

  Future<void> open(BuildContext context, Map<String, dynamic> n) async {
    if (n['read_at'] == null) {
      db.from('notifications').update({'read_at': DateTime.now().toUtc().toIso8601String()}).eq('id', n['id']).then((_) => loadNotes()).ignore();
    }
    // tickets (email intake included) open on the phone; other kinds live on the web
    if (n['entity_type'] == 'ticket' && n['entity_id'] != null) {
      await Navigator.push(context, MaterialPageRoute(builder: (_) => TicketDetail(n['entity_id'])));
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return Scaffold(
      body: ListenableBuilder(
        listenable: Listenable.merge([notes, notesError]),
        builder: (context, _) {
          final list = notes.value, error = notesError.value;
          return PfPage(
            root: false, title: t('Latest '), accent: t('updates.'), onRefresh: loadNotes,
            actions: [if (unreadCount > 0) TextButton(onPressed: () => markAll(context), child: Text(t('Mark all as read')))],
            slivers: [
              if (error != null && list == null) sliver(EmptyCard(icon: Icons.wifi_off, title: t("Couldn't load notifications"), body: errorText(error), action: t('Try again'), onAction: loadNotes))
              else if (list == null) sliver(const SkeletonGroup(rows: 5))
              else if (list.isEmpty) sliver(EmptyCard(icon: Icons.notifications_none, title: t("You're all caught up."), body: t('Updates on your tickets and tasks show up here.')))
              else sliver(InsetGroup(children: [
                for (final n in list)
                  Semantics(
                    label: n['read_at'] == null ? t('Unread') : null,
                    child: Row2(
                      title: localizeNote(n['title']),
                      leading: Icon(_icon(n), size: 22, color: n['read_at'] == null ? p.fg : p.mute),
                      meta: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        if ((n['body'] ?? '').isNotEmpty) Text(localizeNote(n['body']), maxLines: 1, overflow: TextOverflow.ellipsis),
                        Text(ago(n['created_at']), style: const TextStyle(fontSize: 12)),
                      ]),
                      trailing: n['read_at'] == null
                          ? Padding(padding: const EdgeInsets.only(left: 8, right: 4), child: Container(width: 8, height: 8, decoration: BoxDecoration(color: p.ink, shape: BoxShape.circle)))
                          : null,
                      chevron: n['entity_type'] == 'ticket',
                      onTap: () => open(context, n),
                    ),
                  ),
              ])),
            ],
          );
        },
      ),
    );
  }
}
